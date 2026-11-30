/**
 * The app's starting scene: a ground slab, gravity, and (for now) one placeholder body.
 *
 * Headless: Vitest builds the same scene the browser shows. Inputs from the UI arrive in SI
 * (m/s²) and are converted here with `units.ts`.
 */
import {
  DEFAULT_SURFACE,
  GROUND_HALF_EXTENTS,
  SURFACES,
  groundFrictionFor,
  type SurfaceId,
} from './ground';
import { vec3, type Quat, type Vec3 } from './math';
import { STANDARD_GRAVITY_SI, accelerationFromSim, accelerationToSim } from './units';
import { PhysicsWorld, type SimBody, type WorldOptions } from './world';

/**
 * PLACEHOLDER (#9): a rigid, stick-sized box that proves the loop and rendering work. #9
 * replaces it with a segmented stick built from a `StickDefinition` (#8). The dimensions are
 * the standard stick's (114 × 2 × 10 mm, ≈ 1.5 g) written out in sim units, not a stick
 * definition, and its friction coefficient stands in for the material model from #8.
 */
export const PLACEHOLDER_BOX = Object.freeze({
  name: 'placeholder-box',
  /** Half extents, cm: length along x, thickness along y, width along z. */
  halfExtents: Object.freeze(vec3(5.7, 0.1, 0.5)),
  /** kg */
  mass: 0.0015,
  /** Jolt per-body coefficient; stands in for wood's static μ until #8. */
  friction: 0.4,
  /** Centre height when dropped, cm. */
  dropHeight: 10,
  /** Small tilt about z (≈ 6°) and x so the landing is not perfectly flat. */
  rotation: Object.freeze(normalizedQuat(0.02, 0, 0.05, 1)),
});

export interface DemoSceneOptions {
  /** Gravity magnitude, m/s², pointing down -y. Default 9.81. */
  readonly gravitySI?: number;
  readonly surface?: SurfaceId;
  /** Passed to {@link PhysicsWorld} (gravity is set from {@link gravitySI}). */
  readonly world?: Omit<WorldOptions, 'gravity'>;
}

/** A named dynamic body the renderer and the test hook can read. */
export interface SceneBody {
  readonly name: string;
  readonly body: SimBody;
  /** Box half extents, cm. */
  readonly halfExtents: Vec3;
  /** Where the body started, cm. */
  readonly spawnPosition: Vec3;
}

export class DemoScene {
  readonly world: PhysicsWorld;
  readonly ground: SimBody;
  readonly bodies: readonly SceneBody[];
  private currentSurface: SurfaceId;

  constructor(options: DemoSceneOptions = {}) {
    const gravitySI = options.gravitySI ?? STANDARD_GRAVITY_SI;
    this.world = new PhysicsWorld({
      ...options.world,
      gravity: vec3(0, -accelerationToSim(validGravity(gravitySI)), 0),
    });
    try {
      this.ground = this.world.addBox({
        halfExtents: GROUND_HALF_EXTENTS,
        position: vec3(0, -GROUND_HALF_EXTENTS.y, 0),
        motion: 'static',
      });
      this.currentSurface = options.surface ?? DEFAULT_SURFACE;
      this.applySurface();

      const box = PLACEHOLDER_BOX;
      const spawnPosition = vec3(0, box.dropHeight, 0);
      const body = this.world.addBox({
        halfExtents: box.halfExtents,
        position: spawnPosition,
        rotation: box.rotation,
        motion: 'dynamic',
        mass: box.mass,
        friction: box.friction,
      });
      this.bodies = [{ name: box.name, body, halfExtents: box.halfExtents, spawnPosition }];
    } catch (error) {
      this.world.dispose();
      throw error;
    }
  }

  get surface(): SurfaceId {
    return this.currentSurface;
  }

  setSurface(surface: SurfaceId): void {
    if (!Object.hasOwn(SURFACES, surface)) throw new RangeError(`Unknown surface: ${surface}`);
    this.currentSurface = surface;
    this.applySurface();
  }

  /** Gravity magnitude, m/s². */
  get gravitySI(): number {
    return accelerationFromSim(-this.world.gravity().y);
  }

  /** Sets the gravity magnitude (m/s², ≥ 0), pointing down -y. */
  setGravitySI(metresPerSecondSq: number): void {
    this.world.setGravity(vec3(0, -accelerationToSim(validGravity(metresPerSecondSq)), 0));
  }

  dispose(): void {
    this.world.dispose();
  }

  private applySurface(): void {
    // The ground's coefficient is solved against the placeholder's; #8/#9 pass the stick's.
    this.ground.friction = groundFrictionFor(
      SURFACES[this.currentSurface].stickPairFriction,
      PLACEHOLDER_BOX.friction,
    );
  }
}

function validGravity(value: number): number {
  if (!(value >= 0) || !Number.isFinite(value)) {
    throw new RangeError(`gravity must be a finite number ≥ 0 m/s², got ${value}`);
  }
  return value;
}

function normalizedQuat(x: number, y: number, z: number, w: number): Quat {
  const n = Math.hypot(x, y, z, w);
  return { x: x / n, y: y / n, z: z / n, w: w / n };
}
