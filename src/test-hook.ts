// `window.__stickPhysics`: simulation state exposed to the Playwright tests (see the
// `physics-testing` skill: e2e asserts on sim state or visible UI, never on canvas pixels).
// Values are plain data in sim units (cm, kg, s) unless the name says otherwise.
import type { Vec3 } from './sim/math';
import type { SurfaceId } from './sim/ground';
import type { StickDefinition } from './sim/stick-definition';

export type PhysicsStatus = 'loading' | 'ready' | 'error';

export interface BodySnapshot {
  readonly name: string;
  readonly position: Vec3;
  readonly linearVelocity: Vec3;
  readonly angularVelocity: Vec3;
  readonly spawnPosition: Vec3;
  readonly halfExtents: Vec3;
}

/** Live view of the running simulation; every property is read when accessed. */
export interface SimTestHook {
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
}

export interface CameraTestHook {
  readonly position: Vec3;
  readonly target: Vec3;
}

export interface StickPhysicsTestHook {
  physics: PhysicsStatus;
  /** Present once the physics engine has loaded and the scene is running. */
  sim?: SimTestHook;
  /** Present when 3D rendering started. Render units (m), not sim units. */
  camera?: CameraTestHook;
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
