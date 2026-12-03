/**
 * The messages between the main thread (`app/sim-client.ts`) and the physics worker
 * (`worker/sim-host.ts`), ADR 006. Plain data only: everything here survives `postMessage`'s
 * structured clone, and the typed arrays in a {@link Snapshot} are transferred, not copied.
 *
 * Headless (types and layout constants only), so both sides and Vitest share it.
 */
import type { ReplayExitReason, ReplayState } from '../app/replay';
import type { SurfaceId } from '../sim/ground';
import type { Vec3 } from '../sim/math';
import type { PressPointState, PressSide } from '../sim/press-points';
import type { SceneLoadOptions } from '../sim/scene-load';
import type { ScenePreset } from '../sim/scene-presets';
import type { BuildPhase, SettleOutcome } from '../sim/scene-settler';
import type { ResetTarget, StabilityReport } from '../sim/sim-controller';
import type { StickDefinition } from '../sim/stick-definition';
import type { StickSimParameters } from '../sim/stick-mapping';
import type { WeavePhase } from '../sim/weave-loader';

/** The time scale slow motion switches to when an explosion is detected (#15). */
export const EXPLOSION_TIME_SCALE = 0.1;

/** Wall time over which {@link Snapshot.keepingUp} is judged, s. */
export const PACE_WINDOW_SECONDS = 0.5;

/** Numbers per segment in {@link Snapshot.velocities}: linear then angular velocity, cm/s, rad/s. */
export const VELOCITY_STRIDE = 6;

/** Numbers per stick in {@link Snapshot.stickValues}; offsets below. */
export const STICK_VALUE_STRIDE = 5;
export const STICK_ELASTIC_ENERGY = 0;
export const STICK_MAX_STRESS_RATIO = 1;
/** 1 while the stick moves and the structure has not settled (#13), else 0. */
export const STICK_UNSTABLE = 2;
/** 1 while the stick is held (kinematic, #12). */
export const STICK_HELD = 3;
/** 1 once the stick's bodies are gone from the world. */
export const STICK_REMOVED = 4;

// ---- main thread → worker -------------------------------------------------------------------

/**
 * Commands that act on what the user saw (a stick, a press point, the replay) carry the scene's
 * id ({@link SceneInfo.id}): if another scene replaced it meanwhile, the worker drops them.
 */
export type Command =
  /** Builds a scene; the old one keeps running if this one fails (`loadFailed`). */
  | { readonly type: 'load'; readonly id: number; readonly options: SceneLoadOptions }
  | { readonly type: 'play' }
  | { readonly type: 'pause' }
  /** One fixed frame, only while paused (`SimController.stepOnce`). */
  | { readonly type: 'step' }
  | { readonly type: 'save' }
  | { readonly type: 'reset' }
  | { readonly type: 'clearSaved' }
  | { readonly type: 'timeScale'; readonly value: number }
  | { readonly type: 'surface'; readonly surface: SurfaceId }
  | { readonly type: 'gravity'; readonly gravitySI: number }
  /** The debug overlay shows: count contacts and track stability (they slow stepping). */
  | { readonly type: 'overlay'; readonly on: boolean }
  /**
   * "Slow motion on explosion" (#15): the worker's explosion detector samples every frame it
   * steps, right after a reset, and before a poke (#108), and switches to
   * {@link EXPLOSION_TIME_SCALE} when the bomb lets go.
   */
  | { readonly type: 'autoSlowMotion'; readonly on: boolean }
  /** "Record for replay" (#29). */
  | { readonly type: 'recording'; readonly on: boolean }
  /**
   * The user's friction settings (#15). The host applies them to every scene, except to a woven
   * bomb that is still loading (it tensions at its own μ until it arms).
   */
  | {
      readonly type: 'friction';
      readonly global: number | undefined;
      readonly overrides: readonly (readonly [string, number])[];
    }
  /** Poke stick `stick` (scene order) at `point` (cm) along `direction` (#15). */
  | {
      readonly type: 'poke';
      readonly sceneId: number;
      readonly stick: number;
      readonly point: Vec3;
      readonly direction: Vec3;
      readonly milliNewtonSeconds: number;
    }
  /** Releases press point `index` (1-based, #10). */
  | { readonly type: 'removePressPoint'; readonly sceneId: number; readonly index: number }
  /** The builder's Settle (#12): release and settle, playing. */
  | { readonly type: 'settle'; readonly sceneId: number }
  /**
   * Replay mode (#29). Play and pause say what the user saw: a toggle could flip the wrong way
   * if the replay reached its end in the worker meanwhile.
   */
  | {
      readonly type: 'replay';
      readonly sceneId: number;
      readonly action: 'enter' | 'exit' | 'play' | 'pause';
    }
  | { readonly type: 'seek'; readonly sceneId: number; readonly time: number }
  | { readonly type: 'query'; readonly id: number; readonly query: 'holdingFriction' }
  /**
   * Test only (#126; the e2e hook's `debug.failPhysics`): `step` makes the next tick throw, as a
   * non-finite body would (the host's `error` event); `worker` throws in the worker outside the
   * host (the worker's `error` event); `load` makes the next load fail to build (`loadFailed`); sent twice, the next two.
   * It harms nothing but this page's own simulation, which "Restart simulation" recovers.
   */
  | { readonly type: 'testFail'; readonly mode: TestFailMode };

/** See the `testFail` command. */
export type TestFailMode = 'step' | 'worker' | 'load';

/** Every command one main-thread task issued, applied whole and in order (ADR 006 §3). */
export interface CommandBatch {
  readonly kind: 'commands';
  /** Increases by one per batch. State messages acknowledge the last one applied. */
  readonly seq: number;
  readonly commands: readonly Command[];
}

/** The page was hidden or shown: the worker stops ticking while hidden. */
export interface VisibilityMessage {
  readonly kind: 'visible';
  readonly visible: boolean;
}

export type ClientMessage = CommandBatch | VisibilityMessage;

// ---- worker → main thread -------------------------------------------------------------------

/** What does not change for the life of a scene. Sent once, with the first state after a load. */
export interface SceneInfo {
  /** The `load` command's id. */
  readonly id: number;
  readonly preset: ScenePreset;
  readonly stickDefinition: StickDefinition;
  /** The applied definition's segment count (for the hook when the scene has no sticks). */
  readonly segmentCount: number;
  /** Fixed frame length, s. */
  readonly frameDt: number;
  readonly sticks: readonly {
    readonly name: string;
    readonly params: StickSimParameters;
    readonly spawnPosition: Vec3;
  }[];
  /** Every segment, sticks in scene order: the layout of `poses` and `velocities`. */
  readonly bodies: readonly {
    readonly name: string;
    readonly spawnPosition: Vec3;
    readonly halfExtents: Vec3;
  }[];
  /** The three-point bend's press points; undefined in other scenes. */
  readonly pressPoints:
    | readonly {
        readonly name: string;
        readonly index: number;
        readonly side: PressSide;
        readonly x: number;
        readonly depth: number;
      }[]
    | undefined;
  /** Size of a press point's capsule, cm (`PRESS_POINT_RADIUS`, `PRESS_POINT_HALF_LENGTH`). */
  readonly pressPointShape: { readonly radius: number; readonly halfLength: number };
  /** A built-in woven bomb (`basket-weave`, `arrowhead`, `x-wing`, `four-stick`) has a loader (#15, #121, #122, #120). */
  readonly hasWeaveLoader: boolean;
  /** A woven builder scene (#14): Settle loads its weave. */
  readonly builderWeave: boolean;
  /** How many seconds replay records (#29). */
  readonly replaySeconds: number;
}

/** Counts and energies the overlay shows (`SimStats` without the per-call fields). */
export interface SnapshotStats {
  readonly bodyCount: number;
  readonly contactCount: number | undefined;
  readonly kineticEnergy: number;
  readonly elasticEnergy: number | undefined;
  /** Re-read at most every `STABILITY_REFRESH_SECONDS` while tracked (one contact read each). */
  readonly stability: StabilityReport | undefined;
}

export interface ReplaySnapshot extends ReplayState {
  readonly canReplay: boolean;
  readonly samples: number;
  readonly bytes: number;
  /** `ReplaySession.renderKey`: changes whenever the shown replay frame does. */
  readonly renderKey: string;
}

/** Everything the main thread mirrors, as of one moment in the worker. Sim units. */
export interface Snapshot {
  /** The scene ({@link SceneInfo.id}) this describes. */
  readonly sceneId: number;
  readonly frameCount: number;
  /** s */
  readonly time: number;
  readonly playing: boolean;
  readonly timeScale: number;
  readonly simSpeed: number;
  readonly isBehind: boolean;
  /**
   * Over the last {@link PACE_WINDOW_SECONDS} of wall time playing, the simulation advanced at
   * least half as far as the time scale asks: it keeps up. True until a window has been measured
   * (after a load, a reset, play or a new time scale), and while paused.
   */
  readonly keepingUp: boolean;
  /** `SimController.interpolationAlpha` when this was taken; undefined while paused. */
  readonly alpha: number | undefined;
  readonly poseVersion: number;
  readonly posesMoving: boolean;
  /**
   * The scene is frozen (#131): settled, and nothing steps until a change thaws it. The page
   * draws nothing new and the worker sends nothing while it stays so.
   */
  readonly frozen: boolean;
  /**
   * Settle runs hidden (#131, outside debug mode): `poses` hold the poses from before it, and
   * the scene appears at rest once it ends.
   */
  readonly preparing: boolean;
  /** The saved state Reset returns to (if it still fits the world), s and frame. */
  readonly savedTime: number | undefined;
  readonly savedFrame: number | undefined;
  readonly stats: SnapshotStats;
  readonly gravitySI: number;
  readonly surface: SurfaceId;
  readonly groundFriction: number;
  /**
   * What the views draw: every segment's pose (`SEGMENT_POSE_STRIDE` each), sticks in scene
   * order; during a replay, the replayed poses. Transferred.
   */
  readonly poses: Float64Array;
  /** The live poses during a replay (the views show the recording); undefined otherwise. */
  readonly livePoses: Float64Array | undefined;
  /** {@link VELOCITY_STRIDE} per segment, in `poses` order. Transferred. */
  readonly velocities: Float64Array;
  /** {@link STICK_VALUE_STRIDE} per stick. Transferred. */
  readonly stickValues: Float64Array;
  /** Press points (three-point bend only); during a replay, the replayed ones are drawn. */
  readonly pressPoints:
    | {
        readonly list: readonly PressPointState[];
        /** What the views draw (the replayed states during a replay). */
        readonly drawn: readonly PressPointState[];
        readonly version: number;
        readonly touchingMask: number;
        readonly rampComplete: boolean;
      }
    | undefined;
  readonly weavePhase: WeavePhase | undefined;
  /** Explosions the detector has seen (while "Slow motion on explosion" is on), every scene. */
  readonly explosions: number;
  /** The builder's Settle (builder scene only). */
  readonly build: { readonly phase: BuildPhase; readonly elapsed: number } | undefined;
  readonly replay: ReplaySnapshot;
}

export type HostEvent =
  | { readonly type: 'reset'; readonly target: ResetTarget }
  /** The builder's Settle finished; the host saved the state if it settled. */
  | {
      readonly type: 'settled';
      readonly outcome: SettleOutcome;
      /** A woven builder scene's elastic energy when it finished (#78). */
      readonly weaveElasticEnergy: number | undefined;
    }
  /** The woven bomb finished loading, armed or not (#84). */
  | { readonly type: 'weaveFinished'; readonly outcome: SettleOutcome }
  | { readonly type: 'poked'; readonly stick: string; readonly segment: number }
  /** An explosion switched the time scale to {@link EXPLOSION_TIME_SCALE}; it was `scaleBefore`. */
  | { readonly type: 'explosion'; readonly scaleBefore: number }
  | { readonly type: 'replay'; readonly state: ReplayState; readonly reason?: ReplayExitReason }
  /** A load that passed validation failed to build; the previous scene keeps running. */
  | { readonly type: 'loadFailed'; readonly id: number; readonly message: string }
  /** The simulation stopped after an error; nothing runs any more. */
  | { readonly type: 'error'; readonly message: string };

/** A {@link HostEvent} and the scene ({@link SceneInfo.id}) it happened in, if any. */
export type SceneEvent = HostEvent & { readonly sceneId: number | undefined };

export interface QueryReply {
  readonly id: number;
  /** The answer, or undefined if there was no scene to ask. */
  readonly value: number | undefined;
}

export interface StateMessage {
  readonly kind: 'state';
  /** The last {@link CommandBatch.seq} applied (0 before any). */
  readonly ack: number;
  /** Present right after a load built. */
  readonly scene: SceneInfo | undefined;
  /** Undefined only before the first scene was built. */
  readonly snapshot: Snapshot | undefined;
  /** In the order they happened, after the scene and snapshot are applied. */
  readonly events: readonly SceneEvent[];
  readonly replies: readonly QueryReply[];
}

export type HostMessage =
  | { readonly kind: 'ready' }
  /** The physics engine could not start. */
  | { readonly kind: 'fatal'; readonly message: string }
  | StateMessage;

/** The buffers of `message` to transfer with it. */
export function transferablesOf(message: HostMessage): ArrayBuffer[] {
  if (message.kind !== 'state' || !message.snapshot) return [];
  const s = message.snapshot;
  const arrays = [s.poses, s.velocities, s.stickValues, s.livePoses];
  return arrays.flatMap((a) => (a ? [a.buffer as ArrayBuffer] : []));
}
