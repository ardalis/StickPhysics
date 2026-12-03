import { afterEach, describe, expect, it } from 'vitest';
import { SEGMENT_POSE_STRIDE } from '../sim/pose-buffer';
import { addStick, EMPTY_SCENE, type SceneDescription } from '../sim/scene-description';
import { DEFAULT_STICK, STICK_PRESETS } from '../sim/stick-definition';
import { basketWeaveDescription } from '../sim/woven-scenes';
import type { Command, HostEvent, StateMessage } from './protocol';
import { SimHost } from './sim-host';

// Reusing a builder scene's settled state (#136) on the physics worker's host, driven in-process
// as in `sim-host-freeze.test.ts`. A fake clock keeps the loop's budget out of the results.

let seq = 0;
let sceneId = 0;
let host: SimHost;

const create = () => {
  seq = 0;
  host = new SimHost({ now: () => 0 });
};
const send = (...commands: Command[]) => host.apply({ kind: 'commands', seq: ++seq, commands });
const take = (): StateMessage => {
  const m = host.takeMessage();
  if (!m) throw new Error('expected a state message');
  return m;
};
const events = (m: StateMessage, type: HostEvent['type']) =>
  m.events.filter((e) => e.type === type);
type LoadOptions = Extract<Command, { type: 'load' }>['options'];
const load = (options: LoadOptions) => {
  sceneId = seq + 1;
  send({ type: 'load', id: sceneId, options });
};
/** Every segment's pose as the snapshot shows it. */
const shown = (m: StateMessage) => Array.from(m.snapshot!.poses);
const worldBytes = () => Array.from(host.scene!.world.serializeState().bytes);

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

const settled = (m: StateMessage) => events(m, 'settled').length > 0;

/** One stick, held (the builder's default) or free. */
function oneStick(held = true): SceneDescription {
  const { scene } = addStick(EMPTY_SCENE, DEFAULT_STICK);
  return { ...scene, sticks: scene.sticks.map((s) => ({ ...s, held })) };
}

/** Loads `options`, plays a few ticks while building, Settles and runs it to the end. */
function settleFresh(options: LoadOptions, buildTicks = 3): StateMessage {
  load(options);
  take();
  for (let i = 0; i < buildTicks; i++) host.tick(0.1);
  host.takeMessage();
  send({ type: 'settle', sceneId });
  expect(take().snapshot!.build).toMatchObject({ phase: 'settling' });
  return tickUntil(settled, 200);
}

/** Loads `options`, plays a few ticks while building, and Settles: the message right after. */
function loadAndSettle(options: LoadOptions, buildTicks = 3): StateMessage {
  load(options);
  take();
  for (let i = 0; i < buildTicks; i++) host.tick(0.1);
  host.takeMessage();
  send({ type: 'settle', sceneId });
  return take();
}

afterEach(() => host?.dispose());

describe("SimHost reusing a builder scene's settled state (#136)", () => {
  it(
    'settles the same description again at once, bit-identical to the first Settle',
    { timeout: 120_000 },
    () => {
      create();
      const options = { preset: 'builder' as const, description: oneStick() };
      const first = settleFresh(options);
      expect(first.snapshot).toMatchObject({ frozen: true, build: { phase: 'settled' } });
      const firstBytes = worldBytes();
      const [firstEvent] = events(first, 'settled');

      // Rebuilt (an undo/redo back to it), sat for a while, then settled: no tick needed.
      const again = loadAndSettle(options, 7);
      expect(again.snapshot).toMatchObject({
        frozen: true,
        playing: true,
        preparing: false,
        build: { phase: 'settled' },
      });
      expect(events(again, 'settled')).toEqual([{ ...firstEvent, sceneId }]);
      expect(again.snapshot!.frameCount).toBe(first.snapshot!.frameCount);
      expect(again.snapshot!.savedTime).toBe(again.snapshot!.time);
      expect(shown(again)).toEqual(shown(first));
      expect(worldBytes()).toEqual(firstBytes);
      // Frozen: ticks step nothing and send nothing.
      host.tick(0.1);
      expect(host.takeMessage()).toBeUndefined();

      // Reset returns to the restored settled state, frozen.
      send({ type: 'reset' });
      const reset = take();
      expect(reset.snapshot).toMatchObject({ frozen: true, build: { phase: 'settled' } });
      expect(worldBytes()).toEqual(firstBytes);
    },
  );

  it(
    'a changed description, stick, surface, gravity or friction settles afresh',
    { timeout: 120_000 },
    () => {
      create();
      const description = oneStick();
      const base = { preset: 'builder' as const, description };
      settleFresh(base);
      const moved: SceneDescription = {
        ...description,
        sticks: description.sticks.map((s) => ({ ...s, pose: { ...s.pose, x: s.pose.x + 1 } })),
      };
      const variants: { name: string; options: LoadOptions; before?: Command }[] = [
        { name: 'description', options: { ...base, description: moved } },
        { name: 'stick', options: { ...base, stick: STICK_PRESETS.jumbo } },
        { name: 'surface', options: { ...base, surface: 'carpet' } },
        { name: 'gravity', options: { ...base, gravitySI: 9.5 } },
        {
          name: 'friction',
          options: base,
          before: { type: 'friction', global: 0.2, overrides: [] },
        },
      ];
      for (const { name, options, before } of variants) {
        if (before) send(before);
        const m = loadAndSettle(options);
        expect(m.snapshot!.build, name).toMatchObject({ phase: 'settling' });
        expect(events(m, 'settled'), name).toEqual([]);
        send({ type: 'friction', global: undefined, overrides: [] });
      }
      // The base itself still hits.
      expect(loadAndSettle(base).snapshot!.build).toMatchObject({ phase: 'settled' });
    },
  );

  it('in debug mode Settle runs where it can be seen, even with a cached state', () => {
    create();
    const options = { preset: 'builder' as const, description: oneStick() };
    settleFresh(options);
    send({ type: 'overlay', on: true });
    const m = loadAndSettle(options);
    expect(m.snapshot!.build).toMatchObject({ phase: 'settling' });
    expect(events(m, 'settled')).toEqual([]);
  });

  it('a build that moved before Settle (a free stick fell) settles afresh', () => {
    create();
    const options = { preset: 'builder' as const, description: oneStick(false) };
    // Settled straight from the build: remembered.
    settleFresh(options, 0);
    // The free stick falls while building: not the build any more.
    expect(loadAndSettle(options, 3).snapshot!.build).toMatchObject({ phase: 'settling' });
    // Settled straight from the build again: the remembered state.
    expect(loadAndSettle(options, 0).snapshot!.build).toMatchObject({ phase: 'settled' });
  });

  it('a Settle poked while it runs is not remembered', { timeout: 120_000 }, () => {
    create();
    send({ type: 'overlay', on: true });
    const options = { preset: 'builder' as const, description: oneStick() };
    load(options);
    take();
    send({ type: 'settle', sceneId });
    take();
    host.tick(0.1);
    const p = take().snapshot!.poses;
    const o = 4 * SEGMENT_POSE_STRIDE;
    send({
      type: 'poke',
      sceneId,
      stick: 0,
      point: { x: p[o]!, y: p[o + 1]!, z: p[o + 2]! },
      direction: { x: 0, y: -1, z: 0 },
      milliNewtonSeconds: 1,
    });
    expect(events(take(), 'poked')).toHaveLength(1);
    tickUntil(settled, 200);

    send({ type: 'overlay', on: false });
    expect(loadAndSettle(options).snapshot!.build).toMatchObject({ phase: 'settling' });
  });

  it(
    'a woven build settles again at once, loaded, with the same stored energy',
    { timeout: 300_000 },
    () => {
      create();
      const options = {
        preset: 'builder' as const,
        description: basketWeaveDescription(STICK_PRESETS.standard),
      };
      const first = settleFresh(options);
      const [firstEvent] = events(first, 'settled');
      expect(firstEvent).toMatchObject({ outcome: { settled: true } });
      const firstBytes = worldBytes();

      const again = loadAndSettle(options);
      expect(again.snapshot).toMatchObject({ frozen: true, build: { phase: 'settled' } });
      expect(events(again, 'settled')).toEqual([{ ...firstEvent, sceneId }]);
      expect(again.snapshot!.stats.elasticEnergy).toBe(first.snapshot!.stats.elasticEnergy);
      expect(worldBytes()).toEqual(firstBytes);
    },
  );

  it('a Settle run partly under other settings is not remembered', () => {
    create();
    send({ type: 'overlay', on: true });
    const options = { preset: 'builder' as const, description: oneStick() };
    load(options);
    take();
    send({ type: 'settle', sceneId });
    take();
    host.tick(0.1);
    // Gravity changed and changed back mid-Settle: the key is the same at both ends.
    send({ type: 'gravity', gravitySI: 5 }, { type: 'gravity', gravitySI: 9.81 });
    tickUntil(settled, 200);
    send({ type: 'overlay', on: false });
    expect(loadAndSettle(options).snapshot!.build).toMatchObject({ phase: 'settling' });
  });
});
