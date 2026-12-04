/**
 * The crossings of a woven scene description (#78, story #3): which pairs of sticks cross in plan
 * view, and keeping the description's `crossings` list in step with them as the user edits.
 *
 * A woven description (`SceneDescription.crossings`, #14) must list every pair of sticks whose
 * centrelines cross within both sticks, and say which one goes over; `planWeave` refuses one
 * that does not. The builder edits sticks one at a time, so after each edit
 * {@link syncCrossings} keeps the listed pairs that still cross (and their order), drops the
 * ones that no longer do, and gives each new one a default order: over and under alternating
 * along each stick, as in a hand-woven bomb.
 *
 * The plan-view geometry here ({@link planCrossing}) is the one `planWeave` uses, so the builder
 * and the weave always agree on which pairs cross. Pure data: no Jolt, no DOM, and nothing about
 * settling (`scene-settler.ts` loads whatever weave the description builds).
 *
 * Sim units (cm, rad).
 */
import { quatFromAxisAngle, rotateVec3, vec3, type Vec3 } from './math';
import type { SceneCrossing, SceneDescription, SceneStickDescription } from './scene-description';
import { mapStickToSim } from './stick-mapping';

/** A stick's place in plan view: centre on the ground plane and heading (`WeaveStickSpec`). */
export interface PlanLine {
  readonly center: { readonly x: number; readonly z: number };
  /** Rotation about +y from the +x axis, rad. */
  readonly heading: number;
}

/** Where two plan-view lines cross. */
export interface PlanHit {
  /** Distance along the first line from its centre, cm. */
  readonly s: number;
  /** Distance along the second line from its centre, cm. */
  readonly u: number;
  /** Cosine of the angle between the two lines' +x directions (signed). */
  readonly cos: number;
}

/** Unit vector of a heading on the ground plane (the stick's +x axis). */
export function planDirection(heading: number): Vec3 {
  return rotateVec3(quatFromAxisAngle(vec3(0, 1, 0), heading), vec3(1, 0, 0));
}

/** Where two lines cross, or undefined if they are parallel. */
export function planCrossing(a: PlanLine, b: PlanLine): PlanHit | undefined {
  const da = planDirection(a.heading);
  const db = planDirection(b.heading);
  // a.c + s·da = b.c + u·db  (x, z components)
  const det = -da.x * db.z + da.z * db.x;
  if (Math.abs(det) < 1e-9) return undefined;
  const rx = b.center.x - a.center.x;
  const rz = b.center.z - a.center.z;
  const s = (-rx * db.z + rz * db.x) / det;
  const u = (da.x * rz - da.z * rx) / det;
  return { s, u, cos: da.x * db.x + da.z * db.z };
}

/** Whether `hit` lies within both sticks (lengths in cm), as `planWeave` requires. */
export function crossesWithin(
  hit: PlanHit | undefined,
  lengthA: number,
  lengthB: number,
): hit is PlanHit {
  return hit !== undefined && Math.abs(hit.s) < lengthA / 2 && Math.abs(hit.u) < lengthB / 2;
}

/** A stick's footprint in plan view: its line and its length and width, cm. */
export interface PlanFootprint extends PlanLine {
  readonly length: number;
  readonly width: number;
}

/**
 * How deep two sticks' plan-view footprints (L × w rectangles) overlap, cm: the smallest overlap
 * of their projections on the four edge directions (the separating-axis theorem in 2D). Zero or
 * less means they are apart, or just touch. `planWeave` refuses a pair that overlaps like this
 * without crossing (#149).
 */
export function planOverlap(a: PlanFootprint, b: PlanFootprint): number {
  const da = planDirection(a.heading);
  const db = planDirection(b.heading);
  const tx = b.center.x - a.center.x;
  const tz = b.center.z - a.center.z;
  // Half extent of a footprint along the unit direction (ux, uz).
  const extent = (f: PlanFootprint, d: Vec3, ux: number, uz: number) => {
    const along = Math.abs(d.x * ux + d.z * uz);
    const across = Math.abs(-d.z * ux + d.x * uz);
    return (f.length / 2) * along + (f.width / 2) * across;
  };
  let least = Number.POSITIVE_INFINITY;
  for (const d of [da, db]) {
    for (const [ux, uz] of [
      [d.x, d.z],
      [-d.z, d.x],
    ] as const) {
      const overlap = extent(a, da, ux, uz) + extent(b, db, ux, uz) - Math.abs(tx * ux + tz * uz);
      least = Math.min(least, overlap);
    }
  }
  return least;
}

/**
 * How deep two sticks may overlap and still count as touching, cm (0.1 mm): rounding in typed
 * millimetres, and the engine's contact slop, are smaller than any overlap worth a warning. The
 * builder's overlap warning (#49, `scene-overlaps.ts`) and {@link lapsWithoutCrossing} use it.
 */
export const OVERLAP_TOLERANCE = 0.01;

/**
 * Whether two sticks' plan-view footprints overlap (past {@link OVERLAP_TOLERANCE}) although
 * their centrelines do not cross within both sticks: a lengthwise lap, or an end reaching into
 * the other's side. `planWeave` refuses such a pair (#149); the builder places new sticks clear
 * of it (#160).
 */
export function lapsWithoutCrossing(a: PlanFootprint, b: PlanFootprint): boolean {
  if (crossesWithin(planCrossing(a, b), a.length, b.length)) return false;
  return planOverlap(a, b) > OVERLAP_TOLERANCE;
}

/** A description stick's plan-view footprint, sized as `planWeave` sizes it. */
export function stickFootprint(
  stick: Pick<SceneStickDescription, 'definition' | 'pose'>,
): PlanFootprint {
  const p = mapStickToSim(stick.definition);
  return {
    center: { x: stick.pose.x, z: stick.pose.z },
    heading: stick.pose.yaw,
    length: p.length,
    width: 2 * p.segmentHalfExtents.z,
  };
}

/** A pair of a description's sticks that cross in plan view. */
export interface CrossingPair {
  /** Stick ids, `a` before `b` in the description's order. */
  readonly a: string;
  readonly b: string;
  /** Where along each stick from its centre, cm. */
  readonly sA: number;
  readonly sB: number;
}

/** Every pair of `scene`'s sticks that cross in plan view, in description order. */
export function sceneCrossingPairs(scene: SceneDescription): CrossingPair[] {
  const lines = scene.sticks.map((s) => ({
    center: { x: s.pose.x, z: s.pose.z },
    heading: s.pose.yaw,
    length: mapStickToSim(s.definition).length,
  }));
  const pairs: CrossingPair[] = [];
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const hit = planCrossing(lines[i]!, lines[j]!);
      if (!crossesWithin(hit, lines[i]!.length, lines[j]!.length)) continue;
      pairs.push({ a: scene.sticks[i]!.id, b: scene.sticks[j]!.id, sA: hit.s, sB: hit.u });
    }
  }
  return pairs;
}

/** Order-free key of a pair of stick ids. */
export const crossingKey = (a: string, b: string): string => (a < b ? `${a} ${b}` : `${b} ${a}`);

/**
 * `scene`'s crossings in step with its geometry: every pair that crosses, listed once. A pair
 * in `listed` (default: the crossings `scene` lists) keeps that entry, and so its order; a listed
 * pair that no longer crosses is dropped; a new pair gets the default order (see
 * {@link defaultOrders}). Returns `scene` itself when nothing changes.
 *
 * With nothing listed, `scene` is returned as is: a plain scene stacks its sticks by height
 * instead. Pass the crossings from before a run of edits as `listed` to keep their orders through
 * it, even where a step part-way through parted (or plain-made) the sticks: the builder does,
 * for typing in a field.
 */
export function syncCrossings(
  scene: SceneDescription,
  listed: readonly SceneCrossing[] = scene.crossings ?? [],
): SceneDescription {
  if (listed.length === 0) return scene;
  const next = crossingsFor(scene, listed);
  const current = scene.crossings ?? [];
  const same = next.length === current.length && next.every((c, i) => c === current[i]);
  return same ? scene : withCrossings(scene, next);
}

/** Crossings (pairs, by {@link crossingKey}) listed in `after` and not `before`, and the reverse. */
export function crossingChanges(
  before: SceneDescription,
  after: SceneDescription,
): { readonly added: number; readonly dropped: number } {
  const keys = (scene: SceneDescription) =>
    new Set((scene.crossings ?? []).map((c) => crossingKey(c.a, c.b)));
  const was = keys(before);
  const now = keys(after);
  return {
    added: [...now].filter((k) => !was.has(k)).length,
    dropped: [...was].filter((k) => !now.has(k)).length,
  };
}

/**
 * `scene` made woven (#78): every pair that crosses listed with its default order, keeping any
 * crossings it already lists. Unchanged when no sticks cross (a scene with no crossings is plain).
 */
export function weaveScene(scene: SceneDescription): SceneDescription {
  const next = crossingsFor(scene, scene.crossings ?? []);
  return next.length === 0 ? scene : withCrossings(scene, next);
}

/** `scene` made plain again: no crossings, so heights and tilts come from the poses. */
export function unweaveScene(scene: SceneDescription): SceneDescription {
  if (scene.crossings === undefined) return scene;
  return Object.freeze({ version: scene.version, sticks: scene.sticks });
}

/**
 * Swaps which stick is over where `a` and `b` cross. Throws a `RangeError` if `scene` does not
 * list that crossing.
 */
export function flipCrossing(scene: SceneDescription, a: string, b: string): SceneDescription {
  const key = crossingKey(a, b);
  const list = scene.crossings ?? [];
  const index = list.findIndex((c) => crossingKey(c.a, c.b) === key);
  if (index < 0) throw new RangeError(`${a} and ${b} do not cross`);
  const old = list[index]!;
  const next = [...list];
  next[index] = Object.freeze({ a: old.a, b: old.b, over: old.over === old.a ? old.b : old.a });
  return withCrossings(scene, next);
}

/** The crossing of `a` and `b` that `scene` lists, if any. */
export function findCrossing(
  scene: SceneDescription,
  a: string,
  b: string,
): SceneCrossing | undefined {
  const key = crossingKey(a, b);
  return scene.crossings?.find((c) => crossingKey(c.a, c.b) === key);
}

/** The crossings `scene`'s geometry needs, reusing the entries of `listed` that still apply. */
function crossingsFor(
  scene: SceneDescription,
  listed: readonly SceneCrossing[],
): readonly SceneCrossing[] {
  const pairs = sceneCrossingPairs(scene);
  const byKey = new Map(pairs.map((p) => [crossingKey(p.a, p.b), p]));
  const kept = listed.filter((c) => byKey.has(crossingKey(c.a, c.b)));
  const keptKeys = new Set(kept.map((c) => crossingKey(c.a, c.b)));
  const fresh = pairs.filter((p) => !keptKeys.has(crossingKey(p.a, p.b)));
  return [...kept, ...defaultOrders(pairs, kept, fresh)];
}

/**
 * Default orders for the `fresh` pairs, given the already-listed `kept` crossings (all of them
 * among `pairs`): over and under alternate along each stick.
 *
 * The fresh pairs are decided one at a time, in description order of their sticks. Each looks,
 * along each of its two sticks, at the nearest crossing already decided (kept, or fresh and
 * decided before it) and asks for the opposite: a stick that is over there goes under here. The
 * two asks are added up; when they cancel or there is none, the stick earlier in the description
 * (the older one) goes over. Adding a row to a basket weave so continues its checkerboard.
 */
function defaultOrders(
  pairs: readonly CrossingPair[],
  kept: readonly SceneCrossing[],
  fresh: readonly CrossingPair[],
): SceneCrossing[] {
  if (fresh.length === 0) return [];
  const where = new Map(pairs.map((p) => [crossingKey(p.a, p.b), p]));
  /** For each stick: the decided crossings along it (position, and whether it is over). */
  const along = new Map<string, { s: number; over: boolean }[]>();
  const record = (pair: CrossingPair, over: string) => {
    for (const [id, s] of [
      [pair.a, pair.sA],
      [pair.b, pair.sB],
    ] as const) {
      const list = along.get(id) ?? [];
      list.push({ s, over: over === id });
      along.set(id, list);
    }
  };
  for (const c of kept) record(where.get(crossingKey(c.a, c.b))!, c.over);
  /** +1: `id` should go over at `s`; −1: under; 0: nothing decided along it yet. */
  const ask = (id: string, s: number): number => {
    let nearest: { s: number; over: boolean } | undefined;
    for (const d of along.get(id) ?? []) {
      if (!nearest || Math.abs(d.s - s) < Math.abs(nearest.s - s)) nearest = d;
    }
    return nearest === undefined ? 0 : nearest.over ? -1 : 1;
  };
  const decided: SceneCrossing[] = [];
  for (const pair of fresh) {
    const vote = ask(pair.a, pair.sA) - ask(pair.b, pair.sB);
    const over = vote < 0 ? pair.b : pair.a;
    record(pair, over);
    decided.push(Object.freeze({ a: pair.a, b: pair.b, over }));
  }
  return decided;
}

function withCrossings(
  scene: SceneDescription,
  crossings: readonly SceneCrossing[],
): SceneDescription {
  if (crossings.length === 0) return unweaveScene(scene);
  return Object.freeze({ ...scene, crossings: Object.freeze([...crossings]) });
}

/** Two of a description's sticks, by id, that lie on each other without crossing (#149). */
export interface StickLap {
  readonly a: string;
  readonly b: string;
}

/**
 * The first pair of `scene`'s sticks (in description order) that lie on each other in plan view
 * without crossing ({@link lapsWithoutCrossing}), which `planWeave` refuses (#149); with `id`,
 * only pairs that include that stick. Undefined when there is none, and always in a plain scene
 * (heights stack a plain scene's sticks; nothing plans it). The builder uses it to keep such a
 * step from being built (#166).
 */
export function sceneLap(scene: SceneDescription, id?: string): StickLap | undefined {
  if ((scene.crossings?.length ?? 0) === 0) return undefined;
  const sticks = scene.sticks;
  const footprints = sticks.map(stickFootprint);
  for (let i = 0; i < sticks.length; i++) {
    for (let j = i + 1; j < sticks.length; j++) {
      if (id !== undefined && sticks[i]!.id !== id && sticks[j]!.id !== id) continue;
      if (lapsWithoutCrossing(footprints[i]!, footprints[j]!)) {
        return { a: sticks[i]!.id, b: sticks[j]!.id };
      }
    }
  }
  return undefined;
}
