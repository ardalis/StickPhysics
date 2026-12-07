/**
 * The app's scenes: a ground slab, gravity, and either one flexible stick, dropped onto the
 * ground (`'drop'`, the default) or held bent between three press points
 * (`'three-point-bend'`, #10), or a woven stick bomb loaded live (`'basket-weave'`, #15;
 * `'arrowhead'`, #121; `'x-wing'`, #122; `'four-stick'`, #120), or the
 * sticks of a {@link SceneDescription} (`'builder'`, #12; woven descriptions, #14, are built as a
 * weave), or the block tower game's 54 rigid blocks (`'block-tower'`, #176).
 *
 * Headless: Vitest builds the same scene the browser shows. Inputs from the UI arrive in SI
 * (m/s²) and are converted here with `units.ts`.
 */
import { bendProfileFor, isStraight } from './bend-profile';
import { buildTower } from './block-tower';
import { BLOCK_DEFINITION } from './tower-status';
import { DEFAULT_SURFACE, SURFACES, addGround, groundFrictionFor, type SurfaceId } from './ground';
import { vec3, type Quat, type Vec3 } from './math';
import { THREE_POINT_BEND, pressLayoutSpecs, type PressLayout } from './press-layout';
import { PressPoints } from './press-points';
import { EMPTY_SCENE, isWoven, stickRotation, type SceneDescription } from './scene-description';
import { validDescription, validGravity, validLayout, validSurface } from './scene-load';
import {
  DEFAULT_PRESET,
  isScenePreset,
  isWovenPreset,
  type ScenePreset,
  type WovenPreset,
} from './scene-presets';
import { STICK_SIM_TUNING, type StickSimOptions } from './stick-mapping';
import { WeaveLoader } from './weave-loader';
import { StickFriction } from './friction-control';
import { createStick, type SegmentedStick } from './stick-body';
import { DEFAULT_STICK, stickDefinitionToSI, type StickDefinition } from './stick-definition';
import { STANDARD_GRAVITY_SI, accelerationFromSim, accelerationToSim } from './units';
import {
  arrowheadDesign,
  fourStickDefinition,
  fourStickDesign,
  xWingDesign,
  buildWeave,
  createStickOnProfile,
  weaveDesignFromDescription,
  wovenBombDesign,
  wovenBombSegmentCount,
  type Weave,
} from './weave';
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

export { BEND_MAX_DEPTH_FRACTION, THREE_POINT_BEND, threePointBendFor } from './press-layout';

export interface DemoSceneOptions {
  /** Gravity magnitude, m/s², pointing down -y. Default 9.81. */
  readonly gravitySI?: number;
  readonly surface?: SurfaceId;
  /** Which scene to build. Default `'drop'`. */
  readonly preset?: ScenePreset;
  /**
   * The demo stick's definition (#24: the stick panel's preset or custom stick), in the
   * single-stick scenes; in the builder, the ground friction is solved against it. Default {@link DEMO_STICK}'s, the standard preset.
   * Throws a `RangeError` if it is invalid.
   */
  readonly stick?: StickDefinition;
  /**
   * The sticks of the `'builder'` scene (ignored by the other presets). Default: no sticks.
   * Held sticks start kinematic (`SegmentedStick.setHeld`).
   */
  readonly description?: SceneDescription;
  /**
   * Where the three-point bend's press points go (#35; ignored by the other presets). Default:
   * `threePointBendFor`'s layout for {@link stick}. Throws a `RangeError` if it cannot bend the
   * stick (`pressLayoutErrors`).
   */
  readonly pressLayout?: PressLayout | undefined;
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
  /** `'stick'` in the single-stick scenes; the description's stick id in the builder. */
  readonly name: string;
  readonly stick: SegmentedStick;
  /** Where the stick's centre started, cm. */
  readonly spawnPosition: Vec3;
}

export class DemoScene {
  readonly world: PhysicsWorld;
  readonly ground: SimBody;
  /** Every dynamic body: the sticks' segments (`<stick name>/segment-0` … from the −x end). */
  readonly bodies: readonly SceneBody[];
  readonly sticks: readonly SceneStick[];
  readonly preset: ScenePreset;
  /** The definition the demo stick was built from. */
  readonly stickDefinition: StickDefinition;
  /** The press points holding the stick (three-point bend only). */
  readonly pressPoints: PressPoints | undefined;
  /**
   * Loads and arms the woven bomb (`basket-weave`, `arrowhead`, `x-wing`, `four-stick`); see
   * {@link WeaveLoader}.
   */
  readonly weave: WeaveLoader | undefined;
  /**
   * The weave of a woven builder scene (#14): built stress-free; the builder's Settle
   * (`SceneSettler`) loads it. Undefined in every other scene.
   */
  readonly builderWeave: Weave | undefined;
  /**
   * The sticks' friction (#15): the global value and per-stick overrides of the friction trigger.
   * Setting the global value re-solves the ground's coefficient for it, so stick–ground pairs
   * keep the surface's value and only the friction between sticks changes.
   */
  readonly friction: StickFriction;
  private currentSurface: SurfaceId;
  /**
   * The sticks' Jolt coefficient (their static μ, as `mapStickToSim` maps it): the stick's own,
   * or the 4-stick bomb's raised one (`fourStickDefinition`, #120), so the ground is solved
   * against the μ the sticks were built with.
   */
  private readonly stickFriction: number;

  constructor(options: DemoSceneOptions = {}) {
    const gravitySI = options.gravitySI ?? STANDARD_GRAVITY_SI;
    this.preset = options.preset ?? DEFAULT_PRESET;
    if (!isScenePreset(this.preset)) throw new RangeError(`Unknown preset: ${this.preset}`);
    this.stickDefinition = options.stick ?? DEMO_STICK.definition;
    const stickFriction = stickDefinitionToSI(
      this.preset === 'four-stick'
        ? fourStickDefinition(this.stickDefinition)
        : this.stickDefinition,
    ).staticFriction; // validates
    // The tower's blocks are not the stick panel's sticks: they keep their own wood (#176).
    this.stickFriction =
      this.preset === 'block-tower' ? BLOCK_DEFINITION.staticFriction : stickFriction;
    this.world = new PhysicsWorld({
      ...options.world,
      gravity: vec3(0, -accelerationToSim(validGravity(gravitySI)), 0),
    });
    try {
      this.ground = addGround(this.world);
      this.currentSurface = validSurface(options.surface ?? DEFAULT_SURFACE);
      this.applySurface();

      if (this.preset === 'block-tower') {
        this.sticks = buildTower(this.world);
        this.builderWeave = undefined;
        this.pressPoints = undefined;
        this.weave = undefined;
      } else if (this.preset === 'builder') {
        const built = buildDescription(this.world, options.description ?? EMPTY_SCENE);
        this.sticks = built.sticks;
        this.builderWeave = built.weave;
        this.pressPoints = undefined;
        this.weave = undefined;
      } else if (isWovenPreset(this.preset)) {
        const bomb = buildWovenBomb(this.world, this.preset, this.stickDefinition);
        this.sticks = bomb.sticks;
        this.weave = bomb.loader;
        this.builderWeave = undefined;
        this.pressPoints = undefined;
      } else {
        this.weave = undefined;
        this.builderWeave = undefined;
        const bend = this.preset === 'three-point-bend';
        const spawnPosition = vec3(0, bend ? THREE_POINT_BEND.height : DEMO_STICK.dropHeight, 0);
        // The bend starts straight and level; the drop is tilted so it does not land flat.
        const rotation = bend ? undefined : DEMO_STICK.rotation;
        const stick = createStick(this.world, this.stickDefinition, {
          position: spawnPosition,
          ...(rotation && { rotation }),
        });
        this.pressPoints = bend
          ? new PressPoints(
              this.world,
              stick,
              { position: spawnPosition },
              pressLayoutSpecs(validLayout(options.pressLayout, this.stickDefinition)),
            )
          : undefined;
        this.sticks = [{ name: DEMO_STICK.name, stick, spawnPosition }];
      }
      this.friction = new StickFriction(this.sticks);
      this.friction.onChange(() => this.applySurface());
      this.bodies = this.sticks.flatMap(({ name, stick }) =>
        stick.segments.map((body, i) => ({
          name: `${name}/segment-${i}`,
          body,
          halfExtents: stick.params.segmentHalfExtents,
          spawnPosition: body.position(),
        })),
      );
    } catch (error) {
      this.world.dispose();
      throw error;
    }
  }

  get surface(): SurfaceId {
    return this.currentSurface;
  }

  setSurface(surface: SurfaceId): void {
    this.currentSurface = validSurface(surface);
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
    this.weave?.dispose();
    // Press points first: they free their own Jolt temporaries (the world frees the bodies).
    this.pressPoints?.dispose();
    this.world.dispose();
  }

  private applySurface(): void {
    // The ground's coefficient is solved against the stick's own μ (Jolt's √(μ₁μ₂) rule). A
    // frictionless stick sees μ = 0 on any ground, so any ground value will do there.
    const pair = SURFACES[this.currentSurface].stickPairFriction;
    const stick = this.friction?.global ?? this.stickFriction; // unset while building
    this.ground.friction = stick > 0 ? groundFrictionFor(pair, stick) : pair;
  }
}

/**
 * A built-in woven bomb for `definition` sticks: `wovenBombDesign`'s 3 × 3 layout
 * (`basket-weave`; `BASKET_WEAVE` for the standard stick: crossings three segment lengths apart,
 * each on a segment centre; a stick wider than its segments, such as jumbo, is woven on fewer,
 * longer ones, #99), `arrowheadDesign`'s (`arrowhead`, #121), `xWingDesign`'s (`x-wing`, #122)
 * or `fourStickDesign`'s (`four-stick`, #120, whose sticks grip harder: `fourStickDefinition`).
 * It is built bent and stress-free at the settling damping ratio, with a {@link WeaveLoader} that
 * tensions it and arms it at the definition's play damping. The woven bomb is proven to arm and
 * hold for the standard and jumbo sticks under layout perturbations (`woven-bomb-*.test.ts`), the
 * Arrowhead, the X-Wing and the 4-stick bomb for the standard stick (`arrowhead-bomb.test.ts`,
 * `x-wing-bomb.test.ts`, `four-stick-bomb.test.ts`); other sticks get the same layout rule, and
 * the loader reports one that does not come to rest.
 */
function buildWovenBomb(
  world: PhysicsWorld,
  preset: WovenPreset,
  definition: StickDefinition,
): { sticks: SceneStick[]; loader: WeaveLoader } {
  const design =
    preset === 'arrowhead'
      ? arrowheadDesign(definition)
      : preset === 'x-wing'
        ? xWingDesign(definition)
        : preset === 'four-stick'
          ? fourStickDesign(definition)
          : wovenBombDesign(definition);
  const weave = buildWeave(world, design, {
    sim: {
      dampingRatio: STICK_SIM_TUNING.settlingDampingRatio,
      segmentCount: wovenBombSegmentCount(definition),
    },
  });
  const loader = new WeaveLoader(world, weave, { playDampingRatio: definition.dampingRatio });
  const sticks = weave.sticks.map((stick, i) => ({
    name: design.sticks[i]!.name,
    stick,
    spawnPosition: stick.centerOfMass(),
  }));
  return { sticks, loader };
}

/**
 * One segmented stick per description entry, held if the entry says so: at its pose, or, in a
 * woven description (#14), on the weave, built stress-free (`buildWeave`). A bent entry (#47) of
 * a plain description is laid on its bend (`createStickOnProfile`) with twisting joints, as woven
 * sticks need (ADR 004); straight ones keep ADR 001's hinges, which stay the default (ADR 005).
 * A bent stick with fewer than `MIN_TWIST_SEGMENT_COUNT` segments gets hinges as well (#86).
 */
function buildDescription(
  world: PhysicsWorld,
  description: SceneDescription,
  sim?: StickSimOptions,
): { sticks: SceneStick[]; weave: Weave | undefined } {
  validDescription(description);
  if (isWoven(description)) {
    const weave = buildWeave(world, weaveDesignFromDescription(description), sim && { sim });
    const sticks = description.sticks.map(({ id, held }, i) => {
      const stick = weave.sticks[i]!;
      if (held) stick.setHeld(true);
      return { name: id, stick, spawnPosition: stick.centerOfMass() };
    });
    return { sticks, weave };
  }
  const sticks = description.sticks.map(({ id, definition, pose, held }) => {
    const spawnPosition = vec3(pose.x, pose.height, pose.z);
    const placement = { position: spawnPosition, rotation: stickRotation(pose) };
    const stick = isStraight(pose.bend)
      ? createStick(world, definition, placement)
      : createStickOnProfile(world, definition, {
          ...placement,
          profile: bendProfileFor(definition, pose.bend!),
          sim: { torsion: true },
        });
    if (held) stick.setHeld(true);
    return { name: id, stick, spawnPosition };
  });
  return { sticks, weave: undefined };
}

function normalizedQuat(x: number, y: number, z: number, w: number): Quat {
  const n = Math.hypot(x, y, z, w);
  return { x: x / n, y: y / n, z: z / n, w: w / n };
}
