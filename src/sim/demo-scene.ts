/**
 * The app's scenes: a ground slab, gravity, and either one flexible stick, dropped onto the
 * ground (`'drop'`, the default) or held bent between three press points
 * (`'three-point-bend'`, #10), or a woven stick bomb loaded live (`'basket-weave'`, #15), or the
 * sticks of a {@link SceneDescription} (`'builder'`, #12; woven descriptions, #14, are built as a
 * weave).
 *
 * Headless: Vitest builds the same scene the browser shows. Inputs from the UI arrive in SI
 * (m/s²) and are converted here with `units.ts`.
 */
import { bendProfileFor, isStraight } from './bend-profile';
import {
  DEFAULT_SURFACE,
  GROUND_HALF_EXTENTS,
  SURFACES,
  groundFrictionFor,
  type SurfaceId,
} from './ground';
import { vec3, type Quat, type Vec3 } from './math';
import { PressPoints, type PressPointSpec } from './press-points';
import {
  EMPTY_SCENE,
  isWoven,
  sceneDescriptionErrors,
  stickRotation,
  type SceneDescription,
} from './scene-description';
import { DEFAULT_PRESET, isScenePreset, type ScenePreset } from './scene-presets';
import { mapStickToSim, STICK_SIM_TUNING, type StickSimOptions } from './stick-mapping';
import { WeaveLoader } from './weave-loader';
import { StickFriction } from './friction-control';
import { createStick, type SegmentedStick } from './stick-body';
import {
  DEFAULT_STICK,
  mmToMetres,
  stickDefinitionToSI,
  type StickDefinition,
} from './stick-definition';
import { STANDARD_GRAVITY_SI, accelerationFromSim, accelerationToSim, lengthToSim } from './units';
import {
  basketWeave,
  buildWeave,
  createStickOnProfile,
  weaveDesignFromDescription,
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

/**
 * The three-point-bend preset (#10, story #2) for the standard stick: two supports below the
 * stick 5 cm either side of its centre (span 100 mm, as in ADR 001's spike and #9's beam test)
 * and one press above at mid-span that ramps 5 mm down. That stores ≈ 45 mJ (24·EI·δ²/L³ = 48 mJ
 * for the beam) at a peak bending stress of ≈ 72 MPa, under birch's 100 MPa modulus of rupture.
 *
 * The stick is held 10 cm above the ground. Lower, a released end hits the ground within a few
 * milliseconds and jams the stick against the remaining supports instead of flipping it.
 *
 * The centre press is also a **guide** (#55, `PressPointSpec.guide`): a notched tip that keeps the
 * stick's centre from sliding along or across it, or turning, until any press point is removed. A
 * frictionless stick needs it. Turned by ψ across the rollers, the stick spans span/cos ψ between
 * them, so at a fixed press depth it stores E₀·cos³ψ: turning releases energy, and without
 * friction to resist it the stick twists off within 0.2 s. (The segmented stick is also mildly
 * unstable along its length: its stored energy falls 4% for a 6 mm offset, where a continuous
 * beam is neutral.) In the symmetric held bend the guided point neither slides nor turns, so the
 * guide does no work and changes nothing for a stick with friction; once any press point is
 * removed it lets go, so every release is as free as before.
 *
 * Other sticks (#24) get the same layout scaled to them by {@link threePointBendFor}, with the
 * press depth capped for long, thin ones (#50).
 */
export const THREE_POINT_BEND = Object.freeze({
  /** Height of the straight stick's centre above the ground, cm. */
  height: 10,
  pressPoints: Object.freeze([
    { name: 'Left support', x: -5, side: 'below', depth: 0 },
    { name: 'Right support', x: 5, side: 'below', depth: 0 },
    { name: 'Centre press', x: 0, side: 'above', depth: 0.5, guide: true },
  ] as const satisfies readonly PressPointSpec[]),
});

/** Support span as a fraction of the stick's length (100 mm of the standard 114 mm). */
const BEND_SPAN_FRACTION = 100 / 114;
/**
 * Peak bending strain of the bend, ε = 6·δ·t/span² (Euler–Bernoulli, centre load): 0.6% for the
 * standard stick's 5 mm press, i.e. 72 MPa at E = 12 GPa.
 */
const BEND_PEAK_STRAIN = 0.006;
/**
 * Deepest press, as a fraction of the span (#50). The constant-strain depth grows as span²/t, and
 * at `STICK_LIMITS`' longest, thinnest stick (300 × 0.5 mm) it is 13.9 cm on a 26.3 cm span,
 * which pushes the stick through its supports. At δ = 0.1·span:
 * - the slope at the supports, 3δ/span = 0.3 rad, is still small (tan θ is 3% above θ), so the
 *   Euler–Bernoulli formulas the scene is checked against still hold;
 * - the supports' contact forces tilt by ±θ, symmetrically, so they cancel sideways and the
 *   stick stays centred while its ends slide in over them;
 * - the bend draws the ends in by ≈ 2.4·δ²/span in all, 1.2% of the span each, well inside the
 *   overhang past each support (6% of the length).
 * Every preset is under it (standard 5.0%, jumbo 7.3%, mini 3.8%), so they keep the strain.
 */
export const BEND_MAX_DEPTH_FRACTION = 0.1;

/**
 * {@link THREE_POINT_BEND}'s press points for `def`: supports at the same fraction of its length,
 * and a press deep enough for the same peak strain, δ = ε·span²/(6·t), but at most
 * {@link BEND_MAX_DEPTH_FRACTION} of the span. So a mini stick is bent as hard (relative to its
 * strength) as the standard one, a long, thin custom stick less hard (it stays on its supports),
 * and the standard stick gets exactly {@link THREE_POINT_BEND}'s values.
 */
export function threePointBendFor(def: StickDefinition): readonly PressPointSpec[] {
  const span = lengthToSim(mmToMetres(def.lengthMm)) * BEND_SPAN_FRACTION;
  const thickness = lengthToSim(mmToMetres(def.thicknessMm));
  const depth = Math.min(
    (BEND_PEAK_STRAIN * span * span) / (6 * thickness),
    BEND_MAX_DEPTH_FRACTION * span,
  );
  // Rounded to 0.1 µm, so the standard stick's layout is exactly the documented one.
  const round = (cm: number) => Math.round(cm * 1e5) / 1e5;
  const [left, right, centre] = THREE_POINT_BEND.pressPoints;
  return [
    { ...left, x: round(-span / 2) },
    { ...right, x: round(span / 2) },
    { ...centre, depth: round(depth) },
  ];
}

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
  /** Loads and arms the woven bomb (`basket-weave` only); see {@link WeaveLoader}. */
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
  /** The stick's Jolt coefficient (its static μ, as `mapStickToSim` maps it). */
  private readonly stickFriction: number;

  constructor(options: DemoSceneOptions = {}) {
    const gravitySI = options.gravitySI ?? STANDARD_GRAVITY_SI;
    this.preset = options.preset ?? DEFAULT_PRESET;
    if (!isScenePreset(this.preset)) throw new RangeError(`Unknown preset: ${this.preset}`);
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

      if (this.preset === 'builder') {
        const built = buildDescription(this.world, options.description ?? EMPTY_SCENE);
        this.sticks = built.sticks;
        this.builderWeave = built.weave;
        this.pressPoints = undefined;
        this.weave = undefined;
      } else if (this.preset === 'basket-weave') {
        const bomb = buildWovenBomb(this.world, this.stickDefinition);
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
              threePointBendFor(this.stickDefinition),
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
 * `BASKET_WEAVE`'s layout for `definition` (crossings three segment lengths apart, so each lands
 * on a segment centre), built bent and stress-free at the settling damping ratio, with a
 * {@link WeaveLoader} that tensions it and arms it at the definition's play damping. Proven to hold
 * for the standard stick (`weave.test.ts`); other sticks get the same layout scaled to them.
 */
function buildWovenBomb(
  world: PhysicsWorld,
  definition: StickDefinition,
): { sticks: SceneStick[]; loader: WeaveLoader } {
  const segmentLength = mapStickToSim(definition).segmentLength;
  const design = { ...basketWeave('basket-3x3', 3, 3 * segmentLength), definition };
  const weave = buildWeave(world, design, {
    sim: { dampingRatio: STICK_SIM_TUNING.settlingDampingRatio },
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
 * sticks need (ADR 004); straight ones keep ADR 001's hinges.
 */
function buildDescription(
  world: PhysicsWorld,
  description: SceneDescription,
  sim?: StickSimOptions,
): { sticks: SceneStick[]; weave: Weave | undefined } {
  const errors = sceneDescriptionErrors(description);
  if (errors.length > 0) throw new RangeError(`Invalid scene: ${errors.join('; ')}`);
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
