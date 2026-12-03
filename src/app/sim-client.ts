/**
 * The main thread's side of the physics worker (ADR 006, #106): sends the UI's commands to the
 * worker, one batch per task, and mirrors the state it sends back. The UI reads the mirror
 * synchronously through {@link RemoteScene}, {@link RemoteController}, {@link RemoteStick},
 * {@link RemotePressPoints}, {@link RemoteReplay} and {@link RemoteBuild}, whose members are the
 * ones it used on the simulation objects before the move.
 *
 * Optimistic until acknowledged (ADR 006 §5): a command that changes a mirrored value sets that
 * value here at once, tagged with its batch's sequence number, and state messages from before
 * the worker applied that batch do not overwrite it. So `stepOnce()` followed by `time` reads the
 * stepped time, and `reset()` says what it restored, exactly as `SimController` decides it.
 * Values the main thread cannot predict (positions, energies) follow one message later.
 *
 * Headless (no DOM): it talks to anything with `postMessage` / `onmessage`, so Vitest connects it
 * to a `SimHost` in-process.
 */
import { SEGMENT_POSE_STRIDE } from '../sim/pose-buffer';
import type { PressPointState } from '../sim/press-points';
import { sceneLoadError, type SceneLoadOptions } from '../sim/scene-load';
import type { BuildPhase, SettleOutcome } from '../sim/scene-settler';
import type { ResetTarget, SimStats, StabilityReport } from '../sim/sim-controller';
import type { SurfaceId } from '../sim/ground';
import type { Vec3 } from '../sim/math';
import { clampTimeScale } from '../sim/time-scale';
import type { WeavePhase } from '../sim/weave-loader';
import {
  STICK_ELASTIC_ENERGY,
  STICK_HELD,
  STICK_MAX_STRESS_RATIO,
  STICK_REMOVED,
  STICK_UNSTABLE,
  STICK_VALUE_STRIDE,
  VELOCITY_STRIDE,
  type ClientMessage,
  type Command,
  type HostMessage,
  type SceneEvent,
  type SceneInfo,
  type Snapshot,
  type StateMessage,
} from '../worker/protocol';
import type { ReplayExitReason, ReplayState } from './replay';

/** A worker, or anything that talks like one (Vitest's in-process channel). */
export interface WorkerPort {
  postMessage(message: ClientMessage): void;
  onmessage: ((event: { readonly data: HostMessage }) => void) | null;
}

export interface SimClientOptions {
  /** Runs the batch flush after the current task. Default `queueMicrotask`. */
  readonly schedule?: (flush: () => void) => void;
  /** Monotonic clock, s, for extrapolating the loop's α between messages. */
  readonly now?: () => number;
}

export type EngineStatus = 'loading' | 'ready' | 'error';

/** {@link FixedStepLoop.alpha}'s upper bound: the largest double below 1. */
const MAX_ALPHA = 1 - Number.EPSILON / 2;
/** Above this, an extrapolated α eases towards 1 instead of stopping at it. */
const SOFT_ALPHA_KNEE = 0.9;

/**
 * `raw` (≥ 0) as it is up to {@link SOFT_ALPHA_KNEE}, then easing towards 1 but rising for as long
 * as `raw` does: when the worker's next frame is late (a busy machine), the views slow down
 * rather than freeze on one pose, and each display frame still draws (#30). Hyperbolic, not
 * exponential, so it stays distinguishable from 1 in floating point for seconds of lateness.
 */
export function softAlpha(raw: number): number {
  if (raw <= SOFT_ALPHA_KNEE) return raw;
  const room = 1 - SOFT_ALPHA_KNEE;
  const over = raw - SOFT_ALPHA_KNEE;
  return Math.min(SOFT_ALPHA_KNEE + (room * over) / (over + room), MAX_ALPHA);
}

type Listener<T> = (value: T) => void;

/** Mirrored values that commands predict. Each key reads its snapshot field once acknowledged. */
type OptimisticKey =
  | 'playing'
  | 'timeScale'
  | 'frameCount'
  | 'time'
  | 'savedTime'
  | 'savedFrame'
  | 'buildPhase'
  | 'replayActive'
  | 'replayPlaying'
  | 'replayTime'
  | `pressRemoved:${number}`;

export class SimClient {
  private engine: EngineStatus = 'loading';
  private fatalMessage: string | undefined;
  private queue: Command[] = [];
  private seq = 0;
  private ack = 0;
  private flushScheduled = false;
  private loadId = 0;
  private queryId = 0;
  private readonly queries = new Map<number, (value: number | undefined) => void>();
  private readonly pending = new Map<OptimisticKey, { value: unknown; seq: number }>();
  private latest: Snapshot | undefined;
  private receivedAt = 0;
  private current: RemoteScene | undefined;
  private readonly sceneListeners = new Set<Listener<RemoteScene>>();
  private readonly statusListeners = new Set<Listener<EngineStatus>>();
  private readonly loadFailListeners = new Set<(message: string, loadId: number) => void>();
  private readonly errorListeners = new Set<(message: string, sceneId?: number) => void>();
  private overlayOn = false;
  private recordingOn = true;
  private visible = true;
  private readonly schedule: (flush: () => void) => void;
  private readonly now: () => number;

  constructor(
    private readonly port: WorkerPort,
    options: SimClientOptions = {},
  ) {
    this.schedule = options.schedule ?? ((flush) => queueMicrotask(flush));
    this.now = options.now ?? (() => performance.now() / 1000);
    port.onmessage = (event) => {
      try {
        this.receive(event.data);
      } catch (error) {
        // A listener (a panel attaching a scene, say) threw: the page cannot go on as it was.
        const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
        for (const listener of this.errorListeners) listener(message);
      }
    };
  }

  /**
   * This client's worker is gone (#126: terminated after an error): answers open queries with no
   * value and drops every listener, so nothing keeps the old scene alive.
   */
  dispose(): void {
    this.answerQueries();
    this.sceneListeners.clear();
    this.statusListeners.clear();
    this.loadFailListeners.clear();
    this.errorListeners.clear();
    this.port.onmessage = null;
  }

  /** Whether the physics engine has loaded in the worker (the test hook's `physics`). */
  get status(): EngineStatus {
    return this.engine;
  }

  /** Why the engine failed to start, if it did. */
  get fatalError(): string | undefined {
    return this.fatalMessage;
  }

  /** The scene the worker runs now (the last one it built). */
  get scene(): RemoteScene | undefined {
    return this.current;
  }

  /**
   * Whether the mirror reflects every command sent so far: no batch queued or in flight. E2E tests
   * wait for it before reading values the main thread cannot predict (positions after a Reset).
   */
  get synced(): boolean {
    return this.queue.length === 0 && this.ack >= this.seq;
  }

  /** The latest state from the worker, with nothing predicted. */
  get snapshot(): Snapshot | undefined {
    return this.latest;
  }

  onStatus(listener: Listener<EngineStatus>): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  /** Calls `listener` with each scene the worker built (after its first state is mirrored). */
  onScene(listener: Listener<RemoteScene>): () => void {
    this.sceneListeners.add(listener);
    return () => this.sceneListeners.delete(listener);
  }

  /** A load passed validation here but failed to build in the worker (the old scene runs on). */
  onLoadFailed(listener: (message: string, loadId: number) => void): () => void {
    this.loadFailListeners.add(listener);
    return () => this.loadFailListeners.delete(listener);
  }

  /**
   * The simulation stopped after an error in the worker, while scene `sceneId` ran (undefined: no
   * scene, or an error on this side).
   */
  onError(listener: (message: string, sceneId?: number) => void): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  /**
   * Validates `options` with the checks `DemoScene` makes before building, and if they pass, asks
   * the worker to build the scene; it swaps in (`onScene`) when the worker has built it. Returns
   * the error message if the options are invalid (nothing is sent).
   */
  load(options: SceneLoadOptions): string | undefined {
    const error = sceneLoadError(options);
    if (error !== undefined) return error;
    this.send({ type: 'load', id: ++this.loadId, options });
    return undefined;
  }

  /** The id of the last load sent (as `onLoadFailed` reports it). */
  get lastLoadId(): number {
    return this.loadId;
  }

  /** Whether the debug overlay shows: contact counting and stability tracking cost stepping time. */
  get overlay(): boolean {
    return this.overlayOn;
  }

  set overlay(on: boolean) {
    if (on === this.overlayOn) return;
    this.overlayOn = on;
    this.send({ type: 'overlay', on });
  }

  /** "Slow motion on explosion" (#15): the worker detects explosions and slows down. */
  setAutoSlowMotion(on: boolean): void {
    this.send({ type: 'autoSlowMotion', on });
  }

  /** "Record for replay" (#29), for every scene. */
  get recording(): boolean {
    return this.recordingOn;
  }

  set recording(on: boolean) {
    if (on === this.recordingOn) return;
    this.recordingOn = on;
    this.send({ type: 'recording', on });
  }

  /** The user's friction settings (#15); the worker applies them to every scene. */
  setFriction(global: number | undefined, overrides: ReadonlyMap<string, number>): void {
    this.send({ type: 'friction', global, overrides: [...overrides.entries()] });
  }

  /** The predicted holding threshold, read from the worker's contact cache (#15). */
  holdingFriction(): Promise<number | undefined> {
    const id = ++this.queryId;
    return new Promise((resolve) => {
      this.queries.set(id, resolve);
      this.send({ type: 'query', id, query: 'holdingFriction' });
    });
  }

  /** The page was hidden or shown: the worker stops stepping while it is hidden. */
  setVisible(visible: boolean): void {
    if (visible === this.visible) return;
    this.visible = visible;
    this.port.postMessage({ kind: 'visible', visible });
  }

  /**
   * The loop's α for drawing between frames (#30), extrapolated from the last message by the
   * measured sim speed: the worker's frames arrive in bursts, the display wants a steady glide.
   * Undefined while paused (optimistically).
   */
  interpolationAlpha(): number | undefined {
    const s = this.latest;
    if (!s || s.alpha === undefined || !this.read('playing', s.playing)) return undefined;
    const frameDt = this.current?.info.frameDt ?? 1 / 240;
    const speed = s.simSpeed > 0 ? s.simSpeed : s.timeScale;
    const ahead = ((this.now() - this.receivedAt) * speed) / frameDt;
    return softAlpha(Math.max(s.alpha + ahead, 0));
  }

  // ---- internals shared with the remote objects ---------------------------------------------

  /** Queues `command` for this task's batch; returns the batch's sequence number. */
  send(command: Command): number {
    this.queue.push(command);
    if (!this.flushScheduled) {
      this.flushScheduled = true;
      this.schedule(() => this.flush());
    }
    return this.seq + 1;
  }

  /** Sends the queued batch now (the scheduled flush does this after each task). */
  flush(): void {
    this.flushScheduled = false;
    if (this.queue.length === 0) return;
    const commands = this.queue;
    this.queue = [];
    this.port.postMessage({ kind: 'commands', seq: ++this.seq, commands });
  }

  /** Sends `command` and predicts `values` until the worker has applied it. */
  sendPredicting(command: Command, values: Partial<Record<OptimisticKey, unknown>>): void {
    const seq = this.send(command);
    for (const [key, value] of Object.entries(values)) {
      this.pending.set(key as OptimisticKey, { value, seq });
    }
  }

  /** A mirrored value: the prediction while its command is in flight, else `actual`. */
  read<T>(key: OptimisticKey, actual: T): T {
    const p = this.pending.get(key);
    return p && p.seq > this.ack ? (p.value as T) : actual;
  }

  private receive(message: HostMessage): void {
    if (message.kind === 'ready') {
      this.setStatus('ready');
      return;
    }
    if (message.kind === 'fatal') {
      this.fatalMessage = message.message;
      this.answerQueries();
      this.setStatus('error');
      return;
    }
    this.receiveState(message);
  }

  /** Nothing will answer the open queries any more: resolve them with no value. */
  private answerQueries(): void {
    for (const resolve of this.queries.values()) resolve(undefined);
    this.queries.clear();
  }

  private setStatus(status: EngineStatus): void {
    this.engine = status;
    for (const listener of this.statusListeners) listener(status);
  }

  private receiveState(message: StateMessage): void {
    this.ack = Math.max(this.ack, message.ack);
    for (const [key, p] of this.pending) if (p.seq <= this.ack) this.pending.delete(key);
    if (message.snapshot) {
      this.latest = message.snapshot;
      this.receivedAt = this.now();
    }
    if (message.scene && message.snapshot) {
      const previous = this.current;
      this.current = new RemoteScene(this, message.scene);
      previous?.dispose();
      for (const listener of this.sceneListeners) listener(this.current);
    }
    for (const event of message.events) this.dispatch(event);
    for (const reply of message.replies) {
      this.queries.get(reply.id)?.(reply.value);
      this.queries.delete(reply.id);
    }
    // After the events: a reset's listeners have run when the restored state is sampled.
    if (message.snapshot && this.current?.id === message.snapshot.sceneId) {
      this.current.notifyState(message.snapshot);
    }
  }

  private dispatch(event: SceneEvent): void {
    if (event.type === 'error') {
      this.answerQueries();
      for (const listener of this.errorListeners) listener(event.message, event.sceneId);
      return;
    }
    if (event.type === 'loadFailed') {
      for (const listener of this.loadFailListeners) listener(event.message, event.id);
      return;
    }
    const scene = this.current;
    if (scene && event.sceneId === scene.id) scene.handle(event);
  }
}

/** A scene the worker runs: what `main.ts` and the panels read of `DemoScene`. */
export class RemoteScene {
  readonly id: number;
  readonly controller: RemoteController;
  readonly sticks: readonly {
    readonly name: string;
    readonly stick: RemoteStick;
    readonly spawnPosition: Vec3;
  }[];
  readonly pressPoints: RemotePressPoints | undefined;
  /** The woven bomb's loader (#15): `basket-weave`, `arrowhead` (#121), `x-wing` (#122)
   * and `four-stick` (#120) only. */
  readonly weave: RemoteWeaveLoader | undefined;
  /** The builder's Settle (#12), builder scenes only. */
  readonly build: RemoteBuild | undefined;
  readonly replay: RemoteReplay;
  readonly friction: RemoteFriction;
  private disposed = false;

  constructor(
    private readonly client: SimClient,
    readonly info: SceneInfo,
  ) {
    this.id = info.id;
    let offset = 0;
    this.sticks = info.sticks.map((s, i) => {
      const stick = new RemoteStick(this, i, s.name, s.params, offset);
      offset += s.params.segmentCount;
      return { name: s.name, stick, spawnPosition: s.spawnPosition };
    });
    this.controller = new RemoteController(client, this);
    this.pressPoints = info.pressPoints && new RemotePressPoints(client, this);
    this.weave = info.hasWeaveLoader ? new RemoteWeaveLoader(this) : undefined;
    this.build = info.preset === 'builder' ? new RemoteBuild(client, this) : undefined;
    this.replay = new RemoteReplay(client, this);
    this.friction = new RemoteFriction(info);
  }

  get preset() {
    return this.info.preset;
  }

  get stickDefinition() {
    return this.info.stickDefinition;
  }

  /** A woven builder scene (#14): Settle loads its weave. */
  get builderWeave(): boolean {
    return this.info.builderWeave;
  }

  /** Whether this is still the scene the worker runs. */
  get isCurrent(): boolean {
    return !this.disposed && this.client.scene === this;
  }

  /** The latest state of this scene, if it is the one the worker runs. */
  get state(): Snapshot | undefined {
    const s = this.client.snapshot;
    return !this.disposed && s?.sceneId === this.id ? s : undefined;
  }

  get frameCount(): number {
    return this.controller.frameCount;
  }

  get time(): number {
    return this.controller.time;
  }

  /** Follows a change one message later, with the ground friction it sets. */
  get surface(): SurfaceId {
    return this.state?.surface ?? 'table';
  }

  setSurface(surface: SurfaceId): void {
    this.client.send({ type: 'surface', surface });
  }

  /** Gravity magnitude, m/s². */
  get gravitySI(): number {
    return this.state?.gravitySI ?? 0;
  }

  setGravitySI(gravitySI: number): void {
    this.client.send({ type: 'gravity', gravitySI });
  }

  /** The ground body's Jolt coefficient (follows a surface change one message later). */
  get groundFriction(): number {
    return this.state?.groundFriction ?? 0;
  }

  /** Every segment as the test hook reports it: live poses (also during a replay). */
  bodies(): {
    name: string;
    position: Vec3;
    linearVelocity: Vec3;
    angularVelocity: Vec3;
    spawnPosition: Vec3;
    halfExtents: Vec3;
  }[] {
    const s = this.state;
    const poses = s?.livePoses ?? s?.poses;
    return this.info.bodies.map((b, i) => {
      const p = i * SEGMENT_POSE_STRIDE;
      const v = i * VELOCITY_STRIDE;
      const at = (a: Float64Array | undefined, o: number) => a?.[o] ?? Number.NaN;
      return {
        name: b.name,
        position: { x: at(poses, p), y: at(poses, p + 1), z: at(poses, p + 2) },
        linearVelocity: {
          x: at(s?.velocities, v),
          y: at(s?.velocities, v + 1),
          z: at(s?.velocities, v + 2),
        },
        angularVelocity: {
          x: at(s?.velocities, v + 3),
          y: at(s?.velocities, v + 4),
          z: at(s?.velocities, v + 5),
        },
        spawnPosition: b.spawnPosition,
        halfExtents: b.halfExtents,
      };
    });
  }

  /** Called by the client for this scene's events, in order. */
  handle(event: SceneEvent): void {
    switch (event.type) {
      case 'reset':
        this.controller.notifyReset(event.target);
        break;
      case 'settled':
        this.build?.notifySettled(event.outcome, event.weaveElasticEnergy);
        break;
      case 'weaveFinished':
        this.weave?.notifyFinished(event.outcome);
        break;
      case 'poked': {
        const poke = { stick: event.stick, segment: event.segment };
        for (const listener of this.pokeListeners) listener(poke);
        break;
      }
      case 'replay':
        this.replay.notify(event.state, event.reason);
        break;
      case 'explosion':
        for (const listener of this.explosionListeners) listener(event.scaleBefore);
        break;
    }
  }

  private readonly pokeListeners = new Set<Listener<{ stick: string; segment: number }>>();
  private readonly stateListeners = new Set<Listener<Snapshot>>();
  private readonly explosionListeners = new Set<Listener<number>>();

  /**
   * Calls `listener` when the worker detected an explosion and switched to slow motion, with the
   * time scale it had before.
   */
  onExplosion(listener: Listener<number>): () => void {
    this.explosionListeners.add(listener);
    return () => this.explosionListeners.delete(listener);
  }

  /**
   * Calls `listener` with every state message for this scene, after its events: for code that
   * must see every sampled frame (the explosion detector), not only the ones a display frame
   * shows.
   */
  onState(listener: Listener<Snapshot>): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  notifyState(snapshot: Snapshot): void {
    for (const listener of this.stateListeners) listener(snapshot);
  }

  /**
   * Pokes `stick` at `point` (cm) along `direction` with `milliNewtonSeconds` (#15). Returns
   * whether the stick can be poked (in this scene, not held, not removed); {@link onPoked} says
   * which segment took it once the worker applied it.
   */
  poke(stick: RemoteStick, point: Vec3, direction: Vec3, milliNewtonSeconds: number): boolean {
    if (this.sticks[stick.index]?.stick !== stick || stick.isRemoved || stick.held) return false;
    this.client.send({
      type: 'poke',
      sceneId: this.id,
      stick: stick.index,
      point,
      direction,
      milliNewtonSeconds,
    });
    return true;
  }

  /** Calls `listener` when the worker applied a poke: the stick, and the segment it hit. */
  onPoked(listener: Listener<{ stick: string; segment: number }>): () => void {
    this.pokeListeners.add(listener);
    return () => this.pokeListeners.delete(listener);
  }

  /** The scene was replaced; its listeners are dropped. */
  dispose(): void {
    this.disposed = true;
    this.controller.dispose();
    this.pokeListeners.clear();
    this.stateListeners.clear();
    this.explosionListeners.clear();
    this.weave?.dispose();
    this.build?.dispose();
    this.replay.dispose();
  }
}

/** Playback of the worker's `SimController`: what the sim controls and the replay drive. */
export class RemoteController {
  private readonly resetListeners = new Set<(target: ResetTarget) => void>();

  constructor(
    private readonly client: SimClient,
    private readonly scene: RemoteScene,
  ) {}

  private get s(): Snapshot | undefined {
    return this.scene.state;
  }

  get playing(): boolean {
    return this.client.read('playing', this.s?.playing ?? false);
  }

  play(): void {
    if (this.playing) return;
    this.client.sendPredicting({ type: 'play' }, { playing: true });
  }

  pause(): void {
    this.client.sendPredicting({ type: 'pause' }, { playing: false });
  }

  /** Plays if paused, pauses if playing. Returns whether it is now playing. */
  togglePlaying(): boolean {
    if (this.playing) this.pause();
    else this.play();
    return this.playing;
  }

  get frameCount(): number {
    return this.client.read('frameCount', this.s?.frameCount ?? 0);
  }

  /** Simulated time, s. */
  get time(): number {
    return this.client.read('time', this.s?.time ?? 0);
  }

  /** Advances exactly one fixed frame. Only while paused; returns whether it stepped. */
  stepOnce(): boolean {
    if (this.playing) return false;
    this.client.sendPredicting(
      { type: 'step' },
      { frameCount: this.frameCount + 1, time: this.time + this.scene.info.frameDt },
    );
    return true;
  }

  get timeScale(): number {
    return this.client.read('timeScale', this.s?.timeScale ?? 1);
  }

  /** Clamped to the slow-motion range; throws for a non-finite value, as `SimController` does. */
  set timeScale(value: number) {
    const clamped = clampTimeScale(value);
    this.client.sendPredicting({ type: 'timeScale', value: clamped }, { timeScale: clamped });
  }

  /** Measured simulated s per wall s; 0 while paused. */
  get simSpeed(): number {
    return this.playing ? (this.s?.simSpeed ?? 0) : 0;
  }

  get savedTime(): number | undefined {
    return this.client.read('savedTime', this.s?.savedTime);
  }

  get hasSavedState(): boolean {
    return this.savedTime !== undefined;
  }

  saveState(): void {
    this.client.sendPredicting(
      { type: 'save' },
      { savedTime: this.time, savedFrame: this.frameCount },
    );
  }

  clearSavedState(): void {
    this.client.sendPredicting(
      { type: 'clearSaved' },
      { savedTime: undefined, savedFrame: undefined },
    );
  }

  /**
   * Restores the saved state, or the initial one: the same choice `SimController.reset` makes
   * from the mirrored saved state. Returns what it restores. `onReset` listeners run when the
   * worker has restored it (with the restored state mirrored).
   */
  reset(): ResetTarget {
    const savedTime = this.savedTime;
    if (savedTime !== undefined) {
      const savedFrame = this.client.read('savedFrame', this.s?.savedFrame) ?? 0;
      this.client.sendPredicting({ type: 'reset' }, { frameCount: savedFrame, time: savedTime });
      return 'saved';
    }
    this.client.sendPredicting(
      { type: 'reset' },
      { frameCount: 0, time: 0, savedTime: undefined, savedFrame: undefined },
    );
    return 'initial';
  }

  onReset(listener: (target: ResetTarget) => void): () => void {
    this.resetListeners.add(listener);
    return () => this.resetListeners.delete(listener);
  }

  notifyReset(target: ResetTarget): void {
    for (const listener of this.resetListeners) listener(target);
  }

  /** Bumps when some body moved visibly (#58): the renderer's key. */
  get poseVersion(): number {
    return this.s?.poseVersion ?? 0;
  }

  /** Whether the latest frame moved something visibly (#30: worth interpolating). */
  get posesMoving(): boolean {
    return this.s?.posesMoving ?? false;
  }

  /** Settled and frozen (#131): nothing steps until a change thaws it. */
  get frozen(): boolean {
    return this.s?.frozen ?? false;
  }

  /** Settle runs hidden (#131): the views show the poses from before it. */
  get preparing(): boolean {
    return this.s?.preparing ?? false;
  }

  /** The stability readout (#13) while the overlay tracks it. */
  stability(): StabilityReport | undefined {
    return this.s?.stats.stability;
  }

  /** What the debug overlay shows. */
  stats(): SimStats | undefined {
    const s = this.s;
    if (!s) return undefined;
    const playing = this.playing;
    return {
      time: this.time,
      frameCount: this.frameCount,
      playing,
      timeScale: this.timeScale,
      simSpeed: this.simSpeed,
      isBehind: playing && s.isBehind,
      bodyCount: s.stats.bodyCount,
      contactCount: s.stats.contactCount,
      kineticEnergy: s.stats.kineticEnergy,
      elasticEnergy: s.stats.elasticEnergy,
      stability: s.stats.stability,
    };
  }

  dispose(): void {
    this.resetListeners.clear();
  }
}

/** One stick of the scene: the renderer's pose source and the poke tool's target. */
export class RemoteStick {
  private scratch: Float64Array | undefined;

  constructor(
    private readonly scene: RemoteScene,
    /** Scene order (the poke command's `stick`, the replay's stick index). */
    readonly index: number,
    readonly name: string,
    readonly params: SceneInfo['sticks'][number]['params'],
    /** Its first segment's index among the scene's segments. */
    private readonly firstSegment: number,
  ) {}

  get segmentCount(): number {
    return this.params.segmentCount;
  }

  /**
   * Writes the latest drawn poses (`SEGMENT_POSE_STRIDE` numbers per segment) into `out`;
   * returns the segment count. Allocation-free (#36).
   */
  readSegmentPoses(out: Float64Array): number {
    const s = this.scene.state;
    const n = this.segmentCount;
    if (!s) return 0;
    const o = this.firstSegment * SEGMENT_POSE_STRIDE;
    const poses = s.poses;
    for (let i = 0, end = n * SEGMENT_POSE_STRIDE; i < end; i++) out[i] = poses[o + i]!;
    return n;
  }

  /** The same poses as objects, for occasional reads (picking, the poke tool). */
  segmentPoses(): { position: Vec3; rotation: { x: number; y: number; z: number; w: number } }[] {
    const out = (this.scratch ??= new Float64Array(this.segmentCount * SEGMENT_POSE_STRIDE));
    const n = this.readSegmentPoses(out);
    return Array.from({ length: n }, (_, i) => {
      const o = i * SEGMENT_POSE_STRIDE;
      return {
        position: { x: out[o]!, y: out[o + 1]!, z: out[o + 2]! },
        rotation: { x: out[o + 3]!, y: out[o + 4]!, z: out[o + 5]!, w: out[o + 6]! },
      };
    });
  }

  /** A segment's live centre, cm. */
  segmentPosition(segment: number): Vec3 | undefined {
    const s = this.scene.state;
    if (!s || !(segment >= 0 && segment < this.segmentCount)) return undefined;
    const poses = s.livePoses ?? s.poses;
    const o = (this.firstSegment + segment) * SEGMENT_POSE_STRIDE;
    return { x: poses[o]!, y: poses[o + 1]!, z: poses[o + 2]! };
  }

  private value(field: number): number {
    return this.scene.state?.stickValues[this.index * STICK_VALUE_STRIDE + field] ?? 0;
  }

  get held(): boolean {
    return this.value(STICK_HELD) === 1;
  }

  get isRemoved(): boolean {
    return this.value(STICK_REMOVED) === 1;
  }

  /** Moving while the structure has not settled (#13); false unless the overlay tracks it. */
  get unstable(): boolean {
    return this.value(STICK_UNSTABLE) === 1;
  }

  elasticEnergy(): number {
    return this.value(STICK_ELASTIC_ENERGY);
  }

  maxStressRatio(): number {
    return this.value(STICK_MAX_STRESS_RATIO);
  }
}

/** The three-point bend's press points (#10). */
export class RemotePressPoints {
  constructor(
    private readonly client: SimClient,
    private readonly scene: RemoteScene,
  ) {}

  /** Every press point (removed ones flagged), live, with removals predicted. */
  list(): PressPointState[] {
    const list = this.scene.state?.pressPoints?.list ?? [];
    return list.map((p) => {
      const removed = this.client.read(`pressRemoved:${p.index}`, p.removed);
      return removed === p.removed ? p : { ...p, removed };
    });
  }

  /** What the views draw: the replayed states during a replay, else {@link list}. */
  drawn(): readonly PressPointState[] {
    const p = this.scene.state?.pressPoints;
    return p && p.drawn.length > 0 ? p.drawn : this.list();
  }

  get version(): number {
    return this.scene.state?.pressPoints?.version ?? 0;
  }

  get touchingMask(): number {
    return this.scene.state?.pressPoints?.touchingMask ?? 0;
  }

  get rampComplete(): boolean {
    return this.scene.state?.pressPoints?.rampComplete ?? true;
  }

  /** Releases the press point with this 1-based index. Returns false if absent or removed. */
  removeIndex(index: number): boolean {
    const point = this.list().find((p) => p.index === index);
    if (!point || point.removed) return false;
    this.client.sendPredicting(
      { type: 'removePressPoint', sceneId: this.scene.id, index },
      { [`pressRemoved:${index}`]: true },
    );
    return true;
  }
}

/** The woven bomb's loader (#15): its phase, and when loading finishes. */
export class RemoteWeaveLoader {
  private readonly listeners = new Set<Listener<SettleOutcome>>();

  constructor(private readonly scene: RemoteScene) {}

  get phase(): WeavePhase {
    return this.scene.state?.weavePhase ?? 'loading';
  }

  onFinish(listener: Listener<SettleOutcome>): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notifyFinished(outcome: SettleOutcome): void {
    for (const listener of this.listeners) listener(outcome);
  }

  dispose(): void {
    this.listeners.clear();
  }
}

/** The builder's Settle (#12), run by the worker's `SceneSettler`. */
export class RemoteBuild {
  private outcomes: { outcome: SettleOutcome; weaveElasticEnergy: number | undefined }[] = [];

  constructor(
    private readonly client: SimClient,
    private readonly scene: RemoteScene,
  ) {}

  get phase(): BuildPhase {
    return this.client.read('buildPhase', this.scene.state?.build?.phase ?? 'building');
  }

  /** How long Settle has run (or ran), s of sim time; 0 while building. */
  get elapsed(): number {
    return this.scene.state?.build?.elapsed ?? 0;
  }

  /**
   * Starts settling and plays (`SceneSettler.startSettle`, then play). Returns false unless the
   * scene is building.
   */
  startSettle(): boolean {
    if (this.phase !== 'building') return false;
    this.client.sendPredicting(
      { type: 'settle', sceneId: this.scene.id },
      { buildPhase: 'settling', playing: true },
    );
    return true;
  }

  /** The next outcome Settle reached (the worker saved the state if it settled), once. */
  takeOutcome(): { outcome: SettleOutcome; weaveElasticEnergy: number | undefined } | undefined {
    return this.outcomes.shift();
  }

  notifySettled(outcome: SettleOutcome, weaveElasticEnergy: number | undefined): void {
    this.outcomes.push({ outcome, weaveElasticEnergy });
  }

  dispose(): void {
    this.outcomes = [];
  }
}

/** Replay mode (#29), run by the worker's `ReplaySession`; poses arrive replayed. */
export class RemoteReplay {
  private readonly listeners = new Set<(state: ReplayState, reason?: ReplayExitReason) => void>();
  private disposed = false;
  /** Whether the live simulation played when the replay started (it resumes on exit). */
  private resumeLive = false;

  constructor(
    private readonly client: SimClient,
    private readonly scene: RemoteScene,
  ) {}

  private get r() {
    return this.scene.state?.replay;
  }

  get active(): boolean {
    return !this.disposed && this.client.read('replayActive', this.r?.active ?? false);
  }

  get canReplay(): boolean {
    return !this.disposed && (this.r?.canReplay ?? false);
  }

  get state(): ReplayState {
    const r = this.r;
    const active = this.active;
    return {
      active,
      playing: active && this.client.read('replayPlaying', r?.playing ?? false),
      time: this.client.read('replayTime', r?.time ?? 0),
      startTime: r?.startTime ?? Number.NaN,
      endTime: r?.endTime ?? Number.NaN,
    };
  }

  /** Seconds the recording holds (`PoseRecorder.plan.seconds`). */
  get seconds(): number {
    return this.scene.info.replaySeconds;
  }

  get samples(): number {
    return this.r?.samples ?? 0;
  }

  get bytes(): number {
    return this.r?.bytes ?? 0;
  }

  /** Changes whenever the shown replay frame does; empty while live. */
  get renderKey(): string {
    return this.r?.renderKey ?? '';
  }

  /** Starts replaying (pausing the live simulation). False if not enough is recorded. */
  enter(): boolean {
    if (this.active) return true;
    if (!this.canReplay) return false;
    this.resumeLive = this.scene.controller.playing;
    this.client.sendPredicting(
      { type: 'replay', sceneId: this.scene.id, action: 'enter' },
      {
        replayActive: true,
        replayPlaying: true,
        replayTime: this.r!.startTime,
        playing: false,
      },
    );
    return true;
  }

  /** Back to the live scene (it resumes if it was playing before the replay). */
  exit(): void {
    if (!this.active) return;
    this.client.sendPredicting(
      { type: 'replay', sceneId: this.scene.id, action: 'exit' },
      // The live simulation resumes if it was playing before the replay.
      { replayActive: false, replayPlaying: false, playing: this.resumeLive },
    );
  }

  /** Plays the replay if paused, else pauses it. Returns whether it now plays. */
  togglePlaying(): boolean {
    if (!this.active) return false;
    const playing = !this.state.playing;
    this.client.sendPredicting(
      { type: 'replay', sceneId: this.scene.id, action: playing ? 'play' : 'pause' },
      { replayPlaying: playing },
    );
    return playing;
  }

  /** Shows `time` (clamped to the recording) and pauses the replay there. */
  seek(time: number): void {
    if (!this.active || !Number.isFinite(time)) return;
    const { startTime, endTime } = this.state;
    const clamped = Math.min(Math.max(time, startTime), endTime);
    this.client.sendPredicting(
      { type: 'seek', sceneId: this.scene.id, time },
      { replayTime: clamped, replayPlaying: false },
    );
  }

  /** Calls `listener` after every change the worker reports (a frame, a seek, enter, exit). */
  onChange(listener: (state: ReplayState, reason?: ReplayExitReason) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notify(state: ReplayState, reason?: ReplayExitReason): void {
    for (const listener of this.listeners) listener(state, reason);
  }

  /** Where the replay draws a segment now, cm; undefined while live. */
  replayedPosition(stick: number, segment: number): Vec3 | undefined {
    const s = this.scene.state;
    if (!s?.replay.active) return undefined;
    const entry = this.scene.sticks[stick];
    if (!entry || !(segment >= 0 && segment < entry.stick.segmentCount)) return undefined;
    const first = this.scene.sticks.slice(0, stick).reduce((n, x) => n + x.stick.segmentCount, 0);
    const o = (first + segment) * SEGMENT_POSE_STRIDE;
    return { x: s.poses[o]!, y: s.poses[o + 1]!, z: s.poses[o + 2]! };
  }

  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
  }
}

/** The scene's stick friction values the trigger panel shows (#15). */
export class RemoteFriction {
  private readonly bases: ReadonlyMap<string, number>;

  constructor(info: SceneInfo) {
    this.bases = new Map(info.sticks.map((s) => [s.name, s.params.friction]));
  }

  get names(): readonly string[] {
    return [...this.bases.keys()];
  }

  /** The stick's own coefficient: its definition's static μ. */
  base(name: string): number {
    const value = this.bases.get(name);
    if (value === undefined) throw new RangeError(`no stick named ${name}`);
    return value;
  }
}
