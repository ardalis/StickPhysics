/**
 * Woven stick bombs (#13, story #3): sticks crossing each other over and under, each held bent
 * by its neighbours and kept in place by friction alone.
 *
 * A design lists each stick's place in plan view (centre and heading on the ground plane) and,
 * for every pair of sticks that cross, which one goes over. {@link buildWeave} then:
 *
 * 1. finds the crossings (where the sticks' centrelines cross in plan view, within both sticks);
 * 2. plans each stick's centreline height as a polynomial along it, with the least total
 *    Σ ∫ h''² ds for which every crossing has a small clearance at its closest corner (see
 *    {@link planWeave});
 * 3. builds every stick straight with `createStick`, moves its segments onto that bent shape,
 *    lifts the weave clear of the ground, and makes the bent shape the sticks' **rest** shape,
 *    so the weave starts stress-free and touching nowhere; and
 * 4. on {@link Weave.tension}, ramps the rest shapes back to straight. The sticks press on each
 *    other as they try to straighten, which is how a woven bomb is loaded by hand, and the
 *    simulation finds the equilibrium. No kinematic bodies, pins or sleeping are involved.
 *
 * Sticks are built with twisting joints (`StickSimOptions.torsion`, ADR 004) unless the caller
 * says otherwise: with ADR 001's twist-locked hinges, sloped planks meet edge to face where they
 * cross and every weave we tried rolled apart (ADR 004 has the measurements). Hinges stay the
 * default for every other stick (ADR 005). A stick with fewer than `MIN_TWIST_SEGMENT_COUNT`
 * segments (a very short or stiff custom stick) gets hinges here too, since on twisting joints it
 * lost most of its stored energy when released (#86).
 *
 * A woven stick narrower than a segment of the sticks it crosses keeps its default segment
 * count; one that is not (a jumbo stick's 18 mm on another jumbo's 16.7 mm segments) gets fewer,
 * so each crossing fits on one segment (`wovenSegmentCount`, #99): a crossing over a joint
 * chattered at the friction limit and never came to rest.
 *
 * Headless; sim units (cm, kg, s). #14's presets build on {@link BASKET_WEAVE}.
 */
import { MAX_BEND_SLOPE } from './bend-profile';
import { withTemps } from './jolt-memory';
import {
  addVec3,
  multiplyQuat,
  quatFromAxisAngle,
  rotateVec3,
  toUnitQuat,
  vec3,
  type Quat,
} from './math';
import { crossesWithin, planCrossing, planOverlap } from './scene-crossings';
import type { SceneDescription } from './scene-description';
import { OVERLAP_TOLERANCE } from './scene-overlaps';
import {
  createStick,
  type CreateStickOptions,
  type SegmentPose,
  type SegmentedStick,
} from './stick-body';
import { fourStickDefinition } from './four-stick-friction';
import { DEFAULT_STICK, type StickDefinition } from './stick-definition';
import { mapStickToSim, wovenSegmentCount, type StickSimOptions } from './stick-mapping';
import type { PhysicsSettings, PhysicsWorld } from './world';

export { FOUR_STICK_FRICTION_FACTOR, fourStickDefinition } from './four-stick-friction';

/** One stick of a weave, in plan view (the ground is the x–z plane, y up). */
export interface WeaveStickSpec {
  readonly name: string;
  /** Centre of the stick on the ground plane, cm. */
  readonly center: { readonly x: number; readonly z: number };
  /** Heading, rad: rotation about +y from the +x axis (0 = along +x, π/2 = along −z). */
  readonly heading: number;
  /** Defaults to the design's definition. */
  readonly definition?: StickDefinition;
}

/** Which stick goes over where sticks `a` and `b` (indices into the design's sticks) cross. */
export interface WeaveCrossingSpec {
  readonly a: number;
  readonly b: number;
  /** Index of the upper stick: `a` or `b`. */
  readonly over: number;
}

export interface WeaveDesign {
  readonly name: string;
  readonly sticks: readonly WeaveStickSpec[];
  /** Every pair of sticks that crosses must be listed exactly once. */
  readonly crossings: readonly WeaveCrossingSpec[];
  /** Default stick for every entry in {@link sticks}. Default `DEFAULT_STICK`. */
  readonly definition?: StickDefinition;
}

/** A crossing found in plan view. */
export interface WeaveCrossing {
  readonly a: number;
  readonly b: number;
  readonly over: number;
  /** Position along each stick from its centre, cm. */
  readonly sA: number;
  readonly sB: number;
  /** Cosine of the angle between the two sticks' +x directions (signed). */
  readonly cos: number;
}

/**
 * A stick's planned centreline height, cm: h(s) = Σ cₖ·uᵏ with u = s / halfLength (s from the
 * stick's centre), a polynomial of degree {@link PROFILE_DEGREE}.
 */
export interface WeaveProfile {
  readonly coefficients: readonly number[];
  readonly halfLength: number;
}

export interface WeavePlan {
  readonly crossings: readonly WeaveCrossing[];
  readonly profiles: readonly WeaveProfile[];
}

/** The plan-view size of a stick, cm. */
export interface WeaveStickSize {
  readonly length: number;
  readonly thickness: number;
  readonly width: number;
}

export interface BuildWeaveOptions {
  /**
   * Passed to every stick's `mapStickToSim`. `torsion` defaults to true here (see the module
   * comment); pass `{ torsion: false }` for ADR 001's hinges. `segmentCount` defaults to each
   * stick's `wovenSegmentCount` for the widest stick it crosses (#99); a count given here applies
   * to every stick.
   */
  readonly sim?: StickSimOptions;
  /** Gap at every crossing's closest corner when built, cm. Default {@link DEFAULT_WEAVE_CLEARANCE}. */
  readonly clearance?: number;
  /** Gap between the lowest segment corner and the ground (y = 0) when built, cm. */
  readonly groundClearance?: number;
}

export interface Weave {
  readonly design: WeaveDesign;
  readonly plan: WeavePlan;
  /** In the design's order. */
  readonly sticks: readonly SegmentedStick[];
  /**
   * Starts loading the weave: every joint's rest angle (built as the planned bend, so the weave
   * starts stress-free) ramps to straight over `seconds` of sim time (smoothstep), set before
   * every substep. `elapsed` (s, default 0) starts the ramp part-way, e.g. to resume one after a
   * snapshot restore. Returns a function that stops the ramp early.
   */
  tension(seconds: number, elapsed?: number): () => void;
  /** How far the current or last {@link tension} ramp has got, s of sim time. */
  readonly tensionElapsed: number;
  /**
   * True once every rest angle is straight: a {@link tension} ramp finished, or
   * {@link setTension} was given 1.
   */
  readonly tensioned: boolean;
  /**
   * Sets how far the weave is loaded, at once: every joint's rest angle becomes its built bend
   * times 1 − smoothstep(`fraction`), so 0 is the built (stress-free) shape and 1 is straight
   * (fully tensioned). Stops a running {@link tension} ramp. For an owner that restores a
   * state outside a ramp (`SceneSettler`'s built and settled phases).
   */
  setTension(fraction: number): void;
  /** Sets every stick's damping ratio ζ (`SegmentedStick.setDampingRatio`). */
  setDampingRatio(dampingRatio: number): void;
  /** Total elastic energy stored in the sticks, sim energy units. */
  elasticEnergy(): number;
}

/** Degree of the planned centreline polynomials: enough for an S through four crossings. */
export const PROFILE_DEGREE = 5;

/**
 * How long loading a weave takes, s of sim time: `Weave.tension`'s ramp, as #15's woven bomb
 * (`WeaveLoader`) and the builder's woven Settle (`SceneSettler`) run it.
 */
export const WEAVE_TENSION_SECONDS = 0.5;

/**
 * The Jolt settings a world with a weave runs with, over ADR 001's (#84): {@link buildWeave} sets
 * them on its world, for loading and for play.
 *
 * `mBaumgarte` 0.05 instead of Jolt's 0.2. At 0.2 a basket weave could rock on its middle row's
 * two ground contacts for good (about 10 Hz, the column tips striking the ground at 5–8 cm/s),
 * depending on the last bits of its layout. That happened under ±0.05–0.1 mm or 1e-9 changes, or a
 * different ground slab size. Lowering it stops that without moving the equilibrium. Suspected
 * mechanism: the position correction at the heavily loaded crossings does net work while the
 * weave rocks. Switching back to 0.2 once the weave is at rest starts the rocking again, so it
 * stays for play. Other scenes keep 0.2: a frictionless stick held by a press guide (#55)
 * drifted sideways at 0.05. ADR 001's amendment has the measurements.
 */
export const WEAVE_PHYSICS_SETTINGS: Readonly<Partial<PhysicsSettings>> = Object.freeze({
  baumgarte: 0.05,
});

/** Default crossing and ground clearance when a weave is built, cm (0.1 mm). */
export const DEFAULT_WEAVE_CLEARANCE = 0.01;

/** Heading → rotation about +y. */
export const headingRotation = (heading: number): Quat => quatFromAxisAngle(vec3(0, 1, 0), heading);

/**
 * A plain (basket) weave: `count` sticks along x (rows) and `count` along z (columns), `spacing`
 * cm apart and centred on the origin, crossing over and under in a checkerboard. Every stick
 * goes over-under-over (or the reverse) across the sticks it crosses.
 *
 * Why this pattern: no straight placement of the sticks satisfies a checkerboard of three or
 * more crossings per stick, and with only two directions neither tilting a stick along its length
 * nor rolling it about its axis moves one of its crossings relative to the others. So the sticks
 * must bend, and stay bent.
 */
export function basketWeave(name: string, count: number, spacing: number): WeaveDesign {
  if (!Number.isInteger(count) || count < 2) {
    throw new RangeError(`basketWeave: count must be an integer ≥ 2, got ${count}`);
  }
  const offset = (i: number) => (i - (count - 1) / 2) * spacing;
  const sticks: WeaveStickSpec[] = [];
  for (let i = 0; i < count; i++) {
    sticks.push({ name: `row-${i + 1}`, center: { x: 0, z: offset(i) }, heading: 0 });
  }
  for (let j = 0; j < count; j++) {
    sticks.push({ name: `column-${j + 1}`, center: { x: offset(j), z: 0 }, heading: Math.PI / 2 });
  }
  const crossings: WeaveCrossingSpec[] = [];
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < count; j++) {
      crossings.push({ a: i, b: count + j, over: (i + j) % 2 === 0 ? i : count + j });
    }
  }
  return { name, sticks, crossings };
}

/**
 * Each stick's segment count where it differs from its default: {@link wovenSegmentCount} for the
 * widest stick it crosses in `design` (#99). Undefined where the default stands.
 */
function wovenSegmentCounts(
  design: WeaveDesign,
  definitions: readonly StickDefinition[],
): (number | undefined)[] {
  const widths = definitions.map((d) => mapStickToSim(d).segmentHalfExtents.z * 2);
  const widest = definitions.map(() => 0);
  for (const { a, b } of design.crossings) {
    if (widths[a] === undefined || widths[b] === undefined) continue; // planWeave reports it
    widest[a] = Math.max(widest[a]!, widths[b]);
    widest[b] = Math.max(widest[b]!, widths[a]);
  }
  return definitions.map((d, i) => {
    const n = wovenSegmentCount(d, widest[i]!);
    return n === mapStickToSim(d).segmentCount ? undefined : n;
  });
}

/** The woven bomb's crossing spacing, in segment lengths of its sticks as woven (#13, #99). */
export const WOVEN_BOMB_CROSSING_SEGMENTS = 3;

/**
 * The segment count of the woven bomb's `definition` sticks (#99): {@link wovenSegmentCount}'s,
 * as {@link buildWeave} would pick it, if that leaves room for the outer crossings
 * {@link WOVEN_BOMB_CROSSING_SEGMENTS} segments out (at least 7 segments), otherwise the stick's
 * default. At 5 segments, 3 segment lengths out is past the end of the crossing sticks, so the
 * bomb could not be built. Standard 9, mini 7, jumbo 7 (its default is 9). The bomb's builders
 * pass it to {@link buildWeave} as `sim.segmentCount`.
 */
export function wovenBombSegmentCount(definition: StickDefinition): number {
  const params = mapStickToSim(definition);
  const woven = wovenSegmentCount(definition, params.segmentHalfExtents.z * 2);
  return woven >= 2 * WOVEN_BOMB_CROSSING_SEGMENTS + 1 ? woven : params.segmentCount;
}

/**
 * The woven bomb's crossing spacing for `definition` sticks, cm (#15, #99):
 * {@link WOVEN_BOMB_CROSSING_SEGMENTS} segment lengths at {@link wovenBombSegmentCount}, so each
 * crossing lands on the middle of a segment of both sticks: 38.0 mm for the standard stick (9
 * segments), 27.9 mm for mini (7), and 64.3 mm for jumbo, which is woven on 7 segments instead of
 * 9.
 */
export function wovenBombSpacing(definition: StickDefinition): number {
  const { length } = mapStickToSim(definition);
  return (WOVEN_BOMB_CROSSING_SEGMENTS * length) / wovenBombSegmentCount(definition);
}

/**
 * #15's woven bomb for `definition` sticks: a 3 × 3 {@link basketWeave} at
 * {@link wovenBombSpacing}. For the standard stick it is {@link BASKET_WEAVE}. Build it with
 * {@link wovenBombSegmentCount} segments per stick.
 */
export function wovenBombDesign(definition: StickDefinition): WeaveDesign {
  return { ...basketWeave('basket-3x3', 3, wovenBombSpacing(definition)), definition };
}

/**
 * The smallest stick bomb that holds in the simulation (#13): a 3 × 3 basket weave of six
 * standard sticks. Tensioned, it stores about 118 mJ (≈ 20 mJ per stick) at a peak bending stress
 * of about 62% of birch's modulus of rupture. `weave.test.ts` proves it holds by friction for 5 s.
 *
 * The crossings are 3 segment lengths apart (38 mm for the standard stick's 12.7 mm segments), so
 * each one lands on the middle of a segment of both sticks. Where a crossing straddles the joint
 * between two segments, it splits into a loaded contact and a lightly loaded sliver at the
 * friction limit, and the sticks' free tips chattered (≈ 4 cm/s) instead of coming to rest.
 *
 * Smaller and diagonal weaves do not hold: a four-stick weave in which every stick crosses the
 * other three, a five-stick pentagram and a six-stick hexagram all relax to straight sticks
 * stacked at a tilt, because with three or more directions tilted straight sticks can satisfy
 * the crossings (ADR 004). No four-stick layout holds (#120). A diagonal bomb can hold if its bars
 * each cross three sticks: {@link arrowheadDesign} (#121, ADR 004's amendment).
 */
export const BASKET_WEAVE: WeaveDesign = Object.freeze(
  basketWeave('basket-3x3', 3, 3 * mapStickToSim(DEFAULT_STICK).segmentLength),
);

/**
 * The Arrowhead's layout (#121), as fractions of the stick length L. Measured on the standard
 * stick (L = 11.4 cm), where they are 4.1 cm and 3.2 cm; see `arrowheadDesign`.
 */
export const ARROWHEAD_LAYOUT = Object.freeze({
  /** How far the apex (where the three fan sticks cross) is from each fan stick's centre. */
  apex: 4.1 / 11.4,
  /** How far the bottom bar is below the fan sticks' centres, measured along a fan stick. */
  bottomBar: 3.2 / 11.4,
});

/**
 * The Arrowhead bomb (#121) for `definition` sticks: three sticks fanned out from one apex, with
 * the left-most and right-most bottom ends one stick length apart. The centre stick lies on top of
 * the other two at the apex, and the left one over the right. Two bars are woven across the fan:
 * one through the centre stick's midpoint (the `middle-bar`) and one near the fan's bottom
 * (`bottom-bar`). The apex is at the origin and the fan points along +z, so the apex is at the top
 * of the default view. Build it with `wovenBombSegmentCount` segments per stick.
 *
 * Every stick goes over-under-over (or the reverse) across its three crossings. The middle bar
 * goes under the outer sticks and over the centre stick, and the bottom bar does the reverse.
 * With straight sticks that order would put the centre stick at least one and a half thicknesses
 * above the outer sticks' average height (from the apex and bottom bar) and two below it (at the
 * middle bar) at once. Each bar crosses three sticks, so no small slide resolves that, which is
 * why this bomb holds where four-stick layouts relax (#120, ADR 004). The other bar order
 * relaxes to straight sticks.
 *
 * Measured with standard sticks (`arrowhead-bomb.test.ts` and the plan,
 * `docs/plans/2026-11-30-issue-121-arrowhead-bomb.md`): it arms in about 3 s with about 222 mJ
 * stored, at a peak stress of 0.88 of birch's modulus of rupture. Some load-bearing contact
 * usually sits near its friction limit (0.74–1.0), most often at the apex, where the three sticks
 * cross at 36°. The bar crossings cannot all land on segment centres at the fan's angles. It holds
 * down to a gravity of 7 m/s² and comes apart at 5 m/s². Jumbo and mini sticks do not make a
 * working Arrowhead.
 */
export function arrowheadDesign(definition: StickDefinition = DEFAULT_STICK): WeaveDesign {
  const { length } = mapStickToSim(definition);
  const half = length / 2;
  const apex = ARROWHEAD_LAYOUT.apex * length;
  const phi = Math.asin(half / (apex + half)); // the outer bottom ends one length apart
  const cos = Math.cos(phi);
  // A fan stick's +x end points at the apex; its centre is `apex` back down the fan.
  const fan = (name: string, heading: number): WeaveStickSpec => ({
    name,
    center: { x: -apex * Math.cos(heading), z: apex * Math.sin(heading) },
    heading,
  });
  const sticks: WeaveStickSpec[] = [
    fan('left', Math.PI / 2 - phi),
    fan('centre', Math.PI / 2),
    fan('right', Math.PI / 2 + phi),
    { name: 'middle-bar', center: { x: 0, z: apex }, heading: 0 },
    {
      name: 'bottom-bar',
      center: { x: 0, z: (apex + ARROWHEAD_LAYOUT.bottomBar * length) * cos },
      heading: 0,
    },
  ];
  const [left, centre, right, middle, bottom] = [0, 1, 2, 3, 4];
  const crossings: WeaveCrossingSpec[] = [
    { a: left, b: centre, over: centre },
    { a: centre, b: right, over: centre },
    { a: left, b: right, over: left },
    { a: left, b: middle, over: left },
    { a: centre, b: middle, over: middle },
    { a: right, b: middle, over: right },
    { a: left, b: bottom, over: bottom },
    { a: centre, b: bottom, over: centre },
    { a: right, b: bottom, over: bottom },
  ];
  return { name: 'arrowhead', sticks, crossings, definition };
}

/**
 * The X-Wing's layout (#122). Measured on the standard stick (L = 11.4 cm); see `xWingDesign`.
 */
export const X_WING_LAYOUT = Object.freeze({
  /** Each X stick's angle from the vertical centre stick, rad (36°: a 72° X, taller than wide). */
  halfAngle: (36 * Math.PI) / 180,
  /** How far each bar is from the centre, measured along the centre stick, as a share of L. */
  bars: 4.4 / 11.4,
});

/**
 * The X-Wing bomb (#122) for `definition` sticks: three sticks stacked so they cross at their
 * midpoints, two at ±36° to the vertical (`x-left`, whose top end leans left, and `x-right` over
 * it), forming a tall X, and the `centre` stick vertical, on top of both. A bar is woven across
 * the three sticks' tops (`top-bar`) and another across their bottoms (`bottom-bar`), each 4.4 cm
 * from the centre along the centre stick on the standard stick, where they cross the X sticks
 * 2.6 mm from their ends. The centre is at the origin, the top along −z. Build it with
 * `wovenBombSegmentCount` segments per stick.
 *
 * Each bar goes under the X sticks and over the centre stick, so every stick weaves over and under
 * in turn. With straight sticks the centre stick would have to be above both X sticks at the
 * middle and, at both bars, at least two thicknesses below their average, which no small slide
 * resolves (as for {@link arrowheadDesign}). With the bars over the X sticks instead, it relaxes to
 * straight sticks.
 *
 * Measured with standard sticks (`x-wing-bomb.test.ts` and the plan,
 * `docs/plans/2026-11-30-issue-122-x-wing-bomb.md`): it arms in about 3 s with about 117 mJ stored
 * at a peak stress of 0.62 of birch's modulus of rupture, every load-bearing contact at ≤ 0.77 of
 * its friction limit. Lowering the friction to 0.3× the predicted threshold can leave it caught in
 * a second held state (about 72 mJ); at 0.05× it goes off completely. It holds at 7 m/s² gravity;
 * at 3.71 and 1.62 m/s² it does not come to rest within the woven bomb's arming bound.
 */
export function xWingDesign(definition: StickDefinition = DEFAULT_STICK): WeaveDesign {
  const { length } = mapStickToSim(definition);
  const alpha = X_WING_LAYOUT.halfAngle;
  const bar = X_WING_LAYOUT.bars * length;
  const up = Math.PI / 2; // a heading along −z: each stick's +x end is its top
  const sticks: WeaveStickSpec[] = [
    { name: 'x-left', center: { x: 0, z: 0 }, heading: up + alpha },
    { name: 'x-right', center: { x: 0, z: 0 }, heading: up - alpha },
    { name: 'centre', center: { x: 0, z: 0 }, heading: up },
    { name: 'top-bar', center: { x: 0, z: -bar }, heading: 0 },
    { name: 'bottom-bar', center: { x: 0, z: bar }, heading: 0 },
  ];
  const [left, right, centre, top, bottom] = [0, 1, 2, 3, 4];
  const crossings: WeaveCrossingSpec[] = [
    { a: left, b: right, over: right },
    { a: left, b: centre, over: centre },
    { a: right, b: centre, over: centre },
    { a: left, b: top, over: left },
    { a: right, b: top, over: right },
    { a: centre, b: top, over: top },
    { a: left, b: bottom, over: left },
    { a: right, b: bottom, over: right },
    { a: centre, b: bottom, over: bottom },
  ];
  return { name: 'x-wing', sticks, crossings, definition };
}

/**
 * The 4-stick bomb's layout (#120): the owner's photo of a real one, with each stick moved up to
 * 1 cm and turned up to 9° so every crossing lies inside both sticks (see `fourStickDesign`).
 * Picked from 80 such layouts as the one that arms fastest and most consistently. Each stick's
 * centre is a share of the stick length L from about the four centres' mean, and its heading is in
 * rad (`WeaveStickSpec`); the photo's top is −z. The plan has the measurements:
 * `docs/plans/2026-12-03-issue-120-four-stick-bomb.md`.
 */
export const FOUR_STICK_LAYOUT = Object.freeze({
  /** Top left to the middle of the bottom bar, lying over the top bar's left end. */
  falling: Object.freeze({ x: -0.0003, z: -0.0635, heading: -1.1824 }),
  /** Across the top: its left end under `falling`'s, its right end under `bottom-bar`'s. */
  topBar: Object.freeze({ x: 0.1386, z: -0.2221, heading: -0.6655 }),
  /** Bottom left to just past the top bar's middle, crossing over `falling`. */
  rising: Object.freeze({ x: -0.0517, z: 0.0897, heading: -2.1563 }),
  /** Across the bottom: its ends over `rising`'s bottom end and the top bar's right end. */
  bottomBar: Object.freeze({ x: 0.1091, z: 0.1956, heading: -2.7342 }),
});

/**
 * The 4-stick bomb (#120) for `definition` sticks, as in the owner's photo: two sticks forming an
 * X (`falling`, top left to bottom right, and `rising`, bottom left to top right, over it), a
 * `top-bar` from the X's top-left end to the right, and a `bottom-bar` from there back to the X's
 * bottom-left end. Every pair crosses, three of them near both sticks' ends:
 *
 * - `falling` over `top-bar` at their left ends, and over `bottom-bar`'s middle;
 * - `top-bar` over `rising`'s top end, and under `bottom-bar`'s right end;
 * - `rising` over `falling`, and under `bottom-bar`'s left end.
 *
 * So each stick is held in a three-point bend: pressed one way near its two tips and the other way
 * near its middle. In the photo, the bars' right ends and the bottom bar's and `rising`'s left
 * ends rest tip on tip, their centrelines crossing past the ends. Here its near-tip crossings lie
 * 0.8–2.4 cm inside the sticks' ends on the standard stick, because `planWeave` plans crossings only
 * (#163 would plan tips resting on each other).
 *
 * Its sticks are `fourStickDefinition`'s: they grip `FOUR_STICK_FRICTION_FACTOR`×
 * harder than `definition`. The layout scales with the stick length.
 *
 * Measured with standard sticks (`four-stick-bomb.test.ts` and the plan): it arms in about 2.7 s
 * with about 149 mJ stored. At the stick's own μ 0.4 it relaxes to straight; it still arms at
 * μ 0.5. Over #84's 20 layout perturbations at μ 0.8, 19 arm in 2.3–2.9 s (146–157 mJ) and one is
 * still settling at the 8 s bound.
 */
export function fourStickDesign(definition: StickDefinition = DEFAULT_STICK): WeaveDesign {
  const { length } = mapStickToSim(definition);
  const stick = (name: string, at: { x: number; z: number; heading: number }): WeaveStickSpec => ({
    name,
    center: { x: at.x * length, z: at.z * length },
    heading: at.heading,
  });
  const L = FOUR_STICK_LAYOUT;
  const sticks: WeaveStickSpec[] = [
    stick('falling', L.falling),
    stick('top-bar', L.topBar),
    stick('rising', L.rising),
    stick('bottom-bar', L.bottomBar),
  ];
  const [falling, top, rising, bottom] = [0, 1, 2, 3];
  const crossings: WeaveCrossingSpec[] = [
    { a: falling, b: top, over: falling },
    { a: top, b: rising, over: top },
    { a: falling, b: rising, over: rising },
    { a: falling, b: bottom, over: falling },
    { a: top, b: bottom, over: bottom },
    { a: rising, b: bottom, over: bottom },
  ];
  return { name: 'four-stick', sticks, crossings, definition: fourStickDefinition(definition) };
}

/**
 * Finds the crossings of `design` (sticks of `sizes`, in design order) and plans the bent
 * heights:
 *
 * - each stick's centreline is a polynomial h(s) of degree {@link PROFILE_DEGREE};
 * - the total Σ ∫ h''² ds is minimised (a bending energy, up to the constant EI/2);
 * - at every crossing, the gap between the upper stick's underside and the lower stick's top is
 *   `clearance` at the **closest corner** of the plan-view overlap. Sloping planks crossing each
 *   other are closest at a corner, not at the centre, so the solve is repeated with each
 *   crossing's centre gap raised by its corner shortfall until that converges.
 *
 * Throws a `RangeError` if a listed pair does not cross within both sticks, or a pair that
 * crosses is not listed, or two sticks that do not cross overlap in plan view (see below), or if
 * no gentle bend weaves the sticks (see {@link steepestStick}). Needs no Jolt.
 *
 * Only crossings are planned. Two sticks lying along each other (a lengthwise lap, as the Spear's
 * two centre sticks either side of a shared bar, #149), or one whose end reaches into another's
 * side short of its centreline, overlap in plan view without crossing: nothing keeps them apart,
 * and under tension they can press face to face in a contact the plan knows nothing about. Spear
 * layouts with such a lap released up to 1.16× the energy they stored; the planned sticks did not
 * start inside each other, and why the energy grew is not known. So a pair that does not cross must not
 * overlap by more than `OVERLAP_TOLERANCE`, the builder's overlap warning's (#49), which side by
 * side sticks just touching stay within.
 */
export function planWeave(
  design: WeaveDesign,
  sizes: readonly WeaveStickSize[],
  clearance = DEFAULT_WEAVE_CLEARANCE,
): WeavePlan {
  const n = design.sticks.length;
  if (sizes.length !== n) throw new RangeError('planWeave: one size per stick');
  const listed = new Map<string, WeaveCrossingSpec>();
  for (const c of design.crossings) {
    if (c.a === c.b || !(c.a >= 0 && c.a < n) || !(c.b >= 0 && c.b < n)) {
      throw new RangeError(`weave ${design.name}: bad crossing ${c.a}–${c.b}`);
    }
    if (c.over !== c.a && c.over !== c.b) {
      throw new RangeError(`weave ${design.name}: crossing ${c.a}–${c.b} must name a or b as over`);
    }
    const key = pairKey(c.a, c.b);
    if (listed.has(key)) throw new RangeError(`weave ${design.name}: crossing ${key} listed twice`);
    listed.set(key, c);
  }

  const name = (i: number) => design.sticks[i]!.name;
  const crossings: WeaveCrossing[] = [];
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      const hit = planCrossing(design.sticks[a]!, design.sticks[b]!);
      const within = crossesWithin(hit, sizes[a]!.length, sizes[b]!.length);
      const spec = listed.get(pairKey(a, b));
      if (within && !spec) {
        throw new RangeError(
          `${name(a)} and ${name(b)} cross, but the weave does not say which is over`,
        );
      }
      if (!within && spec) {
        throw new RangeError(
          `${name(a)} and ${name(b)} are listed as crossing, but they do not cross`,
        );
      }
      if (!within) {
        const footprint = (i: number) => ({ ...design.sticks[i]!, ...sizes[i]! });
        if (planOverlap(footprint(a), footprint(b)) > OVERLAP_TOLERANCE) {
          throw new RangeError(
            `${name(a)} and ${name(b)} lie on each other without crossing, which a weave cannot ` +
              'plan: move them apart, or turn one so they cross.',
          );
        }
      }
      if (within && spec) {
        crossings.push({ a, b, over: spec.over, sA: hit.s, sB: hit.u, cos: hit.cos });
      }
    }
  }

  const offsets = new Array<number>(crossings.length).fill(0);
  let profiles = solveProfiles(crossings, sizes, clearance, offsets);
  for (let round = 0; round < CORNER_ROUNDS; round++) {
    let change = 0;
    crossings.forEach((c, i) => {
      const shortfall = -cornerDeviation(c, profiles, sizes);
      change = Math.max(change, Math.abs(shortfall - offsets[i]!));
      offsets[i] = shortfall;
    });
    profiles = solveProfiles(crossings, sizes, clearance, offsets);
    if (change < CORNER_TOLERANCE) break;
  }
  const steepest = steepestStick(profiles);
  if (steepest !== undefined) {
    throw new RangeError(
      `${name(steepest)} would have to bend too steeply (over ${Math.round((MAX_BEND_SLOPE * 180) / Math.PI)}° ` +
        'from straight) to weave over and under the sticks it crosses: move the sticks so they ' +
        'cross further apart, or at a wider angle.',
    );
  }
  return { crossings, profiles };
}

/** Samples along a stick when checking a planned profile's slope. */
const SLOPE_SAMPLES = 64;

/**
 * The index of the stick whose planned profile is steepest, if any is not finite or slopes more
 * than `MAX_BEND_SLOPE` anywhere (#119); undefined when every profile is fine.
 *
 * Some layouts cannot be woven by any gentle bend: sticks crossing at a shallow angle, close
 * to where each crosses a third, in a cycle (a over b, b over c, c over a). For those the corner
 * correction in {@link planWeave} grows tenfold a round instead of settling, and the plan comes
 * back with heights around 1e30 cm or more (built, that was an infinite height and a dead
 * simulation). Valid weaves need not converge to `CORNER_TOLERANCE` either, but they stay gentle:
 * every weave in the test suite plans under 17°. The limit is the builder's for a stick's own
 * bend (`bendErrors`), for the same reason: a planned shape is a height over the straight stick,
 * a fair picture of a bent beam only while it stays fairly flat. The rupture-stress limit is not
 * applied: working woven bombs plan up to about 1.1× the rupture strain in their built shape.
 *
 * This bounds the planned shape, not how well it fits: a plan that passes may still miss a
 * crossing's corner clearance by a fraction of a thickness when the corner correction has not
 * converged, as valid weaves sometimes do (the sticks then start slightly inside each other).
 * The stick named is the steepest one, which need not be the one just moved.
 */
function steepestStick(profiles: readonly WeaveProfile[]): number | undefined {
  const limit = Math.tan(MAX_BEND_SLOPE);
  let worst: number | undefined;
  let worstSlope = limit;
  profiles.forEach((p, i) => {
    for (let k = 0; k <= SLOPE_SAMPLES; k++) {
      const s = -p.halfLength + (2 * p.halfLength * k) / SLOPE_SAMPLES;
      const slope = Math.abs(slopeAt(p, s));
      const height = heightAt(p, s);
      if (!Number.isFinite(slope) || !Number.isFinite(height)) {
        worst = i;
        worstSlope = Infinity;
        return;
      }
      if (slope > worstSlope) {
        worst = i;
        worstSlope = slope;
      }
    }
  });
  return worst;
}

const CORNER_ROUNDS = 50;
/** Corner iteration stops when no crossing's correction changes by more than this, cm (0.1 µm). */
const CORNER_TOLERANCE = 1e-5;

/** Planned centreline height at `s` (cm from the stick's centre), cm. */
export function heightAt(p: WeaveProfile, s: number): number {
  const u = s / p.halfLength;
  let sum = 0;
  for (let k = p.coefficients.length - 1; k >= 0; k--) sum = sum * u + p.coefficients[k]!;
  return sum;
}

/** Planned centreline slope dh/ds at `s`. */
export function slopeAt(p: WeaveProfile, s: number): number {
  const u = s / p.halfLength;
  let sum = 0;
  for (let k = p.coefficients.length - 1; k >= 1; k--) sum = sum * u + k * p.coefficients[k]!;
  return sum / p.halfLength;
}

/**
 * Builds `design` in `world`, bent and stress-free (see the module comment), and switches the
 * world to {@link WEAVE_PHYSICS_SETTINGS}, over whatever the world was created with (call
 * `PhysicsWorld.setPhysicsSettings` afterwards to try others).
 */
export function buildWeave(
  world: PhysicsWorld,
  design: WeaveDesign,
  options: BuildWeaveOptions = {},
): Weave {
  const sim: StickSimOptions = { ...options.sim, torsion: options.sim?.torsion ?? true };
  const definitions = design.sticks.map((s) => s.definition ?? design.definition ?? DEFAULT_STICK);
  const segmentCounts = wovenSegmentCounts(design, definitions);
  const sticks: SegmentedStick[] = [];
  try {
    design.sticks.forEach((spec, i) => {
      const segmentCount = sim.segmentCount ?? segmentCounts[i];
      sticks.push(
        createStick(world, definitions[i]!, {
          position: vec3(spec.center.x, 0, spec.center.z),
          rotation: headingRotation(spec.heading),
          sim: segmentCount === undefined ? sim : { ...sim, segmentCount },
        }),
      );
    });
    const plan = planWeave(
      design,
      sticks.map((s) => ({
        length: s.params.length,
        thickness: 2 * s.params.segmentHalfExtents.y,
        width: 2 * s.params.segmentHalfExtents.z,
      })),
      options.clearance,
    );
    const poses = sticks.map((stick, i) =>
      posesOnProfile(stick, design.sticks[i]!, plan.profiles[i]!),
    );
    const lift = (options.groundClearance ?? DEFAULT_WEAVE_CLEARANCE) - lowestCorner(sticks, poses);
    sticks.forEach((stick, i) => placeSegments(world, stick, poses[i]!, lift));
    const builtAngles = sticks.map((stick) => stick.jointAngles());
    sticks.forEach((stick, i) => stick.setRestAngles(builtAngles[i]!));
    const weave = createWeave(world, design, plan, sticks, builtAngles);
    world.setPhysicsSettings(WEAVE_PHYSICS_SETTINGS); // last: a failed build leaves them alone
    return weave;
  } catch (error) {
    for (const stick of sticks) stick.remove();
    throw error;
  }
}

function createWeave(
  world: PhysicsWorld,
  design: WeaveDesign,
  plan: WeavePlan,
  sticks: readonly SegmentedStick[],
  builtAngles: readonly (readonly number[])[],
): Weave {
  let tensioned = false;
  let stopRamp: (() => void) | undefined;
  let elapsed = 0;
  /** Rest angles for loading fraction `f` (0–1, eased by smoothstep). */
  const applyTension = (f: number) => {
    const keep = 1 - f * f * (3 - 2 * f);
    sticks.forEach((stick, i) => stick.setRestAngles(builtAngles[i]!.map((a) => a * keep)));
    tensioned = f >= 1;
  };
  return {
    design,
    plan,
    sticks,
    get tensioned() {
      return tensioned;
    },
    get tensionElapsed() {
      return elapsed;
    },
    tension(seconds: number, from = 0) {
      if (!(seconds >= 0) || !Number.isFinite(seconds)) {
        throw new RangeError(`tension: seconds must be a finite number ≥ 0, got ${seconds}`);
      }
      if (!(from >= 0) || !Number.isFinite(from)) {
        throw new RangeError(`tension: elapsed must be a finite number ≥ 0, got ${from}`);
      }
      stopRamp?.(); // one ramp at a time: a new one restarts from the built shape
      tensioned = false;
      elapsed = from;
      const stop = world.onBeforeSubstep((h) => {
        if (sticks.some((s) => s.isRemoved)) {
          stop();
          return;
        }
        elapsed += h;
        const f = seconds > 0 ? Math.min(1, elapsed / seconds) : 1;
        applyTension(f);
        if (f >= 1) stop();
      });
      stopRamp = () => {
        stop();
        stopRamp = undefined;
      };
      return stopRamp;
    },
    setTension(fraction: number) {
      if (!Number.isFinite(fraction)) {
        throw new RangeError(`setTension: fraction must be finite, got ${fraction}`);
      }
      stopRamp?.();
      applyTension(Math.min(1, Math.max(0, fraction)));
    },
    setDampingRatio(dampingRatio: number) {
      for (const stick of sticks) stick.setDampingRatio(dampingRatio);
    },
    elasticEnergy: () => sticks.reduce((sum, s) => sum + s.elasticEnergy(), 0),
  };
}

/**
 * Smallest change in gap from a crossing's centre to a corner of the plan-view overlap of the two
 * sticks (a parallelogram), cm; ≤ 0 when a corner is closer than the centre.
 */
function cornerDeviation(
  c: WeaveCrossing,
  profiles: readonly WeaveProfile[],
  sizes: readonly WeaveStickSize[],
): number {
  const under = c.over === c.a ? c.b : c.a;
  const sOver = c.over === c.a ? c.sA : c.sB;
  const sUnder = c.over === c.a ? c.sB : c.sA;
  const sin = Math.sqrt(Math.max(1e-12, 1 - c.cos * c.cos));
  const pOver = profiles[c.over]!;
  const pUnder = profiles[under]!;
  const centre = heightAt(pOver, sOver) - heightAt(pUnder, sUnder);
  let min = 0;
  for (const ia of [-1, 1]) {
    for (const ib of [-1, 1]) {
      // Corner = A·d_over + B·d_under from the crossing point, on both sticks' edges.
      const a = (ia * sizes[under]!.width) / (2 * sin);
      const b = (ib * sizes[c.over]!.width) / (2 * sin);
      const gap = heightAt(pOver, sOver + a + b * c.cos) - heightAt(pUnder, sUnder + a * c.cos + b);
      min = Math.min(min, gap - centre);
    }
  }
  return min;
}

/**
 * Minimises Σ ∫ h''² ds with every crossing's centre gap held at (t_over + t_under)/2 +
 * clearance + offset by a stiff quadratic penalty (so dependent or slightly inconsistent crossings
 * still solve, in the least-squares sense). A small ridge pins each stick's free height and tilt.
 */
function solveProfiles(
  crossings: readonly WeaveCrossing[],
  sizes: readonly WeaveStickSize[],
  clearance: number,
  offsets: readonly number[],
): WeaveProfile[] {
  const n = sizes.length;
  const terms = PROFILE_DEGREE + 1;
  const size = n * terms;
  const half = sizes.map((s) => s.length / 2);
  const q = Array.from({ length: size }, () => new Array<number>(size).fill(0));
  const rhs = new Array<number>(size).fill(0);
  for (let i = 0; i < n; i++) {
    const h = half[i]!;
    // h'' = Σ k(k−1)·cₖ·u^(k−2) / h², and ∫ u^p ds = h·∫ u^p du = 2h/(p + 1) for even p.
    for (let k = 2; k < terms; k++) {
      for (let l = 2; l < terms; l++) {
        const p = k + l - 4;
        if (p % 2 !== 0) continue;
        q[i * terms + k]![i * terms + l]! += (k * (k - 1) * l * (l - 1) * 2 * h) / (p + 1) / h ** 4;
      }
    }
    for (let k = 0; k < terms; k++) q[i * terms + k]![i * terms + k]! += PROFILE_RIDGE;
  }
  crossings.forEach((c, row) => {
    const under = c.over === c.a ? c.b : c.a;
    const uOver = (c.over === c.a ? c.sA : c.sB) / half[c.over]!;
    const uUnder = (c.over === c.a ? c.sB : c.sA) / half[under]!;
    const coeff: [number, number][] = [];
    for (let k = 0; k < terms; k++) {
      coeff.push([c.over * terms + k, uOver ** k], [under * terms + k, -(uUnder ** k)]);
    }
    const target =
      (sizes[c.over]!.thickness + sizes[under]!.thickness) / 2 + clearance + offsets[row]!;
    for (const [i, vi] of coeff) {
      rhs[i]! += CROSSING_PENALTY * vi * target;
      for (const [j, vj] of coeff) q[i]![j]! += CROSSING_PENALTY * vi * vj;
    }
  });
  const x = solveDense(q, rhs);
  return half.map((h, i) => ({ coefficients: x.slice(i * terms, (i + 1) * terms), halfLength: h }));
}

/** Weight of a crossing's gap error against the bending measure. */
const CROSSING_PENALTY = 1e6;
/** Ridge on every coefficient: keeps the system positive definite. */
const PROFILE_RIDGE = 1e-9;

/**
 * Segment poses that lay a stick along `profile`, chained end to end outwards from the middle
 * segment so the joints stay assembled; each segment is pitched to the curve's slope near its
 * centre.
 */
export function posesOnProfile(
  stick: SegmentedStick,
  spec: WeaveStickSpec,
  profile: WeaveProfile,
): SegmentPose[] {
  const n = stick.segments.length;
  const l = stick.params.segmentLength;
  const yaw = headingRotation(spec.heading);
  const origin = vec3(spec.center.x, 0, spec.center.z);
  // Stick frame: s along the stick, y up.
  const placed: { s: number; y: number; pitch: number }[] = new Array(n);
  const pitchAt = (s: number) => Math.atan(slopeAt(profile, s));
  const first = Math.floor(n / 2);
  const s0 = l * (first + 0.5) - stick.params.length / 2;
  placed[first] = { s: s0, y: heightAt(profile, s0), pitch: pitchAt(s0) };
  for (const dir of [1, -1]) {
    for (let i = first + dir; i >= 0 && i < n; i += dir) {
      const prev = placed[i - dir]!;
      const endS = prev.s + dir * (l / 2) * Math.cos(prev.pitch);
      const endY = prev.y + dir * (l / 2) * Math.sin(prev.pitch);
      const pitch = pitchAt(endS + dir * (l / 2));
      placed[i] = {
        s: endS + dir * (l / 2) * Math.cos(pitch),
        y: endY + dir * (l / 2) * Math.sin(pitch),
        pitch,
      };
    }
  }
  return placed.map((c) => ({
    position: addVec3(origin, rotateVec3(yaw, vec3(c.s, c.y, 0))),
    rotation: multiplyQuat(yaw, quatFromAxisAngle(vec3(0, 0, 1), c.pitch)),
  }));
}

/** Lowest y of any segment box corner, cm. */
function lowestCorner(
  sticks: readonly SegmentedStick[],
  poses: readonly (readonly SegmentPose[])[],
): number {
  let lowest = Number.POSITIVE_INFINITY;
  poses.forEach((list, i) => {
    const h = sticks[i]!.params.segmentHalfExtents;
    for (const pose of list) {
      for (const sx of [-1, 1]) {
        for (const sy of [-1, 1]) {
          for (const sz of [-1, 1]) {
            const corner = rotateVec3(pose.rotation, vec3(sx * h.x, sy * h.y, sz * h.z));
            lowest = Math.min(lowest, pose.position.y + corner.y);
          }
        }
      }
    }
  });
  return lowest;
}

/** Moves the segments to `poses` raised by `lift` (cm), at rest. */
export function placeSegments(
  world: PhysicsWorld,
  stick: SegmentedStick,
  poses: readonly SegmentPose[],
  lift: number,
): void {
  const J = world.jolt;
  const bi = world.bodyInterface;
  withTemps(J, (t) => {
    const position = t.rvec3(vec3(0, 0, 0));
    const rotation = t.quat({ x: 0, y: 0, z: 0, w: 1 });
    const zero = t.vec3(vec3(0, 0, 0));
    stick.segments.forEach((segment, i) => {
      const pose = poses[i]!;
      position.Set(pose.position.x, pose.position.y + lift, pose.position.z);
      rotation.Set(pose.rotation.x, pose.rotation.y, pose.rotation.z, pose.rotation.w);
      const id = segment.jolt.GetID();
      bi.SetPositionAndRotation(id, position, rotation, J.EActivation_Activate);
      bi.SetLinearAndAngularVelocity(id, zero, zero);
    });
  });
}

export interface CreateStickOnProfileOptions extends CreateStickOptions {
  /**
   * The bent centreline, in the stick frame before `rotation`: height h(s) along the frame's +y
   * at distance s along its x from `position` (`bend-profile.ts`'s `BendProfile` has this shape).
   */
  readonly profile: WeaveProfile;
}

/**
 * A stick built bent (#47): built straight with `createStick`, then laid on `options.profile` the
 * way {@link buildWeave} lays its sticks ({@link posesOnProfile}), turned by `options.rotation`
 * about `options.position`. Unlike a weave, the joints keep their straight rest angles, so the
 * stick stores its bending energy (≈ EI·κ²·L/2 for a uniform curvature κ) from the start and
 * straightens if nothing holds it. Raised just clear of the ground (y = 0) if the segment chain
 * would start below it: the chain follows the smooth profile to within micrometres, so this
 * only takes up that difference. `options.sim` is passed on as given (weaves default to
 * `torsion: true`; callers that weave should too).
 */
export function createStickOnProfile(
  world: PhysicsWorld,
  def: StickDefinition,
  options: CreateStickOnProfileOptions,
): SegmentedStick {
  const stick = createStick(world, def, options);
  try {
    // createStick checked this rotation; normalize it here too, for the poses placed below.
    const rotation = toUnitQuat(options.rotation ?? headingRotation(0), 'createStickOnProfile');
    const local = posesOnProfile(
      stick,
      { name: '', center: { x: 0, z: 0 }, heading: 0 },
      options.profile,
    );
    const poses = local.map((pose) => ({
      position: addVec3(options.position, rotateVec3(rotation, pose.position)),
      rotation: multiplyQuat(rotation, pose.rotation),
    }));
    const lift = Math.max(0, -lowestCorner([stick], [poses]));
    placeSegments(world, stick, poses, lift);
    return stick;
  } catch (error) {
    stick.remove();
    throw error;
  }
}

const pairKey = (a: number, b: number): string => (a < b ? `${a}-${b}` : `${b}-${a}`);

/** Gaussian elimination with partial pivoting (small dense systems). */
function solveDense(a: number[][], b: number[]): number[] {
  const n = b.length;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(a[r]![col]!) > Math.abs(a[pivot]![col]!)) pivot = r;
    }
    [a[col], a[pivot]] = [a[pivot]!, a[col]!];
    [b[col], b[pivot]] = [b[pivot]!, b[col]!];
    const d = a[col]![col]!;
    if (d === 0) throw new RangeError('weave: the height plan is singular');
    for (let r = col + 1; r < n; r++) {
      const f = a[r]![col]! / d;
      if (f === 0) continue;
      for (let c = col; c < n; c++) a[r]![c]! -= f * a[col]![c]!;
      b[r]! -= f * b[col]!;
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let sum = b[r]!;
    for (let c = r + 1; c < n; c++) sum -= a[r]![c]! * x[c]!;
    x[r] = sum / a[r]![r]!;
  }
  return x;
}

/**
 * The weave a woven scene description (one with `crossings`, #14) describes: every stick at its
 * pose's x, z and yaw (height and tilt come from the planned weave), named by its id, with its
 * own definition.
 */
export function weaveDesignFromDescription(description: SceneDescription): WeaveDesign {
  const index = new Map(description.sticks.map((s, i) => [s.id, i]));
  const at = (id: string) => {
    const i = index.get(id);
    if (i === undefined) throw new RangeError(`No stick with id ${id}`);
    return i;
  };
  return {
    name: 'scene',
    sticks: description.sticks.map((s) => ({
      name: s.id,
      center: { x: s.pose.x, z: s.pose.z },
      heading: s.pose.yaw,
      definition: s.definition,
    })),
    crossings: (description.crossings ?? []).map((c) => ({
      a: at(c.a),
      b: at(c.b),
      over: at(c.over),
    })),
  };
}
