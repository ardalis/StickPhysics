// Fixtures for the woven bomb's robustness tests (#14, #84): #15's `'basket-weave'` bomb, built
// as `DemoScene` builds it and loaded by `WeaveLoader`, with its layout perturbed by amounts far
// below anything a user could see. A preset must not arm or hold only for one exact float
// sequence. Headless; sim units (cm, kg, s).
import { addGround, SURFACES, groundFrictionFor, type SurfaceId } from '../ground';
import { vec3 } from '../math';
import { DEFAULT_STICK, stickDefinitionToSI, type StickDefinition } from '../stick-definition';
import { STICK_SIM_TUNING } from '../stick-mapping';
import { accelerationToSim, energyToSim } from '../units';
import {
  buildWeave,
  wovenBombDesign,
  wovenBombSegmentCount,
  type Weave,
  type WeaveDesign,
} from '../weave';
import { WeaveLoader } from '../weave-loader';
import { PhysicsWorld, type SimBody } from '../world';

/**
 * Longest any perturbed woven bomb may take to arm, s of sim time. Measured with ADR 001's
 * Baumgarte amendment (#84): 2.7–3.7 s on the app's 10 m ground, 1.2–4.1 s over 2, 4, 10 and
 * 20 m grounds. Before it, 1.3–10.8 s or never, depending on the float path.
 */
export const WOVEN_BOMB_MAX_ARM_TIME = 8;

/**
 * Least stored energy of an armed jumbo woven bomb (#99), sim units: 20 mJ. Measured 28.6–28.9 mJ
 * (the standard bomb: ≈ 118 mJ; its crossings are nearer the sticks' middles).
 */
export const JUMBO_MIN_STORED = energyToSim(0.02);

/** One layout perturbation: spacing change, cm, added to every crossing offset; relative jitter. */
export interface WeavePerturbation {
  readonly label: string;
  readonly spacing: number;
  readonly jitter: number;
}

const SPACINGS = [0, 0.005, -0.005, 0.01, -0.01]; // 0, ±0.05 mm, ±0.1 mm
const JITTERS = [0, 1e-9, -1e-9, 1e-6];

const label = (spacing: number, jitter: number) =>
  `${spacing === 0 ? '±0' : `${spacing > 0 ? '+' : '−'}${Math.abs(spacing * 10)} mm`} spacing, ` +
  `${jitter === 0 ? 'no' : `${jitter > 0 ? '+' : '−'}${Math.abs(jitter).toExponential(0)}`} jitter`;

/** #84's set: spacing 0, ±0.05 mm, ±0.1 mm × jitter 0, ±1e-9, +1e-6 (20 layouts). */
export const WEAVE_PERTURBATIONS: readonly WeavePerturbation[] = SPACINGS.flatMap((spacing) =>
  JITTERS.map((jitter) => ({ label: label(spacing, jitter), spacing, jitter })),
);

/** The perturbation of {@link WEAVE_PERTURBATIONS} with this spacing and jitter. */
export function weavePerturbation(spacing: number, jitter: number): WeavePerturbation {
  const p = WEAVE_PERTURBATIONS.find((q) => q.spacing === spacing && q.jitter === jitter);
  if (!p) throw new RangeError(`No perturbation ${spacing} cm, ${jitter}`);
  return p;
}

/**
 * The woven bomb's layout for `definition` (`wovenBombDesign`, as `DemoScene` builds it;
 * `BASKET_WEAVE` for the default, standard stick) with every non-zero centre coordinate moved
 * `spacing` cm further out, then each stick's x, z and yaw scaled by 1 + jitter·cᵢ (cᵢ in
 * [−1, 1], a fixed different value per stick) plus small offsets of the same order, so no two
 * sticks move alike.
 */
export function perturbedBasketWeave(
  { spacing, jitter }: WeavePerturbation,
  definition: StickDefinition = DEFAULT_STICK,
): WeaveDesign {
  const design = wovenBombDesign(definition);
  const out = (v: number) => (v === 0 ? 0 : Math.sign(v) * (Math.abs(v) + spacing));
  return {
    ...design,
    sticks: design.sticks.map((s, i) => {
      const scale = 1 + jitter * (((i * 7919) % 13) / 6 - 1);
      return {
        ...s,
        center: {
          x: out(s.center.x) * scale + jitter * 1e-3 * (i % 2),
          z: out(s.center.z) * scale,
        },
        heading: s.heading * scale + jitter * (i - 2.5),
      };
    }),
  };
}

/**
 * Any `design` perturbed as {@link perturbedBasketWeave} perturbs the woven bomb, for layouts
 * that are not a grid (the Arrowhead, #121): every stick centre moved `spacing` cm further from
 * the sticks' mean centre, then each stick's x, z and yaw scaled by 1 + jitter·cᵢ (the same cᵢ)
 * plus the same small offsets.
 */
export function perturbedDesign(
  design: WeaveDesign,
  { spacing, jitter }: WeavePerturbation,
): WeaveDesign {
  const n = design.sticks.length;
  const cx = design.sticks.reduce((sum, s) => sum + s.center.x, 0) / n;
  const cz = design.sticks.reduce((sum, s) => sum + s.center.z, 0) / n;
  return {
    ...design,
    sticks: design.sticks.map((s, i) => {
      const dx = s.center.x - cx;
      const dz = s.center.z - cz;
      const r = Math.hypot(dx, dz) || 1;
      const scale = 1 + jitter * (((i * 7919) % 13) / 6 - 1);
      return {
        ...s,
        center: {
          x: (s.center.x + (spacing * dx) / r) * scale + jitter * 1e-3 * (i % 2),
          z: (s.center.z + (spacing * dz) / r) * scale,
        },
        heading: s.heading * scale + jitter * (i - 2.5),
      };
    }),
  };
}

export interface LoadedWovenBomb extends BuiltWovenBomb {
  /** Sim time it armed at, s; infinite if it had not after {@link WOVEN_BOMB_MAX_ARM_TIME}. */
  readonly armedAfter: number;
}

/** Where a woven bomb is loaded: the app's defaults unless given. */
export interface WovenBombGround {
  /** cm from the centre to each edge. Default: the app's 10 m slab. */
  readonly groundHalfSize?: number;
  /** Default `'table'`. */
  readonly surface?: SurfaceId;
  /** m/s², down. Default 9.81. */
  readonly gravitySI?: number;
}

/** A woven bomb built by {@link buildWovenBomb}, loading but not yet stepped. */
export interface BuiltWovenBomb {
  readonly world: PhysicsWorld;
  readonly weave: Weave;
  readonly loader: WeaveLoader;
  /** The ground slab (its friction is solved against the sticks' μ for the surface). */
  readonly ground: SimBody;
}

/**
 * Builds `design` (its sticks are `design.definition`, default the standard stick) as
 * `DemoScene`'s `buildWovenBomb` does, on the table surface and the app's ground unless told
 * otherwise. The loader has started; nothing has stepped. The caller disposes `world`.
 */
export function buildWovenBomb(design: WeaveDesign, options: WovenBombGround = {}): BuiltWovenBomb {
  const definition = design.definition ?? DEFAULT_STICK;
  const world = new PhysicsWorld(
    options.gravitySI === undefined
      ? {}
      : { gravity: vec3(0, -accelerationToSim(options.gravitySI), 0) },
  );
  try {
    const ground = addGround(
      world,
      options.groundHalfSize === undefined ? {} : { halfSize: options.groundHalfSize },
    );
    ground.friction = groundFrictionFor(
      SURFACES[options.surface ?? 'table'].stickPairFriction,
      stickDefinitionToSI(definition).staticFriction,
    );
    const weave = buildWeave(world, design, {
      sim: {
        dampingRatio: STICK_SIM_TUNING.settlingDampingRatio,
        segmentCount: wovenBombSegmentCount(definition),
      },
    });
    const loader = new WeaveLoader(world, weave, { playDampingRatio: definition.dampingRatio });
    return { world, weave, loader, ground };
  } catch (error) {
    world.dispose();
    throw error;
  }
}

/**
 * {@link buildWovenBomb}, then steps until the loader arms or {@link WOVEN_BOMB_MAX_ARM_TIME} runs
 * out. The caller disposes `world`.
 */
export function loadWovenBomb(design: WeaveDesign, options: WovenBombGround = {}): LoadedWovenBomb {
  const bomb = buildWovenBomb(design, options);
  const { world, loader } = bomb;
  try {
    const maxFrames = Math.round(WOVEN_BOMB_MAX_ARM_TIME / world.frameDt);
    for (let i = 0; i < maxFrames && loader.phase === 'loading'; i++) world.step();
    const armedAfter = loader.armed ? world.time : Number.POSITIVE_INFINITY;
    return { ...bomb, armedAfter };
  } catch (error) {
    world.dispose();
    throw error;
  }
}

/** Robustness-test sets of {@link WEAVE_PERTURBATIONS}, one per test file so they run in parallel. */
export const WEAVE_PERTURBATION_GROUPS = {
  /** Armed and then held for 5 s (`woven-bomb-robustness.test.ts`, #14's requested set). */
  hold: [
    weavePerturbation(0, 0),
    weavePerturbation(0.01, 0),
    weavePerturbation(-0.01, 0),
    weavePerturbation(0, 1e-9),
    weavePerturbation(0, -1e-9),
  ],
  /** ±0.05 mm spacing × every jitter: where the pre-#84 failures were (`…-arming-spacing`). */
  halfSpacing: WEAVE_PERTURBATIONS.filter((p) => Math.abs(p.spacing) === 0.005),
} as const;

/** The rest of {@link WEAVE_PERTURBATIONS}: not in any other group (`…-arming-jitter`). */
export const OTHER_WEAVE_PERTURBATIONS: readonly WeavePerturbation[] = WEAVE_PERTURBATIONS.filter(
  (p) => !Object.values(WEAVE_PERTURBATION_GROUPS).some((g) => g.includes(p)),
);
