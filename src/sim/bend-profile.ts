/**
 * A stick's starting bend (#47, story #3): a few over/under offsets at points along its length,
 * and the smooth shape through them, so the builder can start sticks bent around their
 * neighbours instead of straight and overlapping.
 *
 * A bend is a list of {@link BendPoint}s in the stick's own frame (x along the stick from its
 * centre, y through its thickness). The shape is the **least-bending** centreline through them:
 * the polynomial h(s) of degree {@link BEND_PROFILE_DEGREE} (the same as `weave.ts`'s planned
 * profiles) with the least ∫ h''² ds that passes through every point. Three or more points bend
 * the stick. With fewer, the least-bending curve would be a straight line through them, which
 * would only move or tilt the stick; so a stick with fewer than {@link MIN_BENDING_POINTS} points
 * stays straight on its pose (its points are kept, ready for the next one), and is built as any
 * straight stick is. See {@link isStraight}.
 *
 * The profile has the shape of `weave.ts`'s `WeaveProfile`, so `posesOnProfile` lays a stick's
 * segments on it (see `createStickOnProfile`). This module needs no Jolt, so the UI can use it
 * before the physics chunk loads. Sim units (cm, rad).
 */
import { mmToMetres, type StickDefinition } from './stick-definition';
import { MODULUS_OF_RUPTURE_PA } from './tension';
import { lengthToSim } from './units';

/** One point a bent stick's centreline passes through. */
export interface BendPoint {
  /** Distance along the stick from its centre, cm (positive towards the stick's +x end). */
  readonly at: number;
  /** Offset of the centreline through the stick's thickness, cm (+y of the stick frame: up for an untilted stick). */
  readonly offset: number;
}

/** h(s) = Σ cₖ·uᵏ with u = s / halfLength: the same form as `weave.ts`'s `WeaveProfile`. */
export interface BendProfile {
  readonly coefficients: readonly number[];
  readonly halfLength: number;
}

/** Degree of the bend polynomial: `weave.ts`'s `PROFILE_DEGREE`, enough for an S through 4 points. */
export const BEND_PROFILE_DEGREE = 5;
/** Most points a bend may have: a degree-5 polynomial passes exactly through 6. */
export const MAX_BEND_POINTS = BEND_PROFILE_DEGREE + 1;
/** Closest two bend points may be, cm (5 mm: under half a standard segment, 12.7 mm). */
export const MIN_BEND_POINT_SPACING = 0.5;
/** Largest offset of a bend point, cm. */
export const MAX_BEND_OFFSET = 5;
/**
 * Steepest slope of the bent centreline, rad (30°). The shape is a height over the straight
 * stick, which is only a fair picture of a bent beam while it stays fairly flat.
 */
export const MAX_BEND_SLOPE = Math.PI / 6;
/** Samples along the stick when checking slope, stress and the ground. */
const SAMPLES = 64;
/** Weight of a point's miss against the bending measure (as `weave.ts`'s crossings). */
const POINT_PENALTY = 1e6;
/** Ridge on every coefficient: keeps the system positive definite. */
const RIDGE = 1e-9;

/** Fewest points that bend a stick (see the module comment). */
export const MIN_BENDING_POINTS = 3;

/**
 * True when `bend` leaves the stick straight on its pose: absent, or fewer than
 * {@link MIN_BENDING_POINTS} points.
 */
export const isStraight = (bend: readonly BendPoint[] | undefined): boolean =>
  bend === undefined || bend.length < MIN_BENDING_POINTS;

/** Half the stick's length, cm. */
export const stickHalfLength = (definition: StickDefinition): number =>
  lengthToSim(mmToMetres(definition.lengthMm)) / 2;

/**
 * The least-bending centreline through `points` (see the module comment), for a stick of
 * `halfLength` cm. Points must already be valid ({@link bendErrors}).
 */
export function fitBendProfile(halfLength: number, points: readonly BendPoint[]): BendProfile {
  const terms = BEND_PROFILE_DEGREE + 1;
  const q = Array.from({ length: terms }, () => new Array<number>(terms).fill(0));
  const rhs = new Array<number>(terms).fill(0);
  const h = halfLength;
  // ∫ h''² ds, as in weave.ts: h'' = Σ k(k−1)·cₖ·u^(k−2) / h², ∫ u^p ds = 2h/(p + 1) for even p.
  for (let k = 2; k < terms; k++) {
    for (let l = 2; l < terms; l++) {
      const p = k + l - 4;
      if (p % 2 === 0) q[k]![l]! += (k * (k - 1) * l * (l - 1) * 2 * h) / (p + 1) / h ** 4;
    }
  }
  for (let k = 0; k < terms; k++) q[k]![k]! += RIDGE;
  for (const point of points) {
    const u = point.at / h;
    const row = Array.from({ length: terms }, (_, k) => u ** k);
    for (let i = 0; i < terms; i++) {
      rhs[i]! += POINT_PENALTY * row[i]! * point.offset;
      for (let j = 0; j < terms; j++) q[i]![j]! += POINT_PENALTY * row[i]! * row[j]!;
    }
  }
  return Object.freeze({ coefficients: Object.freeze(solve(q, rhs)), halfLength });
}

/** The bend of `definition`'s stick through `points`. */
export const bendProfileFor = (
  definition: StickDefinition,
  points: readonly BendPoint[],
): BendProfile => fitBendProfile(stickHalfLength(definition), points);

/** Centreline offset at `s` (cm from the centre), cm. */
export function bendHeightAt(p: BendProfile, s: number): number {
  const u = s / p.halfLength;
  let sum = 0;
  for (let k = p.coefficients.length - 1; k >= 0; k--) sum = sum * u + p.coefficients[k]!;
  return sum;
}

/** Centreline slope dh/ds at `s`. */
export function bendSlopeAt(p: BendProfile, s: number): number {
  const u = s / p.halfLength;
  let sum = 0;
  for (let k = p.coefficients.length - 1; k >= 1; k--) sum = sum * u + k * p.coefficients[k]!;
  return sum / p.halfLength;
}

/** Curvature κ = h'' / (1 + h'²)^{3/2} at `s`, 1/cm (positive: bent concave towards +y). */
export function bendCurvatureAt(p: BendProfile, s: number): number {
  const u = s / p.halfLength;
  let sum = 0;
  for (let k = p.coefficients.length - 1; k >= 2; k--) {
    sum = sum * u + k * (k - 1) * p.coefficients[k]!;
  }
  const second = sum / p.halfLength ** 2;
  return second / (1 + bendSlopeAt(p, s) ** 2) ** 1.5;
}

/** Evenly spaced stations from end to end, cm from the centre. */
function stations(halfLength: number): number[] {
  return Array.from(
    { length: SAMPLES + 1 },
    (_, i) => -halfLength + (2 * halfLength * i) / SAMPLES,
  );
}

/**
 * Peak bending stress of the bent shape as a fraction of birch's modulus of rupture:
 * σ = E·κ·t/2 at the most curved station (`tension.ts` uses the same σ = M·c/I at the joints).
 */
export function bendStressRatio(definition: StickDefinition, profile: BendProfile): number {
  const kappa = Math.max(
    ...stations(profile.halfLength).map((s) => Math.abs(bendCurvatureAt(profile, s))),
  );
  const kappaPerMetre = kappa * lengthToSim(1); // 1/cm → 1/m (100 cm per m)
  const sigma =
    definition.youngsModulusGPa * 1e9 * kappaPerMetre * (mmToMetres(definition.thicknessMm) / 2);
  return sigma / MODULUS_OF_RUPTURE_PA;
}

/**
 * Problems with a stick's bend (unprefixed sentences); empty when it is valid. Checks the points
 * (count, finite, on the stick, spaced) and then the shape: slope and peak stress.
 */
export function bendErrors(definition: StickDefinition, bend: readonly BendPoint[]): string[] {
  const errors: string[] = [];
  if (!Array.isArray(bend)) return ['the bend must be a list of points'];
  if (bend.length > MAX_BEND_POINTS) {
    errors.push(`a bend has at most ${MAX_BEND_POINTS} points (got ${bend.length})`);
    return errors;
  }
  const half = stickHalfLength(definition);
  for (const [i, p] of bend.entries()) {
    const n = i + 1;
    if (!Number.isFinite(p.at) || !Number.isFinite(p.offset)) {
      errors.push(`bend point ${n} must have finite numbers`);
      continue;
    }
    if (Math.abs(p.at) > half + 1e-9) errors.push(`bend point ${n} must be on the stick`);
    if (Math.abs(p.offset) > MAX_BEND_OFFSET) {
      errors.push(`bend point ${n}'s offset must be within ±${MAX_BEND_OFFSET * 10} mm`);
    }
  }
  if (errors.length > 0) return errors;
  const sorted = [...bend].map((p) => p.at).sort((a, b) => a - b);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]! - sorted[i - 1]! < MIN_BEND_POINT_SPACING - 1e-9) {
      errors.push(`bend points must be at least ${MIN_BEND_POINT_SPACING * 10} mm apart`);
      return errors;
    }
  }
  if (isStraight(bend)) return errors; // the stick stays straight
  const profile = fitBendProfile(half, bend);
  const steepest = Math.max(...stations(half).map((s) => Math.abs(bendSlopeAt(profile, s))));
  if (steepest > Math.tan(MAX_BEND_SLOPE)) {
    errors.push('the bend is too steep (at most 30° from straight): use smaller offsets');
  } else if (bendStressRatio(definition, profile) > 1) {
    errors.push(
      'the bend is too tight: a real stick would snap (bending stress over the modulus of rupture)',
    );
  }
  return errors;
}

/**
 * How far below the stick's centre its lowest point reaches, cm, for a stick bent by `bend` and
 * tilted by `tilt` about its width axis: the lowest point of the bent outline (centreline ±
 * half the thickness along its normal), sampled along the stick. For a straight stick this is
 * the box corner, (L/2)·|sin θ| + (t/2)·cos θ.
 */
export function bentMinimumHeight(
  definition: StickDefinition,
  tilt: number,
  bend: readonly BendPoint[],
): number {
  const half = stickHalfLength(definition);
  const halfThickness = lengthToSim(mmToMetres(definition.thicknessMm)) / 2;
  const profile = fitBendProfile(half, bend);
  const sin = Math.sin(tilt);
  const cos = Math.cos(tilt);
  let lowest = Number.POSITIVE_INFINITY;
  for (const s of stations(half)) {
    const h = bendHeightAt(profile, s);
    const slope = bendSlopeAt(profile, s);
    const norm = Math.hypot(1, slope);
    for (const side of [-1, 1]) {
      // Stick frame (x, y) → tilted: y' = x·sin θ + y·cos θ.
      const x = s - (side * halfThickness * slope) / norm;
      const y = h + (side * halfThickness) / norm;
      lowest = Math.min(lowest, x * sin + y * cos);
    }
  }
  return -lowest;
}

/** Gaussian elimination with partial pivoting (a 6 × 6 system). */
function solve(a: number[][], b: number[]): number[] {
  const n = b.length;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(a[r]![col]!) > Math.abs(a[pivot]![col]!)) pivot = r;
    }
    [a[col], a[pivot]] = [a[pivot]!, a[col]!];
    [b[col], b[pivot]] = [b[pivot]!, b[col]!];
    const d = a[col]![col]!;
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
