// `window.__stickPhysics`: simulation state exposed to the Playwright tests (see the
// `physics-testing` skill: e2e asserts on sim state or visible UI, never on canvas pixels).
// Values are plain data in sim units (cm, kg, s) unless the name says otherwise.
import type { PokeRodState } from './render/scene';
import type { Vec3 } from './sim/math';
import type { SurfaceId } from './sim/ground';
import type { PressSide } from './sim/press-points';
import type { StickPose } from './sim/scene-description';
import type { ScenePreset } from './sim/scene-presets';
import type { BuildPhase } from './sim/scene-settler';
import type { StickDefinition } from './sim/stick-definition';
import type { WeavePhase } from './sim/weave-loader';

export type PhysicsStatus = 'loading' | 'ready' | 'error';

export interface BodySnapshot {
  readonly name: string;
  readonly position: Vec3;
  readonly linearVelocity: Vec3;
  readonly angularVelocity: Vec3;
  readonly spawnPosition: Vec3;
  readonly halfExtents: Vec3;
}

export interface PressPointSnapshot {
  readonly name: string;
  /** 1-based; its number key removes it. */
  readonly index: number;
  readonly side: PressSide;
  /** Along the stick from its centre, cm (#35: the layout's value). */
  readonly x: number;
  /** Press depth, cm. */
  readonly depth: number;
  readonly position: Vec3;
  /** Estimated contact force, N. */
  readonly forceN: number;
  readonly touching: boolean;
  readonly removed: boolean;
}

/** Live view of the running simulation; every property is read when accessed. */
export interface SimTestHook {
  /**
   * The physics runs in a worker (ADR 006): true once every command sent so far is reflected
   * here. Values the page cannot predict (positions, energies) arrive one message after a click;
   * wait for this before reading them.
   */
  readonly synced: boolean;
  /** Simulated time, s. */
  readonly time: number;
  readonly frameCount: number;
  /** Effective simulated seconds per wall-clock second (see `FixedStepLoop.simSpeed`); 0 paused. */
  readonly simSpeed: number;
  readonly timeScale: number;
  readonly playing: boolean;
  /** Sim time of the saved state that Reset returns to, s; undefined if none. */
  readonly savedTime: number | undefined;
  /** All bodies, static ground included. */
  readonly bodyCount: number;
  /** Contact pairs in the last substep; counted only while the debug overlay is shown. */
  readonly contactCount: number | undefined;
  /** Total kinetic energy, sim units (kg·cm²/s²). */
  readonly kineticEnergy: number;
  readonly gravitySI: number;
  readonly surface: SurfaceId;
  /** The ground body's Jolt coefficient (not the pair value; see `sim/ground.ts`). */
  readonly groundFriction: number;
  /** The demo stick's definition (real-world units, as the stick panel applied it). */
  readonly stick: StickDefinition & { readonly segmentCount: number };
  readonly bodies: readonly BodySnapshot[];
  readonly preset: ScenePreset;
  /** Empty unless the scene has press points (three-point bend). */
  readonly pressPoints: readonly PressPointSnapshot[];
  /** True once every remaining press point has ramped in (always true without press points). */
  readonly pressRampComplete: boolean;
  /** Per-stick stored bending energy (sim units) and peak stress / modulus of rupture (#13). */
  readonly sticks: readonly StickSnapshot[];
  /** Stability readout (#13); tracked only while the debug overlay is shown. */
  readonly stability: StabilitySnapshot | undefined;
  /** The woven bomb's loading phase (`basket-weave`, `arrowhead`, `x-wing` and `four-stick` scenes only, #15, #121, #122, #120): `unsettled` if it gave up (#84), `relaxed` if its sticks slipped apart (#143). */
  readonly weavePhase: WeavePhase | undefined;
  /** Settled and frozen (#131): no physics step runs, so `frameCount` and the poses stay put. */
  readonly frozen: boolean;
  /** Settle runs hidden (#131, outside debug mode): the poses shown are from before it. */
  readonly preparing: boolean;
}

/** Explosion triggers (#15). Friction is the sticks' Jolt coefficient (unitless). */
export interface TriggersTestHook {
  /** The "All sticks" value, or undefined while each stick keeps its own μ. */
  readonly globalFriction: number | undefined;
  /** Each stick's friction now. */
  readonly sticks: readonly { readonly name: string; readonly friction: number }[];
  /** The predicted holding threshold the panel shows, if read yet. */
  readonly holdingFriction: number | undefined;
  /** Explosions detected (counted while "Slow motion on explosion" is on). */
  readonly explosions: number;
  readonly pokeToolOn: boolean;
  readonly pokeImpulseMilliNewtonSeconds: number;
  /** The last poke's stick and segment. */
  readonly lastPoke: { readonly stick: string; readonly segment: number } | undefined;
  /**
   * Pokes a stick at a segment's centre with the set impulse, as a click in the view does.
   * Direction defaults to straight down. Returns whether it poked.
   */
  poke(stick: string, segment: number, direction?: Vec3): boolean;
  /** A segment's centre, cm (to aim a click with {@link CameraTestHook.project}). */
  segmentPosition(stick: string, segment: number): Vec3 | undefined;
}

export interface StickSnapshot {
  readonly name: string;
  readonly elasticEnergy: number;
  readonly maxStressRatio: number;
}

export interface StabilitySnapshot {
  readonly settled: boolean;
  /** s */
  readonly restingFor: number;
  /** Fastest body's peak point speed, cm/s. */
  readonly maxSpeed: number;
  /** Highest |F_t| / (μ·F_n) over loaded contacts. */
  readonly maxFrictionUtilization: number;
  readonly nearSlipping: number;
  readonly loadedContacts: number;
}

/** The stick bomb builder (#12). Poses in sim units (cm, rad). */
export interface BuilderTestHook {
  readonly phase: BuildPhase;
  /** How long Settle has run (or ran), s of sim time; 0 while building. */
  readonly settleSeconds: number;
  readonly selectedId: string | undefined;
  readonly canUndo: boolean;
  /** Whether gizmo drags in the 3D view snap to the drag grid (#46). */
  readonly snapDrags: boolean;
  readonly canRedo: boolean;
  /** Whether the scene is woven (#14): it lists crossings. */
  readonly woven: boolean;
  /** A woven scene's crossings (#78): stick ids, and which one is over. */
  readonly crossings: readonly { readonly a: string; readonly b: string; readonly over: string }[];
  /**
   * Pairs of sticks that start inside each other (#49): ids, depth (cm), and the stick Raise
   * lifts (absent in a woven scene).
   */
  readonly overlaps: readonly {
    readonly a: string;
    readonly b: string;
    readonly depth: number;
    readonly raise: string | undefined;
  }[];
  /** The scene description being built. */
  readonly sticks: readonly {
    readonly id: string;
    /** The definition's name, e.g. "Standard". */
    readonly size: string;
    readonly held: boolean;
    readonly pose: StickPose;
  }[];
}

export interface CameraTestHook {
  readonly position: Vec3;
  readonly target: Vec3;
  /** Where a sim point (cm) shows on the page, CSS px (#15: aiming a poke). */
  project(point: Vec3): { x: number; y: number };
}

/** Render on demand (#44): e2e checks that a change is drawn, and that an idle page stops drawing. */
export interface RenderTestHook {
  /** Frames drawn so far. Stays put while nothing visible changes. */
  readonly frames: number;
  /** Quality tier (#57): `software` on software WebGL (see `render/render-quality.ts`). */
  readonly quality: 'gpu' | 'software';
  /** The probed WebGL renderer string, if the browser gave one. */
  readonly renderer: string | undefined;
  /** The browser refused a context with `failIfMajorPerformanceCaveat`. */
  readonly majorPerformanceCaveat: boolean;
  /** Whether the canvas really has MSAA, and the shadow map size in effect (texels). */
  readonly antialias: boolean;
  readonly shadowMapSize: number;
  /** The poke tool's rod (#125): its phase, tip (sim cm, while drawn), strikes and contacts. */
  readonly pokeRod: PokeRodState;
}

/** Replay mode (#29). Sim units (cm, s). */
export interface ReplayTestHook {
  readonly active: boolean;
  /** The replay is advancing (not paused or held at the end). */
  readonly playing: boolean;
  /** Shown time while replaying (the newest recorded time while live), s. */
  readonly time: number | undefined;
  /** Recorded window, s (NaN when nothing is recorded). */
  readonly startTime: number | undefined;
  readonly endTime: number | undefined;
  readonly samples: number;
  /** Bytes the recording allocated. */
  readonly bytes: number;
  /** Where the replay draws segment `segment` of the stick at `stick` (scene order); undefined live. */
  replayedPosition(stick: number, segment: number): { x: number; y: number; z: number } | undefined;
}

export interface StickPhysicsTestHook {
  physics: PhysicsStatus;
  /** Present once the physics engine has loaded and the scene is running. */
  sim?: SimTestHook;
  /** Present when 3D rendering started. Render units (m), not sim units. */
  camera?: CameraTestHook;
  /** Present when 3D rendering started. */
  render?: RenderTestHook;
  /** The builder's description and Settle phase (always present; empty until used). */
  builder?: BuilderTestHook;
  /** The explosion triggers panel (#15; always present). */
  triggers?: TriggersTestHook;
  /** Replay mode (#29; always present). */
  replay?: ReplayTestHook;
  /** Test-only controls (always present). */
  debug?: DebugTestHook;
}

/** Test-only controls (#126). */
export interface DebugTestHook {
  /**
   * Makes the physics fail as a real error would: `step` on the next tick (a non-finite body),
   * `worker` by throwing in the worker itself, `load` by refusing the next scene load. Logs
   * errors to the console, as real ones do.
   */
  failPhysics(mode: 'step' | 'worker' | 'load'): void;
}

declare global {
  interface Window {
    __stickPhysics?: StickPhysicsTestHook;
  }
}

/** Creates the hook (replacing any previous one) and returns it. */
export function installTestHook(): StickPhysicsTestHook {
  const hook: StickPhysicsTestHook = { physics: 'loading' };
  window.__stickPhysics = hook;
  return hook;
}
