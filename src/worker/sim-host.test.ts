import { afterEach, describe, expect, it } from 'vitest';
import { DemoScene } from '../sim/demo-scene';
import { DEFAULT_EXPLOSION_OPTIONS } from '../sim/explosion';
import { SEGMENT_POSE_STRIDE } from '../sim/pose-buffer';
import { addStick, EMPTY_SCENE } from '../sim/scene-description';
import { DEFAULT_STICK } from '../sim/stick-definition';
import {
  STICK_HELD,
  VELOCITY_STRIDE,
  type Command,
  type HostEvent,
  type StateMessage,
} from './protocol';
import { SimHost } from './sim-host';

// The physics worker's host (#106, ADR 006), driven in-process: the worker entry only wires it
// to postMessage and a timer. A fake clock keeps the loop's budget out of the results.

let clock = 0;
const now = () => clock;
let seq = 0;
let host: SimHost;

const send = (...commands: Command[]) => host.apply({ kind: 'commands', seq: ++seq, commands });
const take = (): StateMessage => {
  const m = host.takeMessage();
  if (!m) throw new Error('expected a state message');
  return m;
};
const events = (m: StateMessage, type: HostEvent['type']) =>
  m.events.filter((e) => e.type === type);
/** The id of the last scene loaded (scene-scoped commands carry it). */
let sceneId = 0;
const load = (options: Extract<Command, { type: 'load' }>['options'], id = seq + 1) => {
  sceneId = id;
  send({ type: 'load', id, options });
};

const create = () => {
  clock = 0;
  seq = 0;
  host = new SimHost({ now });
};

afterEach(() => host?.dispose());

describe('SimHost', () => {
  it('builds a scene, reports its layout once, and plays it by wall time', () => {
    create();
    load({ preset: 'drop' });
    const first = take();
    expect(first.ack).toBe(1);
    expect(first.scene?.preset).toBe('drop');
    expect(first.scene?.sticks.map((s) => s.name)).toEqual(['stick']);
    expect(first.scene?.bodies).toHaveLength(9);
    const snap = first.snapshot!;
    expect(snap.frameCount).toBe(0);
    expect(snap.playing).toBe(true);
    expect(snap.poses).toHaveLength(9 * SEGMENT_POSE_STRIDE);
    expect(snap.velocities).toHaveLength(9 * VELOCITY_STRIDE);

    host.tick(1 / 60); // 4 frames of 1/240 s
    const next = take();
    expect(next.scene).toBeUndefined(); // only after a load
    expect(next.snapshot!.frameCount).toBe(4);
    expect(next.snapshot!.time).toBeCloseTo(4 / 240, 12);
  });

  it('sends nothing while a paused scene is idle', () => {
    create();
    load({ preset: 'drop' });
    send({ type: 'pause' });
    take();
    host.tick(0.1);
    expect(host.takeMessage()).toBeUndefined();
    send({ type: 'step' });
    expect(take().snapshot!.frameCount).toBe(1);
  });

  it('applies play, pause, step, save, reset and clear like SimController', () => {
    create();
    load({ preset: 'drop' });
    send({ type: 'pause' }, { type: 'step' }, { type: 'step' }, { type: 'save' });
    let s = take().snapshot!;
    expect(s.playing).toBe(false);
    expect(s.frameCount).toBe(2);
    expect(s.savedTime).toBeCloseTo(2 / 240, 12);
    expect(s.savedFrame).toBe(2);
    const savedPoses = s.poses.slice();

    send({ type: 'step' }, { type: 'step' }, { type: 'step' }, { type: 'reset' });
    const m = take();
    expect(events(m, 'reset')).toMatchObject([{ type: 'reset', target: 'saved', sceneId: 1 }]);
    s = m.snapshot!;
    expect(s.frameCount).toBe(2);
    expect([...s.poses]).toEqual([...savedPoses]);

    send({ type: 'clearSaved' }, { type: 'reset' });
    const cleared = take();
    expect(events(cleared, 'reset')).toMatchObject([{ type: 'reset', target: 'initial' }]);
    expect(cleared.snapshot!.frameCount).toBe(0);
    expect(cleared.snapshot!.savedTime).toBeUndefined();
  });

  it("snapshot poses are the scene's own poses, bit for bit", () => {
    create();
    load({ preset: 'drop' });
    take();
    for (let i = 0; i < 5; i++) host.tick(1 / 60);
    const s = take().snapshot!;
    // The same scene stepped the same number of frames directly.
    const direct = new DemoScene({ preset: 'drop' });
    try {
      for (let i = 0; i < s.frameCount; i++) direct.world.step();
      const out = new Float64Array(9 * SEGMENT_POSE_STRIDE);
      direct.sticks[0]!.stick.readSegmentPoses(out);
      expect([...s.poses]).toEqual([...out]);
    } finally {
      direct.dispose();
    }
  });

  it('keeps play state and time scale across loads, and the old scene when a load fails', () => {
    create();
    load({ preset: 'drop' });
    send({ type: 'pause' }, { type: 'timeScale', value: 0.25 });
    take();
    load({ preset: 'three-point-bend' });
    let m = take();
    expect(m.scene?.preset).toBe('three-point-bend');
    expect(m.snapshot!.playing).toBe(false);
    expect(m.snapshot!.timeScale).toBe(0.25);
    expect(m.snapshot!.pressPoints?.list).toHaveLength(3);

    // A description that passes validation cannot fail cheaply; an invalid one fails in the host
    // the same way (the main thread validates first, so this is the defensive path).
    send({ type: 'load', id: 99, options: { preset: 'builder', gravitySI: -1 } });
    m = take();
    expect(m.scene).toBeUndefined();
    expect(events(m, 'loadFailed')).toEqual([
      { type: 'loadFailed', id: 99, message: expect.stringContaining('gravity') },
    ]);
    expect(m.snapshot!.sceneId).not.toBe(99);
    expect(host.hasFailed).toBe(false);
  });

  it('pokes a stick, reporting the segment, and gives it kinetic energy while paused', () => {
    create();
    load({ preset: 'drop' });
    send({ type: 'pause' });
    for (let i = 0; i < 3; i++) send({ type: 'step' });
    const before = take().snapshot!;
    const o = 4 * SEGMENT_POSE_STRIDE;
    const point = { x: before.poses[o]!, y: before.poses[o + 1]!, z: before.poses[o + 2]! };
    send({
      type: 'poke',
      sceneId,
      stick: 0,
      point,
      direction: { x: 0, y: -1, z: 0 },
      milliNewtonSeconds: 5,
    });
    const m = take();
    expect(events(m, 'poked')).toMatchObject([{ type: 'poked', stick: 'stick', segment: 4 }]);
    expect(m.snapshot!.frameCount).toBe(before.frameCount);
    expect(m.snapshot!.stats.kineticEnergy).toBeGreaterThan(before.stats.kineticEnergy);
  });

  it('removes press points and reports them removed', () => {
    create();
    load({ preset: 'three-point-bend' });
    take();
    send({ type: 'removePressPoint', sceneId, index: 2 });
    const p = take().snapshot!.pressPoints!;
    expect(p.list.map((x) => x.removed)).toEqual([false, true, false]);
    expect(p.version).toBeGreaterThan(0);
  });

  it("runs the builder's Settle to an outcome, plays, and saves the settled state", () => {
    create();
    const { scene } = addStick(EMPTY_SCENE, DEFAULT_STICK);
    load({ preset: 'builder', description: scene });
    const first = take();
    expect(first.snapshot!.build).toEqual({ phase: 'building', elapsed: 0 });
    expect(first.snapshot!.stickValues[STICK_HELD]).toBe(1); // added sticks start held
    send({ type: 'pause' }, { type: 'settle', sceneId });
    let m = take();
    expect(m.snapshot!.playing).toBe(true);
    expect(m.snapshot!.build?.phase).toBe('settling');
    let settled: HostEvent | undefined;
    for (let i = 0; i < 2000 && !settled; i++) {
      host.tick(0.1);
      m = take();
      settled = events(m, 'settled')[0];
    }
    expect(settled).toMatchObject({ type: 'settled', outcome: { settled: true } });
    expect(m.snapshot!.build?.phase).toBe('settled');
    expect(m.snapshot!.savedTime).toBe(m.snapshot!.time);
  }, 120_000);

  it('records, replays, seeks and exits, drawing the recording during the replay', () => {
    create();
    load({ preset: 'drop' });
    take();
    for (let i = 0; i < 30; i++) host.tick(1 / 60);
    const live = take().snapshot!;
    expect(live.replay.canReplay).toBe(true);
    send({ type: 'replay', sceneId, action: 'enter' });
    let m = take();
    expect(m.snapshot!.replay.active).toBe(true);
    expect(m.snapshot!.playing).toBe(false); // replay pauses the live simulation
    expect(m.snapshot!.livePoses).toBeDefined();
    expect([...m.snapshot!.livePoses!]).toEqual([...live.poses]);
    expect(events(m, 'replay')[0]).toMatchObject({ state: { active: true } });

    send({ type: 'seek', sceneId, time: live.replay.startTime });
    m = take();
    expect(m.snapshot!.replay.time).toBe(live.replay.startTime);
    expect(m.snapshot!.replay.playing).toBe(false);
    // The views draw the recording's first sample, not the live poses.
    expect([...m.snapshot!.poses]).not.toEqual([...live.poses]);
    // Pause and play say what the user saw: pausing a paused replay leaves it paused.
    send({ type: 'replay', sceneId, action: 'pause' });
    expect(take().snapshot!.replay.playing).toBe(false);
    send({ type: 'replay', sceneId, action: 'play' });
    expect(take().snapshot!.replay.playing).toBe(true);
    send({ type: 'replay', sceneId, action: 'play' });
    expect(take().snapshot!.replay.playing).toBe(true);

    send({ type: 'replay', sceneId, action: 'exit' });
    m = take();
    expect(m.snapshot!.replay.active).toBe(false);
    expect(m.snapshot!.playing).toBe(true); // it was playing before
    expect(events(m, 'replay').at(-1)).toMatchObject({ reason: 'user' });
  });

  it('keeps friction settings across loads, applying them to sticks the scene has', () => {
    create();
    load({ preset: 'drop' });
    send({
      type: 'friction',
      global: 0.1,
      overrides: [
        ['stick', 0.3],
        ['gone', 0.2],
      ],
    });
    take();
    const segments = () => host.scene!.sticks[0]!.stick.segments.map((b) => b.friction);
    expect(segments().every((f) => Math.abs(f - 0.3) < 1e-6)).toBe(true);
    load({ preset: 'drop' });
    take();
    expect(segments().every((f) => Math.abs(f - 0.3) < 1e-6)).toBe(true);
    send({ type: 'friction', global: 0.1, overrides: [] });
    take();
    expect(segments().every((f) => Math.abs(f - 0.1) < 1e-6)).toBe(true);
  });

  it('holds friction settings back while a woven bomb loads (it tensions at its own μ)', () => {
    create();
    send({ type: 'friction', global: 0.05, overrides: [] });
    // At a gravity no settled state ships for, so it loads by settling (#131).
    load({ preset: 'basket-weave', gravitySI: 9.5 });
    const m = take();
    expect(m.snapshot!.weavePhase).toBe('loading');
    const own = DEFAULT_STICK.staticFriction;
    for (const { stick } of host.scene!.sticks) {
      for (const b of stick.segments) expect(b.friction).toBeCloseTo(own, 6);
    }
  });

  it('answers the holding-friction query from the contact cache', () => {
    create();
    send({ type: 'query', id: 3, query: 'holdingFriction' }); // no scene yet
    expect(take().replies).toEqual([{ id: 3, value: undefined }]);
    load({ preset: 'three-point-bend' });
    take();
    for (let i = 0; i < 60; i++) host.tick(1 / 60);
    send({ type: 'query', id: 7, query: 'holdingFriction' });
    const reply = take().replies[0]!;
    expect(reply.id).toBe(7);
    expect(reply.value).toBeGreaterThanOrEqual(0);
  });

  it('detects an explosion released in the same batch as the Reset before it (#108)', () => {
    create();
    send({ type: 'autoSlowMotion', on: true });
    load({ preset: 'three-point-bend' });
    take();
    // Hold the bend until it is quiet, and save that state.
    let quiet = false;
    for (let i = 0; i < 1200 && !quiet; i++) {
      host.tick(1 / 60);
      const s = take().snapshot!;
      quiet =
        s.pressPoints!.rampComplete &&
        s.stats.kineticEnergy <= DEFAULT_EXPLOSION_OPTIONS.quietEnergy &&
        (s.stats.elasticEnergy ?? 0) > DEFAULT_EXPLOSION_OPTIONS.minStored;
    }
    expect(quiet).toBe(true);
    send({ type: 'save' });
    take();
    for (let i = 0; i < 10; i++) host.tick(1 / 60);
    take();
    // Reset and release at once: no tick samples the restored, quiet bend in between.
    send({ type: 'reset' }, { type: 'removePressPoint', sceneId, index: 2 });
    let m = take();
    let explosion: HostEvent | undefined;
    for (let i = 0; i < 120 && !explosion; i++) {
      host.tick(1 / 60);
      m = take();
      explosion = events(m, 'explosion')[0];
    }
    expect(explosion).toMatchObject({ type: 'explosion', scaleBefore: 1 });
    expect(m.snapshot!.explosions).toBe(1);
    expect(m.snapshot!.timeScale).toBe(0.1);
  }, 60_000);

  it('stops after an error and says so once', () => {
    create();
    load({ preset: 'drop' });
    take();
    send({ type: 'timeScale', value: Number.NaN });
    const m = take();
    expect(events(m, 'error')).toHaveLength(1);
    expect(host.hasFailed).toBe(true);
    host.tick(1);
    expect(host.takeMessage()).toBeUndefined();
  });

  it('fails the next step when a test asks it to (#126), naming the scene it stopped', () => {
    create();
    load({ preset: 'drop' });
    take();
    send({ type: 'testFail', mode: 'step' });
    // The command itself changes nothing; the next tick throws.
    expect(events(take(), 'error')).toHaveLength(0);
    expect(host.hasFailed).toBe(false);
    host.tick(1 / 60);
    const failed = events(take(), 'error');
    expect(failed).toHaveLength(1);
    expect(failed[0]!.sceneId).toBe(sceneId);
    expect(host.hasFailed).toBe(true);
    // `worker` is the worker entry's to throw: the host carries on.
    create();
    load({ preset: 'drop' });
    take();
    send({ type: 'testFail', mode: 'worker' });
    host.tick(1 / 60);
    expect(host.hasFailed).toBe(false);
    // `load`: the next load does not build, and the scene before it runs on.
    const running = sceneId;
    send({ type: 'testFail', mode: 'load' });
    load({ preset: 'drop' });
    const refused = take();
    expect(events(refused, 'loadFailed')).toHaveLength(1);
    expect(refused.scene).toBeUndefined();
    expect(refused.snapshot?.sceneId).toBe(running);
    expect(host.hasFailed).toBe(false);
  });

  it('says whether the simulation keeps up with the time scale, judged over half a second', () => {
    create();
    load({ preset: 'drop' });
    expect(take().snapshot!.keepingUp).toBe(true); // until measured
    for (let i = 0; i < 40; i++) host.tick(1 / 60);
    expect(take().snapshot!.keepingUp).toBe(true);

    // A clock that runs 50 ms per read: the 25 ms budget allows one frame of 1/240 s per tick.
    host.dispose();
    let slow = 0;
    host = new SimHost({ now: () => (slow += 0.05) });
    load({ preset: 'drop' });
    take();
    for (let i = 0; i < 6; i++) host.tick(0.1);
    expect(take().snapshot!.keepingUp).toBe(false);
    // Judged afresh after a reset; and paused, it does not matter.
    send({ type: 'reset' });
    expect(take().snapshot!.keepingUp).toBe(true);
    for (let i = 0; i < 6; i++) host.tick(0.1);
    expect(take().snapshot!.keepingUp).toBe(false);
    send({ type: 'pause' });
    expect(take().snapshot!.keepingUp).toBe(true);
  });

  it('reads contacts and stability only while the overlay shows them', () => {
    create();
    load({ preset: 'drop' });
    let s = take().snapshot!;
    expect(s.stats.contactCount).toBeUndefined();
    expect(s.stats.stability).toBeUndefined();
    send({ type: 'overlay', on: true });
    for (let i = 0; i < 60; i++) {
      clock += 1 / 60;
      host.tick(1 / 60);
    }
    s = take().snapshot!;
    expect(s.stats.stability).toBeDefined();
    expect(s.stats.contactCount).toBeDefined();
  });
});
