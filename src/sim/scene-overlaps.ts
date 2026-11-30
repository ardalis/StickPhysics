/**
 * Sticks of a scene description that start inside each other (#49, story #3).
 *
 * Held builder sticks are kinematic and do not collide with each other, so a typed pose can put
 * one stick inside another; Settle then releases them and the engine pushes them apart hard.
 * This module finds those pairs before Settle, from the description alone.
 *
 * Each stick is the boxes the builder builds it from (`DemoScene`): a straight stick is one box
 * L × t × w (its segment chain, end to end); a bent one (#47) is its segment boxes laid on its
 * bend profile the way `weave.ts`'s `posesOnProfile` lays them. Two boxes are tested with the
 * separating-axis theorem, which also gives how deep they overlap; a pair counts as overlapping
 * past {@link OVERLAP_TOLERANCE}, so a stick resting on another does not.
 *
 * A woven scene (#14) is built by its weave, which sets heights, tilts and bends and leaves a
 * clearance at every listed crossing: listed crossings are intended contacts and never count.
 * Its other pairs are checked lying flat on the ground (no lift, tilt or bend), a fair stand-in
 * for the weave's low layout, so two sticks placed on top of each other there still count. A
 * listed crossing is trusted to the weave's plan even at a shallow angle.
 *
 * Pure data: no Jolt, no DOM. Sim units (cm, rad).
 */
import { bendHeightAt, bendProfileFor, bendSlopeAt, isStraight } from './bend-profile';
import {
  addVec3,
  dotVec3,
  crossVec3,
  lengthVec3,
  multiplyQuat,
  quatFromAxisAngle,
  rotateVec3,
  scaleVec3,
  subVec3,
  vec3,
  type Quat,
  type Vec3,
} from './math';
import { crossingKey } from './scene-crossings';
import {
  MAX_START_HEIGHT,
  isWoven,
  minimumHeight,
  stickRotation,
  type SceneDescription,
  type SceneStickDescription,
  type StickPose,
} from './scene-description';
import { mapStickToSim } from './stick-mapping';

/**
 * How deep two sticks may overlap and still count as touching, cm (0.1 mm): rounding in typed
 * millimetres, and the engine's contact slop, are smaller than any overlap worth a warning.
 */
export const OVERLAP_TOLERANCE = 0.01;
/** Gap {@link raiseClear} leaves above the sticks it clears, cm (0.05 mm). */
export const RAISE_CLEARANCE = 0.005;

/** A box: centre, its three unit axes, and its half extents along them (cm). */
export interface OrientedBox {
  readonly center: Vec3;
  readonly axes: readonly [Vec3, Vec3, Vec3];
  readonly half: readonly [number, number, number];
  /** Radius of the box's bounding sphere, cm. */
  readonly radius: number;
}

/** Two sticks that start inside each other. */
export interface StickOverlap {
  /** Stick ids, `a` before `b` in the description's order. */
  readonly a: string;
  readonly b: string;
  /** How deep they overlap, cm (the shortest push that parts the deepest pair of boxes). */
  readonly depth: number;
  /**
   * The stick to raise to part them: the higher one (the later one on a tie). Absent in a woven
   * scene, where the weave sets every height.
   */
  readonly raise?: string;
}

/** A stick's boxes, and a sphere around all of them for a quick miss. */
interface StickShape {
  readonly boxes: readonly OrientedBox[];
  readonly center: Vec3;
  readonly radius: number;
}

const X = vec3(1, 0, 0);
const Y = vec3(0, 1, 0);
const Z = vec3(0, 0, 1);

/**
 * The boxes `stick` is built from, at its pose (or at `pose`, when given): world position, cm.
 */
export function stickBoxes(
  stick: Pick<SceneStickDescription, 'definition' | 'pose'>,
  pose: StickPose = stick.pose,
): OrientedBox[] {
  const params = mapStickToSim(stick.definition);
  const { x: hl, y: ht, z: hw } = params.segmentHalfExtents;
  const centre = vec3(pose.x, pose.height, pose.z);
  const rotation = stickRotation(pose);
  if (isStraight(pose.bend)) {
    return [box(centre, rotation, [params.length / 2, ht, hw])];
  }
  // As `posesOnProfile` (weave.ts imports Jolt, so it is repeated here; a test keeps the two in
  // step): the middle segment on the profile, then each neighbour hinged onto the end of the last
  // one, pitched to the profile's slope at its far end. `createStickOnProfile` also lifts a chain
  // that dips below the ground; at a valid pose's height it does not (`poseErrors`).
  const profile = bendProfileFor(stick.definition, pose.bend!);
  const n = params.segmentCount;
  const l = params.segmentLength;
  const pitchAt = (s: number) => Math.atan(bendSlopeAt(profile, s));
  const placed: { s: number; y: number; pitch: number }[] = new Array(n);
  const first = Math.floor(n / 2);
  const s0 = l * (first + 0.5) - params.length / 2;
  placed[first] = { s: s0, y: bendHeightAt(profile, s0), pitch: pitchAt(s0) };
  for (const dir of [1, -1]) {
    for (let i = first + dir; i >= 0 && i < n; i += dir) {
      const prev = placed[i - dir]!;
      const endS = prev.s + dir * hl * Math.cos(prev.pitch);
      const endY = prev.y + dir * hl * Math.sin(prev.pitch);
      const pitch = pitchAt(endS + dir * hl);
      placed[i] = {
        s: endS + dir * hl * Math.cos(pitch),
        y: endY + dir * hl * Math.sin(pitch),
        pitch,
      };
    }
  }
  return placed.map((c) =>
    box(
      addVec3(centre, rotateVec3(rotation, vec3(c.s, c.y, 0))),
      multiplyQuat(rotation, quatFromAxisAngle(Z, c.pitch)),
      [hl, ht, hw],
    ),
  );
}

/**
 * How deep two boxes overlap, cm: the smallest overlap of their projections over the 15
 * separating axes of the separating-axis theorem. Zero or less means they are apart (or just
 * touch).
 */
export function boxPenetration(a: OrientedBox, b: OrientedBox): number {
  const t = subVec3(b.center, a.center);
  let least = Number.POSITIVE_INFINITY;
  const test = (axis: Vec3): boolean => {
    const length = lengthVec3(axis);
    // Parallel edges give no axis; the face axes cover that case.
    if (length < 1e-9) return true;
    const u = scaleVec3(axis, 1 / length);
    const overlap = extent(a, u) + extent(b, u) - Math.abs(dotVec3(t, u));
    if (overlap < least) least = overlap;
    return overlap > 0;
  };
  for (const axis of a.axes) if (!test(axis)) return least;
  for (const axis of b.axes) if (!test(axis)) return least;
  for (const p of a.axes) {
    for (const q of b.axes) if (!test(crossVec3(p, q))) return least;
  }
  return least;
}

/**
 * How deep two sticks overlap, cm: the deepest pair of their boxes. Negative infinity when their
 * bounding spheres are apart; zero or less means they are apart (or touch).
 */
function shapePenetration(a: StickShape, b: StickShape): number {
  if (lengthVec3(subVec3(a.center, b.center)) > a.radius + b.radius) {
    return Number.NEGATIVE_INFINITY;
  }
  let deepest = Number.NEGATIVE_INFINITY;
  for (const p of a.boxes) {
    for (const q of b.boxes) {
      if (lengthVec3(subVec3(p.center, q.center)) > p.radius + q.radius) continue;
      deepest = Math.max(deepest, boxPenetration(p, q));
    }
  }
  return deepest;
}

/**
 * Every pair of `scene`'s sticks that start inside each other (deeper than
 * {@link OVERLAP_TOLERANCE}), in description order. In a woven scene, listed crossings are left
 * out and the other pairs are checked lying flat (see the module comment).
 */
export function sceneOverlaps(scene: SceneDescription): StickOverlap[] {
  const woven = isWoven(scene);
  const crossing = new Set((scene.crossings ?? []).map((c) => crossingKey(c.a, c.b)));
  const shapes = scene.sticks.map((s) => shapeOf(s, woven ? flatPose(s) : s.pose));
  const overlaps: StickOverlap[] = [];
  for (let i = 0; i < shapes.length; i++) {
    for (let j = i + 1; j < shapes.length; j++) {
      const a = scene.sticks[i]!;
      const b = scene.sticks[j]!;
      if (woven && crossing.has(crossingKey(a.id, b.id))) continue;
      const depth = shapePenetration(shapes[i]!, shapes[j]!);
      if (!(depth > OVERLAP_TOLERANCE)) continue;
      if (woven) {
        overlaps.push(Object.freeze({ a: a.id, b: b.id, depth }));
      } else {
        const raise = a.pose.height > b.pose.height ? a.id : b.id;
        overlaps.push(Object.freeze({ a: a.id, b: b.id, depth, raise }));
      }
    }
  }
  return overlaps;
}

/**
 * The lowest height at or above its own from which the stick `id` clears every other stick of
 * (plain) `scene`, with {@link RAISE_CLEARANCE} to spare, cm; its current height if it clears
 * them already. Undefined if that is above {@link MAX_START_HEIGHT}, or the scene is woven (the
 * weave sets heights). Throws a `RangeError` if there is no such stick.
 */
export function raiseClear(scene: SceneDescription, id: string): number | undefined {
  const stick = scene.sticks.find((s) => s.id === id);
  if (!stick) throw new RangeError(`No stick with id ${id}`);
  if (isWoven(scene)) return undefined;
  const others = scene.sticks.filter((s) => s !== stick).map((s) => shapeOf(s, s.pose));
  const at = (height: number) => shapeOf(stick, { ...stick.pose, height });
  let height = stick.pose.height;
  // Each pass clears one stick it overlaps by raising it. A straight stick overlaps another over
  // one range of heights, so once cleared, raising further never meets it again; a bent one is
  // still a straight strip in plan view, so in practice neither does it. The pass budget bounds
  // the loop either way.
  for (let pass = 0; pass <= others.length; pass++) {
    const shape = at(height);
    const hit = others.find((o) => shapePenetration(shape, o) > 0);
    if (!hit) return height <= MAX_START_HEIGHT ? height : undefined;
    // Fully above `hit` at `hi`; bisect down to where they just part (keeping `hi` clear).
    let lo = height;
    let hi = height + top(hit) - bottom(shape) + RAISE_CLEARANCE;
    for (let i = 0; i < 40 && hi - lo > 1e-6; i++) {
      const mid = (lo + hi) / 2;
      if (shapePenetration(at(mid), hit) > 0) lo = mid;
      else hi = mid;
    }
    height = hi + RAISE_CLEARANCE;
    if (height > MAX_START_HEIGHT) return undefined;
  }
  return undefined;
}

/** A woven stick lying flat at its plan-view place (see the module comment). */
function flatPose(stick: SceneStickDescription): StickPose {
  const { x, z, yaw } = stick.pose;
  return { x, z, yaw, tilt: 0, height: minimumHeight(stick.definition, 0) };
}

function shapeOf(stick: SceneStickDescription, pose: StickPose): StickShape {
  const boxes = stickBoxes(stick, pose);
  const center = vec3(pose.x, pose.height, pose.z);
  let radius = 0;
  for (const b of boxes) {
    radius = Math.max(radius, lengthVec3(subVec3(b.center, center)) + b.radius);
  }
  return { boxes, center, radius };
}

function box(center: Vec3, rotation: Quat, half: readonly [number, number, number]): OrientedBox {
  return {
    center,
    axes: [rotateVec3(rotation, X), rotateVec3(rotation, Y), rotateVec3(rotation, Z)],
    half,
    radius: Math.hypot(...half),
  };
}

/** Half the box's extent along unit `u`. */
function extent(b: OrientedBox, u: Vec3): number {
  return (
    b.half[0] * Math.abs(dotVec3(b.axes[0], u)) +
    b.half[1] * Math.abs(dotVec3(b.axes[1], u)) +
    b.half[2] * Math.abs(dotVec3(b.axes[2], u))
  );
}

/** Highest point of a stick's boxes, cm. */
function top(shape: StickShape): number {
  return Math.max(...shape.boxes.map((b) => b.center.y + extent(b, Y)));
}

/** Lowest point of a stick's boxes, cm. */
function bottom(shape: StickShape): number {
  return Math.min(...shape.boxes.map((b) => b.center.y - extent(b, Y)));
}
