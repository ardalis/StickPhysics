import { afterEach, describe, expect, it } from 'vitest';
import { DemoScene } from '../sim/demo-scene';
import { SEGMENT_POSE_STRIDE } from '../sim/pose-buffer';
import { addStick, EMPTY_SCENE, type SceneDescription } from '../sim/scene-description';
import { sceneLoadError, type SceneLoadOptions } from '../sim/scene-load';
import { DEFAULT_STICK } from '../sim/stick-definition';
import type { ClientMessage, CommandBatch, HostMessage } from '../worker/protocol';
import { SimHost } from '../worker/sim-host';
import { SimClient, softAlpha, type WorkerPort } from './sim-client';

// The main thread's mirror of the physics worker (#106, ADR 006), connected to a real SimHost
// in-process. Batches and state messages are held until `pump()`, so a test can look at the
// mirror while a command is in flight, as the UI does between a click and the worker's answer.

let clock = 0;
const now = () => clock;

interface Connection {
  readonly client: SimClient;
  readonly host: SimHost;
  /** Batches posted by the client, not yet applied. */
  readonly sent: CommandBatch[];
  /** Ends the current "task": the client posts its batch. */
  endTask(): void;
  /** Applies every posted batch in the host and delivers its answers, then a tick's state. */
  pump(tickSeconds?: number): void;
  /** Delivers a message to the client (e.g. one held back to arrive late). */
  deliver(message: HostMessage | undefined): void;
}

let connection: Connection | undefined;

function connect(): Connection {
  clock = 0;
  const host = new SimHost({ now });
  const sent: CommandBatch[] = [];
  let flush: (() => void) | undefined;
  const port: WorkerPort = {
    onmessage: null,
    postMessage(message: ClientMessage) {
      if (message.kind === 'commands') sent.push(message);
    },
  };
  // A structured clone, as postMessage makes (the typed arrays are transferred in the browser).
  const deliver = (message: HostMessage | undefined) => {
    if (message) port.onmessage?.({ data: structuredClone(message) });
  };
  const client = new SimClient(port, { schedule: (f) => (flush = f), now });
  const c: Connection = {
    client,
    host,
    sent,
    endTask() {
      flush?.();
      flush = undefined;
    },
    pump(tickSeconds) {
      c.endTask();
      for (const batch of sent.splice(0)) {
        host.apply(batch);
        deliver(host.takeMessage());
      }
      if (tickSeconds !== undefined) {
        clock += tickSeconds;
        host.tick(tickSeconds);
        deliver(host.takeMessage());
      }
    },
    deliver,
  };
  deliver({ kind: 'ready' });
  connection = c;
  return c;
}

afterEach(() => {
  connection?.host.dispose();
  connection = undefined;
});

/** Connects, loads `options`, and returns the connection once the scene is mirrored. */
function loaded(options: SceneLoadOptions = { preset: 'drop' }) {
  const c = connect();
  expect(c.client.load(options)).toBeUndefined();
  c.pump();
  const scene = c.client.scene!;
  expect(scene).toBeDefined();
  return { ...c, scene, controller: scene.controller };
}

describe('SimClient', () => {
  it('reports the engine status and swaps in each scene the worker built', () => {
    const c = connect();
    expect(c.client.status).toBe('ready');
    const seen: string[] = [];
    c.client.onScene((s) => seen.push(s.preset));
    c.client.load({ preset: 'drop' });
    expect(c.client.scene).toBeUndefined(); // not until the worker answers
    c.pump();
    c.client.load({ preset: 'three-point-bend' });
    c.pump();
    expect(seen).toEqual(['drop', 'three-point-bend']);
    expect(c.client.scene!.pressPoints!.list()).toHaveLength(3);
  });

  it('sends every command of one task as one batch', () => {
    const { sent, controller, endTask } = loaded();
    controller.pause();
    controller.stepOnce();
    controller.stepOnce();
    expect(sent).toHaveLength(0); // until the task ends
    endTask();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.commands.map((x) => x.type)).toEqual(['pause', 'step', 'step']);
  });

  it('predicts Step and Pause until the worker answers, then reads the worker', () => {
    const c = loaded();
    const { controller } = c;
    c.pump(1 / 60);
    const frame = controller.frameCount;
    const time = controller.time;
    controller.pause();
    expect(controller.stepOnce()).toBe(true);
    expect(controller.playing).toBe(false);
    expect(controller.frameCount).toBe(frame + 1);
    expect(controller.time).toBeCloseTo(time + 1 / 240, 12);
    c.pump();
    expect(c.client.synced).toBe(true);
    expect(controller.frameCount).toBe(frame + 1);
    expect(controller.time).toBeCloseTo(time + 1 / 240, 12);
    expect(controller.stepOnce()).toBe(true);
    controller.play();
    expect(controller.stepOnce()).toBe(false); // playing: Step does not apply
  });

  it('does not let a state message from before a command undo its prediction', () => {
    const c = loaded();
    const { controller, host } = c;
    // The worker ticks (still playing) and its message is in flight while the user pauses.
    clock += 1 / 60;
    host.tick(1 / 60);
    const late = host.takeMessage();
    controller.pause();
    c.endTask();
    c.deliver(late);
    expect(controller.playing).toBe(false);
    expect(c.client.synced).toBe(false);
    c.pump();
    expect(controller.playing).toBe(false);
    expect(c.client.synced).toBe(true);
  });

  it("predicts what Reset restores exactly as the worker's controller decides it", () => {
    const c = loaded();
    const { controller } = c;
    const targets: string[] = [];
    controller.onReset((t) => targets.push(t));
    controller.pause();
    controller.stepOnce();
    controller.stepOnce();
    controller.saveState();
    expect(controller.savedTime).toBeCloseTo(2 / 240, 12);
    controller.stepOnce();
    expect(controller.reset()).toBe('saved');
    expect(controller.frameCount).toBe(2);
    c.pump();
    expect(targets).toEqual(['saved']); // the listener ran with the worker's answer
    expect(controller.frameCount).toBe(2);
    expect(controller.savedTime).toBeCloseTo(2 / 240, 12);

    controller.clearSavedState();
    expect(controller.reset()).toBe('initial');
    expect(controller.frameCount).toBe(0);
    c.pump();
    expect(targets).toEqual(['saved', 'initial']);
    expect(controller.frameCount).toBe(0);
    expect(controller.time).toBe(0);
  });

  it('runs reset listeners with the restored state already mirrored', () => {
    const c = loaded();
    const { controller, scene } = c;
    c.pump(0.1);
    controller.pause();
    let seenFrame: number | undefined;
    controller.onReset(() => (seenFrame = scene.state!.frameCount));
    controller.reset();
    c.pump();
    expect(seenFrame).toBe(0);
  });

  it("mirrors the worker's poses for the views and the bodies for the hook", () => {
    const c = loaded();
    c.pump(0.05);
    const stick = c.scene.sticks[0]!.stick;
    const out = new Float64Array(stick.segmentCount * SEGMENT_POSE_STRIDE);
    expect(stick.readSegmentPoses(out)).toBe(9);
    const direct = c.host.scene!.sticks[0]!.stick;
    const expected = new Float64Array(out.length);
    direct.readSegmentPoses(expected);
    expect([...out]).toEqual([...expected]);
    const bodies = c.scene.bodies();
    expect(bodies[3]!.position).toEqual(direct.segments[3]!.position());
    expect(bodies[3]!.linearVelocity).toEqual(direct.segments[3]!.linearVelocity());
    expect(stick.segmentPosition(3)).toEqual(direct.segments[3]!.position());
  });

  it('predicts press point removal', () => {
    const c = loaded({ preset: 'three-point-bend' });
    const press = c.scene.pressPoints!;
    expect(press.removeIndex(2)).toBe(true);
    expect(press.list()[1]!.removed).toBe(true);
    expect(press.removeIndex(2)).toBe(false); // already removed
    c.pump();
    expect(press.list()[1]!.removed).toBe(true);
    expect(c.host.scene!.pressPoints!.list()[1]!.removed).toBe(true);
  });

  it("predicts Settle's phase and play, and hands over the outcome once", () => {
    const description: SceneDescription = addStick(EMPTY_SCENE, DEFAULT_STICK).scene;
    const c = loaded({ preset: 'builder', description });
    const build = c.scene.build!;
    c.scene.controller.pause();
    c.pump();
    expect(build.phase).toBe('building');
    expect(build.startSettle()).toBe(true);
    expect(build.phase).toBe('settling');
    expect(c.scene.controller.playing).toBe(true);
    expect(build.startSettle()).toBe(false);
    let done: ReturnType<typeof build.takeOutcome>;
    for (let i = 0; i < 2000 && !done; i++) {
      c.pump(0.1);
      done = build.takeOutcome();
    }
    expect(done?.outcome.settled).toBe(true);
    expect(build.takeOutcome()).toBeUndefined();
    expect(build.phase).toBe('settled');
    expect(c.scene.controller.savedTime).toBeDefined();
  }, 120_000);

  it('predicts entering and leaving a replay', () => {
    const c = loaded();
    for (let i = 0; i < 20; i++) c.pump(1 / 60);
    const replay = c.scene.replay;
    expect(replay.canReplay).toBe(true);
    const changes: boolean[] = [];
    replay.onChange((s) => changes.push(s.active));
    expect(replay.enter()).toBe(true);
    expect(replay.active).toBe(true);
    expect(c.scene.controller.playing).toBe(false);
    c.pump();
    expect(changes[0]).toBe(true);
    expect(replay.replayedPosition(0, 0)).toBeDefined();
    replay.seek(-1);
    expect(replay.state.time).toBe(replay.state.startTime);
    expect(replay.state.playing).toBe(false);
    replay.exit();
    expect(replay.active).toBe(false);
    expect(c.scene.controller.playing).toBe(true); // predicted: it played before the replay
    c.pump();
    expect(changes.at(-1)).toBe(false);
    expect(c.scene.controller.playing).toBe(true); // it was playing before the replay
    expect(replay.replayedPosition(0, 0)).toBeUndefined();
  });

  it('pokes through the worker and reports the segment it hit', () => {
    const c = loaded();
    c.scene.controller.pause();
    c.pump();
    const stick = c.scene.sticks[0]!.stick;
    const pokes: { stick: string; segment: number }[] = [];
    c.scene.onPoked((p) => pokes.push(p));
    const point = stick.segmentPosition(2)!;
    expect(c.scene.poke(stick, point, { x: 0, y: -1, z: 0 }, 5)).toBe(true);
    c.pump();
    expect(pokes).toEqual([{ stick: 'stick', segment: 2 }]);
  });

  it('drops commands aimed at a scene that has been replaced meanwhile', () => {
    const c = loaded({ preset: 'three-point-bend' });
    const old = c.scene;
    c.client.load({ preset: 'three-point-bend' }); // the rebuild is on its way...
    expect(old.pressPoints!.removeIndex(1)).toBe(true); // ...when a press point is released
    c.pump();
    expect(c.client.scene).not.toBe(old);
    // The new scene kept all its press points; the release was for the old one.
    expect(c.host.scene!.pressPoints!.list().every((p) => !p.removed)).toBe(true);
    expect(c.client.scene!.pressPoints!.list().every((p) => !p.removed)).toBe(true);
  });

  it('reports a load that fails in the worker with its id, and keeps the old scene', () => {
    const c = loaded();
    const failures: [string, number][] = [];
    c.client.onLoadFailed((message, id) => failures.push([message, id]));
    // Passes the main thread's checks only because they are skipped here.
    c.client.send({ type: 'load', id: 42, options: { preset: 'drop', gravitySI: -1 } });
    c.pump();
    expect(failures).toEqual([[expect.stringContaining('gravity'), 42]]);
    expect(c.client.scene).toBe(c.scene);
  });

  it('answers open queries with no value when the simulation stops', async () => {
    const c = loaded();
    const errors: string[] = [];
    c.client.onError((m) => errors.push(m));
    const answer = c.client.holdingFriction();
    c.client.send({ type: 'timeScale', value: Number.NaN }); // fails in the worker first
    c.pump();
    await expect(answer).resolves.toBeUndefined();
    expect(errors).toHaveLength(1);
  });

  it('refuses invalid scene options before sending anything', () => {
    const c = connect();
    expect(c.client.load({ preset: 'builder', gravitySI: -1 })).toMatch(/gravity/);
    c.endTask();
    expect(c.sent).toHaveLength(0);
  });

  it('extrapolates α between messages by the measured speed, and has none while paused', () => {
    const c = loaded();
    c.pump(0.5); // a speed measurement window
    const first = c.client.interpolationAlpha();
    expect(first).toBeGreaterThanOrEqual(0);
    clock += 0.001;
    expect(c.client.interpolationAlpha()!).toBeGreaterThan(first!);
    clock += 10;
    expect(c.client.interpolationAlpha()!).toBeLessThan(1);
    c.scene.controller.pause();
    expect(c.client.interpolationAlpha()).toBeUndefined();
  });
});

describe('softAlpha', () => {
  it('passes α through up to the knee, then rises towards 1 without reaching it', () => {
    expect(softAlpha(0)).toBe(0);
    expect(softAlpha(0.5)).toBe(0.5);
    expect(softAlpha(0.9)).toBe(0.9);
    let previous = 0.9;
    for (const raw of [0.95, 1, 1.2, 1.5, 2]) {
      const a = softAlpha(raw);
      expect(a).toBeGreaterThan(previous);
      expect(a).toBeLessThan(1);
      previous = a;
    }
  });
});

describe('sceneLoadError', () => {
  const thrown = (options: SceneLoadOptions): string | undefined => {
    let scene: DemoScene | undefined;
    try {
      scene = new DemoScene(options);
      return undefined;
    } catch (error) {
      return (error as Error).message;
    } finally {
      scene?.dispose();
    }
  };
  const tooMany: SceneDescription = Array.from({ length: 41 }).reduce<SceneDescription>(
    (scene) => addStick(scene, DEFAULT_STICK).scene,
    EMPTY_SCENE,
  );
  const cases: [string, SceneLoadOptions][] = [
    ['a valid drop scene', { preset: 'drop' }],
    [
      'a valid builder scene',
      { preset: 'builder', description: addStick(EMPTY_SCENE, DEFAULT_STICK).scene },
    ],
    ['an unknown preset', { preset: 'nope' as never }],
    ['an invalid stick', { preset: 'drop', stick: { ...DEFAULT_STICK, lengthMm: -1 } }],
    ['negative gravity', { preset: 'drop', gravitySI: -2 }],
    ['an unknown surface', { preset: 'drop', surface: 'ice' as never }],
    ['too many sticks', { preset: 'builder', description: tooMany }],
    [
      'a press layout that cannot bend the stick',
      {
        preset: 'three-point-bend',
        pressLayout: [{ name: 'only', x: 0, side: 'above', depth: 0.1 }],
      },
    ],
  ];
  it.each(cases)('says what DemoScene throws for %s', (_, options) => {
    expect(sceneLoadError(options)).toBe(thrown(options));
  });
});
