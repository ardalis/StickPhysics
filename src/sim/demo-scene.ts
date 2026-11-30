/**
 * The app's starting scene: a ground slab, gravity, and one flexible stick dropped onto it.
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
import { createStick, type SegmentedStick } from './stick-body';
import { DEFAULT_STICK, stickDefinitionToSI, type StickDefinition } from './stick-definition';
import { STANDARD_GRAVITY_SI, accelerationFromSim, accelerationToSim } from './units';
import { PhysicsWorld, type SimBody, type WorldOptions } from './world';

/**
 * The demo's one flexible stick (#9): the default (standard) stick, segmented per ADR 001,
 * dropped onto the ground with a small tilt. It uses the definition's play damping ratio
 * (ζ = 0.05), which comes fully to rest on the ground; see `stick-validation.test.ts`.
 */
export const DEMO_STICK = Object.freeze({
  name: 'stick',
  definition: DEFAULT_STICK,
  /** Centre height when dropped, cm. */
  dropHeight: 10,
  /** Small tilt about z (≈ 6°) and x so the landing is not perfectly flat. */
  rotation: Object.freeze(normalizedQuat(0.02, 0, 0.05, 1)),
});

export interface DemoSceneOptions {
  /** Gravity magnitude, m/s², pointing down -y. Default 9.81. */
  readonly gravitySI?: number;
  readonly surface?: SurfaceId;
  /**
   * The demo stick's definition (#24: the stick panel's preset or custom stick). Default
   * {@link DEMO_STICK}'s, the standard preset. Throws a `RangeError` if it is invalid.
   */
  readonly stick?: StickDefinition;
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

/** A named segmented stick; its segments are also listed in {@link DemoScene.bodies}. */
export interface SceneStick {
  readonly name: string;
  readonly stick: SegmentedStick;
  /** Where the stick's centre started, cm. */
  readonly spawnPosition: Vec3;
}

export class DemoScene {
  readonly world: PhysicsWorld;
  readonly ground: SimBody;
  /** Every dynamic body: here, the stick's segments (`stick/segment-0` … from the −x end). */
  readonly bodies: readonly SceneBody[];
  readonly sticks: readonly SceneStick[];
  /** The definition the demo stick was built from. */
  readonly stickDefinition: StickDefinition;
  private currentSurface: SurfaceId;
  /** The stick's Jolt coefficient (its static μ, as `mapStickToSim` maps it). */
  private readonly stickFriction: number;

  constructor(options: DemoSceneOptions = {}) {
    const gravitySI = options.gravitySI ?? STANDARD_GRAVITY_SI;
    this.stickDefinition = options.stick ?? DEMO_STICK.definition;
    this.stickFriction = stickDefinitionToSI(this.stickDefinition).staticFriction; // validates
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

      const spawnPosition = vec3(0, DEMO_STICK.dropHeight, 0);
      const stick = createStick(this.world, this.stickDefinition, {
        position: spawnPosition,
        rotation: DEMO_STICK.rotation,
      });
      this.sticks = [{ name: DEMO_STICK.name, stick, spawnPosition }];
      this.bodies = stick.segments.map((body, i) => ({
        name: `${DEMO_STICK.name}/segment-${i}`,
        body,
        halfExtents: stick.params.segmentHalfExtents,
        spawnPosition: body.position(),
      }));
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
    // The ground's coefficient is solved against the stick's own μ (Jolt's √(μ₁μ₂) rule). A
    // frictionless stick sees μ = 0 on any ground, so any ground value will do there.
    const pair = SURFACES[this.currentSurface].stickPairFriction;
    this.ground.friction =
      this.stickFriction > 0 ? groundFrictionFor(pair, this.stickFriction) : pair;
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
