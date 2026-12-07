import { afterEach, describe, expect, it } from 'vitest';
import { SEGMENT_POSE_STRIDE } from '../sim/pose-buffer';
import { addStick, EMPTY_SCENE } from '../sim/scene-description';
import { DEFAULT_STICK } from '../sim/stick-definition';
import type { Command, HostEvent, StateMessage } from './protocol';
import { SimHost } from './sim-host';

// Freezing a settled scene and the hidden Settle (#131, ADR 007), on the physics worker's host
// driven in-process (as in `sim-host.test.ts`). A fake clock keeps the loop's budget out of the
// results unless a test says otherwise.

/** A gravity, m/s², for which no woven bomb state ships: that bomb loads by settling. */
const UNBAKED_GRAVITY = 9.5;
/** Segments per woven bomb stick (standard sticks, `wovenBombSegmentCount`). */
const WOVEN_SEGMENTS = 9;

let seq = 0;
let sceneId = 0;
let host: SimHost;

const create = (now: () => number = () => 0) => {
  seq = 0;
  host = new SimHost({ now });
};
const send = (...commands: Command[]) => host.apply({ kind: 'commands', seq: ++seq, commands });
const take = (): StateMessage => {
  const m = host.takeMessage();
  if (!m) throw new Error('expected a state message');
  return m;
};
const events = (m: StateMessage, type: HostEvent['type']) =>
  m.events.filter((e) => e.type === type);
const load = (options: Extract<Command, { type: 'load' }>['options']) => {
  sceneId = seq + 1;
  send({ type: 'load', id: sceneId, options });
};
/** Every segment's pose as the snapshot shows it. */
const shown = (m: StateMessage) => Array.from(m.snapshot!.poses);

/** Pokes row-2 at its centre crossing straight down with 10 mN·s, as the explosion tests do. */
function pokeRow2(m: StateMessage): void {
  const stick = host.scene!.sticks.findIndex((x) => x.name === 'row-2');
  const o = (stick * WOVEN_SEGMENTS + 4) * SEGMENT_POSE_STRIDE;
  const p = m.snapshot!.poses;
  send({
    type: 'poke',
    sceneId,
    stick,
    point: { x: p[o]!, y: p[o + 1]!, z: p[o + 2]! },
    direction: { x: 0, y: -1, z: 0 },
    milliNewtonSeconds: 10,
  });
}

/** Ticks (0.1 s of wall time each) until `done`, at most `limit` times; returns the last message. */
function tickUntil(done: (m: StateMessage) => boolean, limit: number): StateMessage {
  let last: StateMessage | undefined;
  for (let i = 0; i < limit; i++) {
    host.tick(0.1);
    last = host.takeMessage() ?? last;
    if (last && done(last)) return last;
  }
  throw new Error('tickUntil: not done in time');
}

afterEach(() => host?.dispose());

describe('SimHost freezing the block tower (#176)', () => {
  it('freezes the standing tower once at rest; a poke thaws it and it freezes again', () => {
    create();
    load({ preset: 'block-tower' });
    expect(take().snapshot!.frozen).toBe(false);
    const rest = tickUntil((m) => m.snapshot!.frozen, 400);
    expect(rest.snapshot!.frozen).toBe(true);

    // Nudge the top middle block (level 18 lies along z) a little along +z.
    const stick = host.scene!.sticks.findIndex((x) => x.name === 'level-18/block-2');
    const o = stick * SEGMENT_POSE_STRIDE;
    const p = rest.snapshot!.poses;
    send({
      type: 'poke',
      sceneId,
      stick,
      point: { x: p[o]!, y: p[o + 1]!, z: p[o + 2]! },
      direction: { x: 0, y: 0, z: 1 },
      milliNewtonSeconds: 2,
    });
    expect(take().snapshot!.frozen).toBe(false);
    expect(tickUntil((m) => m.snapshot!.frozen, 400).snapshot!.frozen).toBe(true);
  });
});

describe('SimHost freezing a settled scene', () => {
  it('loads the woven bomb armed and frozen from its shipped state; ticks step nothing', () => {
    create();
    load({ preset: 'basket-weave' });
    const m = take();
    expect(m.snapshot).toMatchObject({ weavePhase: 'armed', frozen: true, preparing: false });
    expect(events(m, 'weaveFinished')).toMatchObject([{ outcome: { settled: true } }]);
    expect(m.snapshot!.savedTime).toBe(m.snapshot!.time);
    const frame = host.scene!.world.frameCount;
    for (let i = 0; i < 60; i++) {
      host.tick(1 / 60);
      // Nothing changed, so nothing is sent: the page stays idle.
      expect(host.takeMessage()).toBeUndefined();
    }
    expect(host.scene!.world.frameCount).toBe(frame);
  });

  it(
    'a poke thaws it; it goes off, freezes again at rest, and Reset brings back the frozen bomb',
    { timeout: 300_000 },
    () => {
      create();
      load({ preset: 'basket-weave' });
      const armed = take();
      const stored = armed.snapshot!.stats.elasticEnergy!;
      pokeRow2(armed);
      expect(take().snapshot!.frozen).toBe(false);
      const after = tickUntil((m) => m.snapshot!.frozen, 2000);
      expect(after.snapshot!.stats.elasticEnergy!).toBeLessThan(0.05 * stored);
      // Frozen at rest: no more steps.
      const frame = host.scene!.world.frameCount;
      host.tick(0.1);
      expect(host.scene!.world.frameCount).toBe(frame);

      send({ type: 'reset' });
      const reset = take();
      expect(reset.snapshot).toMatchObject({ frozen: true, weavePhase: 'armed' });
      expect(reset.snapshot!.frameCount).toBe(armed.snapshot!.frameCount);
      expect(shown(reset)).toEqual(shown(armed));
    },
  );

  it(
    'saved after it went off, Reset returns to that spent bomb frozen and still armed, not relaxed',
    { timeout: 300_000 },
    () => {
      create();
      load({ preset: 'basket-weave' });
      pokeRow2(take());
      take();
      const spent = tickUntil((m) => m.snapshot!.frozen, 2000);
      send({ type: 'save' });
      take();
      // A step thaws it and moves it on, so the Reset has something to restore.
      send({ type: 'pause' }, { type: 'step' });
      expect(take().snapshot!.frozen).toBe(false);
      send({ type: 'reset' });
      const reset = take();
      // The verdict is the one recorded at arming (#143), not measured again from the spent sticks.
      expect(reset.snapshot).toMatchObject({ weavePhase: 'armed', frozen: true });
      expect(reset.snapshot!.frameCount).toBe(spent.snapshot!.frameCount);
    },
  );

  it(
    'a friction change thaws it, and it freezes again once back at rest; the same one does not',
    { timeout: 120_000 },
    () => {
      create();
      load({ preset: 'basket-weave' });
      take();
      send({ type: 'friction', global: undefined, overrides: [] }); // the settings it has
      expect(take().snapshot!.frozen).toBe(true);
      send({ type: 'friction', global: 0.6, overrides: [] }); // holds harder
      expect(take().snapshot!.frozen).toBe(false);
      const frame = host.scene!.world.frameCount;
      const refrozen = tickUntil((m) => m.snapshot!.frozen, 200);
      expect(refrozen.snapshot!.weavePhase).toBe('armed');
      // At rest for the detector's hold time (0.5 s, 120 frames), not much longer.
      expect(host.scene!.world.frameCount - frame).toBeLessThan(400);
    },
  );

  it('Step and a gravity change thaw it; play, pause, time scale, recording and the overlay do not', () => {
    create();
    load({ preset: 'basket-weave' });
    take();
    send({ type: 'pause' }, { type: 'play' }, { type: 'overlay', on: true });
    send({ type: 'timeScale', value: 0.5 }, { type: 'recording', on: false });
    expect(take().snapshot!.frozen).toBe(true);
    send({ type: 'pause' }, { type: 'step' });
    expect(take().snapshot!.frozen).toBe(false);
    send({ type: 'reset' });
    expect(take().snapshot!.frozen).toBe(true);
    send({ type: 'gravity', gravitySI: 9.81 }); // unchanged
    expect(take().snapshot!.frozen).toBe(true);
    send({ type: 'gravity', gravitySI: 5 });
    expect(take().snapshot!.frozen).toBe(false);
  });

  it(
    'settles a bomb with no known state out of sight, then arms it frozen and remembers it',
    { timeout: 300_000 },
    () => {
      // A clock that moves with every reading, so each tick's hidden Settle stops on its budget.
      let t = 0;
      create(() => (t += 0.002));
      load({ preset: 'basket-weave', gravitySI: UNBAKED_GRAVITY });
      const built = take();
      expect(built.snapshot).toMatchObject({ weavePhase: 'loading', preparing: false });
      const messages: StateMessage[] = [];
      let last = built;
      for (let i = 0; i < 2000 && last.snapshot!.weavePhase === 'loading'; i++) {
        host.tick(1 / 60);
        last = take();
        messages.push(last);
      }
      expect(last.snapshot).toMatchObject({ weavePhase: 'armed', frozen: true, preparing: false });
      const during = messages.filter((m) => m.snapshot!.preparing);
      expect(during.length).toBeGreaterThan(5); // several ticks: progress was reported
      for (const m of during) {
        // The views see the built bomb the whole time, and nothing moves or interpolates.
        expect(shown(m)).toEqual(shown(built));
        expect(m.snapshot!.alpha).toBeUndefined();
        expect(m.snapshot!.posesMoving).toBe(false);
        expect(m.snapshot!.poseVersion).toBe(built.snapshot!.poseVersion);
        expect(m.snapshot!.replay.samples).toBe(0);
      }
      expect(last.snapshot!.time).toBeGreaterThan(1); // it ran: the bomb took seconds to settle
      expect(shown(last)).not.toEqual(shown(built));
      // The next load of the same bomb starts armed, from the state it armed in.
      load({ preset: 'basket-weave', gravitySI: UNBAKED_GRAVITY });
      const again = take();
      expect(again.snapshot).toMatchObject({ weavePhase: 'armed', frozen: true });
      expect(again.snapshot!.frameCount).toBe(last.snapshot!.frameCount);
      expect(shown(again)).toEqual(shown(last));
    },
  );

  it(
    'a bomb whose sticks slip apart while loading is neither frozen nor remembered (#143)',
    { timeout: 300_000 },
    () => {
      create();
      // The Arrowhead at Moon gravity comes to rest storing nothing.
      load({ preset: 'arrowhead', gravitySI: 1.62 });
      take();
      const done = tickUntil((m) => m.snapshot!.weavePhase !== 'loading', 2000);
      expect(done.snapshot).toMatchObject({ weavePhase: 'relaxed', frozen: false });
      expect(done.snapshot!.savedTime).toBeUndefined();
      expect(events(done, 'weaveFinished')).toMatchObject([
        { outcome: { settled: false, relaxed: true } },
      ]);
      // Nothing was remembered: the next load of the same bomb settles again.
      load({ preset: 'arrowhead', gravitySI: 1.62 });
      expect(take().snapshot).toMatchObject({ weavePhase: 'loading', frozen: false });
    },
  );

  it('settles out of sight while paused, and stays paused', { timeout: 300_000 }, () => {
    create();
    load({ preset: 'basket-weave', gravitySI: UNBAKED_GRAVITY });
    send({ type: 'pause' });
    take();
    const armed = tickUntil((m) => m.snapshot!.weavePhase !== 'loading', 100);
    expect(armed.snapshot).toMatchObject({ weavePhase: 'armed', frozen: true, playing: false });
  });

  it('with the overlay shown (debug mode), Settle runs visibly at the time scale', () => {
    create();
    send({ type: 'overlay', on: true });
    load({ preset: 'basket-weave', gravitySI: UNBAKED_GRAVITY });
    const built = take();
    host.tick(1 / 60);
    const m = take();
    expect(m.snapshot).toMatchObject({ weavePhase: 'loading', preparing: false, frozen: false });
    expect(m.snapshot!.frameCount).toBe(4);
    expect(shown(m)).not.toEqual(shown(built));
  });

  it(
    'a bomb armed under friction too low to hold it is not frozen: it goes off, then freezes',
    { timeout: 300_000 },
    () => {
      create();
      send({ type: 'friction', global: 0.05, overrides: [] });
      load({ preset: 'basket-weave' });
      const armed = take();
      expect(armed.snapshot).toMatchObject({ weavePhase: 'armed', frozen: false });
      const stored = armed.snapshot!.stats.elasticEnergy!;
      const after = tickUntil((m) => m.snapshot!.frozen, 2000);
      expect(after.snapshot!.stats.elasticEnergy!).toBeLessThan(0.05 * stored);
    },
  );

  it(
    'Reset under other settings than the saved state rested under runs it instead of freezing',
    { timeout: 120_000 },
    () => {
      create();
      load({ preset: 'basket-weave' });
      take();
      send({ type: 'surface', surface: 'carpet' });
      expect(take().snapshot!.frozen).toBe(false);
      send({ type: 'reset' });
      expect(take().snapshot).toMatchObject({ weavePhase: 'armed', frozen: false });
      // Back to the settings it armed under: Reset freezes it again.
      send({ type: 'surface', surface: 'table' }, { type: 'reset' });
      expect(take().snapshot!.frozen).toBe(true);
    },
  );

  it('in debug mode even a bomb with a shipped state settles where it can be seen', () => {
    create();
    send({ type: 'overlay', on: true });
    load({ preset: 'basket-weave' });
    expect(take().snapshot).toMatchObject({ weavePhase: 'loading', frozen: false });
  });

  it(
    'showing the overlay mid-Settle shows it from there, recording again; pokes wait for it',
    { timeout: 120_000 },
    () => {
      let t = 0;
      create(() => (t += 0.002));
      load({ preset: 'basket-weave', gravitySI: UNBAKED_GRAVITY });
      const built = take();
      host.tick(1 / 60);
      const hidden = take();
      expect(hidden.snapshot!.preparing).toBe(true);
      // A poke picked on the poses shown would land where the sticks no longer are: ignored.
      pokeRow2(built);
      expect(events(take(), 'poked')).toEqual([]);

      send({ type: 'overlay', on: true });
      take();
      host.tick(1 / 60);
      const shownNow = take();
      expect(shownNow.snapshot).toMatchObject({ preparing: false, weavePhase: 'loading' });
      expect(shown(shownNow)).not.toEqual(shown(built));
      host.tick(1 / 60);
      expect(take().snapshot!.replay.samples).toBeGreaterThan(0);
    },
  );

  it(
    "freezes the builder's Settle on the frame it ends, and saves that state",
    { timeout: 120_000 },
    () => {
      create();
      const { scene } = addStick(EMPTY_SCENE, DEFAULT_STICK);
      load({ preset: 'builder', description: scene });
      take();
      send({ type: 'settle', sceneId });
      take();
      const settled = tickUntil((m) => events(m, 'settled').length > 0, 100);
      expect(settled.snapshot).toMatchObject({ frozen: true, build: { phase: 'settled' } });
      expect(settled.snapshot!.savedTime).toBe(settled.snapshot!.time);
      const frame = host.scene!.world.frameCount;
      host.tick(0.1);
      expect(host.takeMessage()).toBeUndefined();
      expect(host.scene!.world.frameCount).toBe(frame);
    },
  );
});
