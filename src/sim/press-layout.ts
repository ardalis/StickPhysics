/**
 * Press point layouts (#35): where the three-point-bend scene's press points go, as plain data
 * the user can edit, save and share, and the checks that keep a layout physical.
 *
 * A layout is a list of {@link PressLayoutPoint}s in sim units (cm), from {@link MIN_PRESS_POINTS}
 * to {@link MAX_PRESS_POINTS} of them (the number keys 1–9 remove them). The default layout is
 * {@link threePointBendFor}'s (#10, #24, #50), scaled to the stick; a user layout is checked by
 * {@link pressLayoutErrors} against the stick it bends:
 *
 * - **On the stick**: no point farther out than the default layout's supports (6% of the length
 *   from each end). That overhang keeps an end on its support while the bend draws it in: 1.2% of
 *   the span at #50's cap for a centred press, and (∫θ²/2 with θ ≤ 0.3 rad) at most ≈ 4.5% of the
 *   distance to the press for a steep off-centre one.
 * - **Spacing**: neighbours at least {@link minPressSpacing} apart, so their capsules do not
 *   overlap and at least one joint lies between them (a segmented stick only bends at joints).
 * - **Opposing**: at least one point above and one below, and at least one with depth > 0.
 * - **Enclosed and capped**: a point with depth > 0 must lie between two points on the other
 *   side (otherwise it levers the stick off its other points), and its depth is at most
 *   {@link maxPressDepth}: #50's cap generalised to off-centre and chained presses.
 *
 * The centring guide (#55) goes on one point only, the layout's main press ({@link mainPressIndex}):
 * two guides would both fix the stick along its length and fight the bend's draw-in.
 *
 * No Jolt and no DOM: the UI and the save-file parser use it before the physics chunk loads.
 */
import type { PressPointSpec, PressSide } from './press-points';
import { mmToMetres, type StickDefinition } from './stick-definition';
import { mapStickToSim } from './stick-mapping';
import { lengthToSim } from './units';

/** Radius of a press point's rounded contact, cm (3 mm, the spike's rollers). */
export const PRESS_POINT_RADIUS = 0.3;
/** Fewest press points in a layout: two on one side and one between them on the other. */
export const MIN_PRESS_POINTS = 3;
/** Most press points in a layout: one per number key (1–9). */
export const MAX_PRESS_POINTS = 9;
/** Longest press point name. */
export const MAX_PRESS_NAME_LENGTH = 40;

export interface PressLayoutPoint {
  /** Unique within the layout; shown in the UI and in the Remove button's name. */
  readonly name: string;
  /** Position along the stick from its centre, cm (stick frame x). */
  readonly x: number;
  readonly side: PressSide;
  /** How far the press point ends up past the straight stick's surface, cm. */
  readonly depth: number;
}

export type PressLayout = readonly PressLayoutPoint[];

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
 * press depth capped for long, thin ones (#50). Users can edit it (#35, {@link PressLayout}).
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
 * Steepest chord #50's cap allows between a press and its support, rad: δ/(span/2) at
 * δ = 0.1·span. A user layout's presses are held to it wherever they are ({@link maxPressDepth}).
 */
export const MAX_CHORD_SLOPE = 2 * BEND_MAX_DEPTH_FRACTION;
/**
 * Slack on every limit, cm (5 µm): half the 0.01 mm the editor's fields show, so retyping a shown
 * value (a support at the edge of its reach shows rounded up) is accepted. Far below anything the
 * physics notices.
 */
const LIMIT_SLACK = 5e-4;

const stickLength = (def: StickDefinition) => lengthToSim(mmToMetres(def.lengthMm));

/**
 * {@link THREE_POINT_BEND}'s press points for `def`: supports at the same fraction of its length,
 * and a press deep enough for the same peak strain, δ = ε·span²/(6·t), but at most
 * {@link BEND_MAX_DEPTH_FRACTION} of the span. So a mini stick is bent as hard (relative to its
 * strength) as the standard one, a long, thin custom stick less hard (it stays on its supports),
 * and the standard stick gets exactly {@link THREE_POINT_BEND}'s values.
 */
export function threePointBendFor(def: StickDefinition): readonly PressPointSpec[] {
  return pressLayoutSpecs(defaultPressLayout(def));
}

/** {@link threePointBendFor}'s layout, as plain points (no guide flag: see {@link pressLayoutSpecs}). */
export function defaultPressLayout(def: StickDefinition): PressLayout {
  const span = stickLength(def) * BEND_SPAN_FRACTION;
  const thickness = lengthToSim(mmToMetres(def.thicknessMm));
  const depth = Math.min(
    (BEND_PEAK_STRAIN * span * span) / (6 * thickness),
    BEND_MAX_DEPTH_FRACTION * span,
  );
  const [left, right, centre] = THREE_POINT_BEND.pressPoints;
  const point = (p: PressPointSpec, x: number, d: number) =>
    Object.freeze({ name: p.name, x: round(x), side: p.side, depth: round(d) });
  return Object.freeze([
    point(left, -span / 2, left.depth),
    point(right, span / 2, right.depth),
    point(centre, centre.x, depth),
  ]);
}

/** The press point specs for a layout: the same points, with the guide on its main press. */
export function pressLayoutSpecs(layout: PressLayout): readonly PressPointSpec[] {
  const main = mainPressIndex(layout);
  return layout.map(({ name, x, side, depth }, i) => ({
    name,
    x,
    side,
    depth,
    ...(i === main && { guide: true }),
  }));
}

/**
 * The layout's main press, which gets the centring guide (#55): the deepest point, then the one
 * nearest the stick's centre, then the first. −1 when no point has a depth.
 */
export function mainPressIndex(layout: PressLayout): number {
  let best = -1;
  layout.forEach((p, i) => {
    if (!(p.depth > 0)) return;
    const b = layout[best];
    if (!b || p.depth > b.depth || (p.depth === b.depth && Math.abs(p.x) < Math.abs(b.x))) {
      best = i;
    }
  });
  return best;
}

/** Farthest a point may be from the stick's centre, cm: where the default layout's supports are. */
export function pressReach(def: StickDefinition): number {
  return round((stickLength(def) * BEND_SPAN_FRACTION) / 2);
}

/**
 * Closest two press points may be along the stick, cm: their capsules' diameter, and at least one
 * segment, so a joint lies between them.
 */
export function minPressSpacing(def: StickDefinition): number {
  return Math.max(2 * PRESS_POINT_RADIUS, mapStickToSim(def).segmentLength);
}

/**
 * The deepest point `index` of `layout` may press, cm, or undefined if it does not lie between
 * two points on the other side.
 *
 * #50's cap, δ ≤ 0.1·span for a centred press, keeps the chord from the press to each support
 * under {@link MAX_CHORD_SLOPE}. Here every press is held to that against the nearest points on
 * the other side, counting how far they press the other way: the chord from a press of depth δ
 * to a neighbour of depth δₙ, Δx away, rises (δ + δₙ)/Δx, so δ ≤ {@link MAX_CHORD_SLOPE}·Δx − δₙ
 * on each side. For a centred press that is exactly #50's cap; off centre it is stricter than
 * #50's 0.3 rad tangent at the supports (a point load's steepest tangent is at most 1.5× its
 * chord); and a zig-zag of presses each under its own cap is refused, since each pushes its
 * neighbours' chords steeper.
 */
export function maxPressDepth(layout: PressLayout, index: number): number | undefined {
  const p = layout[index];
  if (!p) return undefined;
  let left: PressLayoutPoint | undefined;
  let right: PressLayoutPoint | undefined;
  for (const q of layout) {
    if (q.side === p.side) continue;
    if (q.x < p.x && (!left || q.x > left.x)) left = q;
    else if (q.x > p.x && (!right || q.x < right.x)) right = q;
  }
  if (!left || !right) return undefined;
  return Math.min(
    MAX_CHORD_SLOPE * (p.x - left.x) - left.depth,
    MAX_CHORD_SLOPE * (right.x - p.x) - right.depth,
  );
}

/**
 * Why `layout` cannot bend `def`, as readable sentences (lengths in mm); empty if it can. `def`
 * must be a valid stick definition.
 */
export function pressLayoutErrors(layout: PressLayout, def: StickDefinition): string[] {
  const errors: string[] = [];
  if (layout.length < MIN_PRESS_POINTS || layout.length > MAX_PRESS_POINTS) {
    errors.push(
      `A layout needs ${MIN_PRESS_POINTS} to ${MAX_PRESS_POINTS} press points (it has ${layout.length})`,
    );
    if (layout.length > MAX_PRESS_POINTS) return errors;
  }
  const names = new Set<string>();
  let shapeOk = true;
  for (const p of layout) {
    if (!p.name || p.name.length > MAX_PRESS_NAME_LENGTH || names.has(p.name)) {
      errors.push(`Press point names must be 1 to ${MAX_PRESS_NAME_LENGTH} characters and unique`);
      shapeOk = false;
      break;
    }
    names.add(p.name);
  }
  for (const p of layout) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.depth) || p.depth < 0) {
      errors.push(`${p.name}: along and depth must be numbers, and depth at least 0`);
      shapeOk = false;
    } else if (p.side !== 'above' && p.side !== 'below') {
      errors.push(`${p.name}: side must be above or below`);
      shapeOk = false;
    }
  }
  if (!shapeOk) return errors;

  const reach = pressReach(def);
  for (const p of layout) {
    if (Math.abs(p.x) > reach + LIMIT_SLACK) {
      errors.push(
        `${p.name} is too near the end: keep it within ${mm(reach, 'down')} mm of the centre`,
      );
    }
  }
  const spacing = minPressSpacing(def);
  const sorted = [...layout].sort((a, b) => a.x - b.x);
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1]!;
    const b = sorted[i]!;
    if (b.x - a.x < spacing - LIMIT_SLACK) {
      errors.push(`${a.name} and ${b.name} must be at least ${mm(spacing, 'up')} mm apart`);
    }
  }
  const above = layout.some((p) => p.side === 'above');
  const below = layout.some((p) => p.side === 'below');
  if (!above || !below) {
    errors.push('A bend needs at least one press point above the stick and one below');
  }
  if (!layout.some((p) => p.depth > 0)) {
    errors.push('No press point has a depth, so nothing bends the stick');
  }
  if (above && below) {
    layout.forEach((p, i) => {
      if (!(p.depth > 0)) return;
      const cap = maxPressDepth(layout, i);
      if (cap === undefined) {
        const other = p.side === 'above' ? 'below' : 'above';
        errors.push(
          `${p.name} presses, so it needs a point ${other} the stick on each side of it ` +
            '(or set its depth to 0)',
        );
      } else if (p.depth > cap + LIMIT_SLACK) {
        errors.push(`${p.name} is too deep here: at most ${mm(Math.max(0, cap), 'down')} mm`);
      }
    });
  }
  return errors;
}

/**
 * `layout` with one more point, depth 0 above the stick, where it is farthest from the others
 * (ties: nearest the centre), on a 0.5 mm grid, named "Point N"; undefined if the layout is full.
 * When no spot is {@link minPressSpacing} clear of the others, the point still goes in the widest
 * gap and {@link pressLayoutErrors} says which points to move apart.
 */
export function addPressPoint(layout: PressLayout, def: StickDefinition): PressLayout | undefined {
  if (layout.length >= MAX_PRESS_POINTS) return undefined;
  const reach = pressReach(def);
  const grid = 0.05;
  let bestX = 0;
  let bestGap = -Infinity;
  const steps = Math.floor(reach / grid + 1e-9);
  for (let k = -steps; k <= steps; k++) {
    const x = k * grid;
    const gap = Math.min(Infinity, ...layout.map((p) => Math.abs(p.x - x)));
    const wider = gap > bestGap + 1e-9;
    if (wider || (gap > bestGap - 1e-9 && Math.abs(x) < Math.abs(bestX))) {
      bestGap = gap;
      bestX = x;
    }
  }
  const names = new Set(layout.map((p) => p.name));
  let n = layout.length + 1;
  while (names.has(`Point ${n}`)) n++;
  return Object.freeze([
    ...layout,
    Object.freeze({ name: `Point ${n}`, x: round(bestX), side: 'above' as const, depth: 0 }),
  ]);
}

/** Two layouts with the same points in the same order. */
export function samePressLayout(a: PressLayout, b: PressLayout): boolean {
  return (
    a.length === b.length &&
    a.every(
      (p, i) =>
        p.name === b[i]!.name &&
        p.x === b[i]!.x &&
        p.side === b[i]!.side &&
        p.depth === b[i]!.depth,
    )
  );
}

/**
 * `cm` on the layout grid, 0.1 µm (never "-0"): the default layout is on it, so the standard
 * stick's is exactly the documented one, and the editor and save files keep values on it, so a
 * layout reads back exactly as it was checked.
 */
export function roundPressCm(cm: number): number {
  const r = Math.round(cm * 1e5) / 1e5;
  return Object.is(r, -0) ? 0 : r;
}

const round = roundPressCm;

/**
 * cm as mm text, at most two decimals, rounded towards the allowed side of a limit (so a user
 * who types the number shown is within it).
 */
function mm(cm: number, toward: 'up' | 'down'): string {
  const hundredths = cm * 1000;
  return String(
    (toward === 'up' ? Math.ceil(hundredths - 1e-6) : Math.floor(hundredths + 1e-6)) / 100,
  );
}
