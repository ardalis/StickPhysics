/**
 * The builder panel's pose fields (#12): what each one shows, in which display unit, and how a
 * keyboard nudge changes it. Pure functions, unit tested without a DOM.
 *
 * The scene description is in sim units (cm, rad); the panel shows mm and degrees. Height is
 * shown as the gap under the stick's lowest point ("lift"), so 0 means resting on the ground
 * at any tilt; the description stores the centre height, and changing the tilt keeps the lift.
 *
 * A stick's bend (#47) is a list of points, each edited as two fields: where along the stick
 * ("Along", mm from its centre) and how far up or down its centreline passes there ("Offset",
 * mm). Bend edits keep the lift too.
 */
import {
  MAX_BEND_POINTS,
  MIN_BEND_POINT_SPACING,
  bendHeightAt,
  bendProfileFor,
  isStraight,
  stickHalfLength,
  type BendPoint,
} from '../sim/bend-profile';
import {
  minimumHeight,
  type SceneStickDescription,
  type StickPose,
} from '../sim/scene-description';
import { mmToMetres } from '../sim/stick-definition';
import { lengthFromSim, lengthToSim } from '../sim/units';

export type PoseField = 'x' | 'z' | 'lift' | 'yaw' | 'tilt';

export interface PoseFieldSpec {
  readonly key: PoseField;
  readonly label: string;
  readonly unit: 'mm' | '°';
  /** One arrow-key nudge, display units. Nudges snap to multiples of it. */
  readonly step: number;
  /** One Shift + arrow nudge, display units. */
  readonly coarseStep: number;
  readonly min: number;
  readonly max: number;
  readonly hint: string;
}

export const POSE_FIELDS: readonly PoseFieldSpec[] = Object.freeze([
  {
    key: 'x',
    label: 'X',
    unit: 'mm',
    step: 1,
    coarseStep: 10,
    min: -900,
    max: 900,
    hint: 'Left and right',
  },
  {
    key: 'z',
    label: 'Z',
    unit: 'mm',
    step: 1,
    coarseStep: 10,
    min: -900,
    max: 900,
    hint: 'Towards and away from the camera',
  },
  {
    key: 'lift',
    label: 'Lift',
    unit: 'mm',
    step: 0.5,
    coarseStep: 5,
    min: 0,
    max: 900,
    hint: 'Gap under the lowest point; 0 rests on the ground',
  },
  {
    key: 'yaw',
    label: 'Turn',
    unit: '°',
    step: 5,
    coarseStep: 45,
    min: -180,
    max: 180,
    hint: 'Turn about the vertical',
  },
  {
    key: 'tilt',
    label: 'Tilt',
    unit: '°',
    step: 1,
    coarseStep: 10,
    min: -90,
    max: 90,
    hint: 'Raise the right-hand end',
  },
]);

export const fieldSpec = (key: PoseField): PoseFieldSpec => POSE_FIELDS.find((f) => f.key === key)!;

const cmToMm = (cm: number) => lengthFromSim(cm) * 1000;
const mmToCm = (mm: number) => lengthToSim(mmToMetres(mm));
const radToDeg = (rad: number) => (rad * 180) / Math.PI;
const degToRad = (deg: number) => (deg * Math.PI) / 180;

/** The gap under the stick's lowest point, cm. */
export function liftOf(stick: Pick<SceneStickDescription, 'definition' | 'pose'>): number {
  return stick.pose.height - minimumHeight(stick.definition, stick.pose.tilt, stick.pose.bend);
}

/** A field's value for `stick`, in display units. */
export function displayValue(
  stick: Pick<SceneStickDescription, 'definition' | 'pose'>,
  key: PoseField,
): number {
  switch (key) {
    case 'x':
    case 'z':
      return cmToMm(stick.pose[key]);
    case 'lift':
      return cmToMm(liftOf(stick));
    case 'yaw':
    case 'tilt':
      return radToDeg(stick.pose[key]);
  }
}

/** Text for a field: at most two decimals, no trailing zeros, never "-0". */
export function formatDisplay(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

/** Parses a typed value; undefined if it is not a finite number. */
export function parseDisplay(text: string): number | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : undefined;
}

/**
 * The pose change that sets field `key` of `stick` to `display` (display units). Tilt keeps
 * the lift; turn wraps to (−180°, 180°].
 */
export function posePatch(
  stick: Pick<SceneStickDescription, 'definition' | 'pose'>,
  key: PoseField,
  display: number,
): Partial<StickPose> {
  switch (key) {
    case 'x':
    case 'z':
      return { [key]: mmToCm(display) };
    case 'lift':
      return {
        height: minimumHeight(stick.definition, stick.pose.tilt, stick.pose.bend) + mmToCm(display),
      };
    case 'yaw':
      return { yaw: degToRad(wrapDegrees(display)) };
    case 'tilt': {
      const tilt = degToRad(display);
      return {
        tilt,
        height: minimumHeight(stick.definition, tilt, stick.pose.bend) + liftOf(stick),
      };
    }
  }
}

/**
 * The display value one nudge away: snaps to the step grid first, so nudging 12.3 mm up by
 * 1 mm gives 13 mm. Stays within the field's range; a turn wraps around instead.
 */
export function nudgedValue(
  spec: Pick<PoseFieldSpec, 'step' | 'coarseStep' | 'min' | 'max'> & { readonly key: string },
  current: number,
  direction: 1 | -1,
  coarse: boolean,
): number {
  const step = coarse ? spec.coarseStep : spec.step;
  const EPS = 1e-9;
  const snapped =
    direction > 0
      ? Math.floor(current / step + EPS) * step + step
      : Math.ceil(current / step - EPS) * step - step;
  if (spec.key === 'yaw') return wrapDegrees(snapped);
  return Math.min(spec.max, Math.max(spec.min, snapped));
}

/** Wraps an angle to (−180°, 180°]. */
export function wrapDegrees(deg: number): number {
  const wrapped = ((((deg + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 ? 180 : wrapped;
}

export type BendField = 'at' | 'offset';

export interface BendFieldSpec extends Omit<PoseFieldSpec, 'key'> {
  readonly key: BendField;
}

/**
 * A bend point's two fields. The ranges are the widest any stick allows; whether a point is on
 * this stick, and whether the bend would snap it, the scene description checks.
 */
export const BEND_FIELDS: readonly BendFieldSpec[] = Object.freeze([
  {
    key: 'at',
    label: 'Along',
    unit: 'mm',
    step: 1,
    coarseStep: 10,
    min: -150,
    max: 150,
    hint: 'Where along the stick, from its centre; positive towards the right-hand end',
  },
  {
    key: 'offset',
    label: 'Offset',
    unit: 'mm',
    step: 0.1,
    coarseStep: 1,
    min: -50,
    max: 50,
    hint: 'How far the stick passes above (positive) or below (negative) its straight line there',
  },
]);

export const bendFieldSpec = (key: BendField): BendFieldSpec =>
  BEND_FIELDS.find((f) => f.key === key)!;

/** Bend point `index`'s field `key` for `stick`, mm. */
export function bendDisplayValue(
  stick: Pick<SceneStickDescription, 'pose'>,
  index: number,
  key: BendField,
): number {
  const point = stick.pose.bend?.[index];
  return point ? cmToMm(point[key]) : 0;
}

/** The pose change that gives `stick` the bend `bend`, keeping its lift. */
function withBend(
  stick: Pick<SceneStickDescription, 'definition' | 'pose'>,
  bend: readonly BendPoint[],
): Partial<StickPose> {
  return { bend, height: minimumHeight(stick.definition, stick.pose.tilt, bend) + liftOf(stick) };
}

/** The pose change that sets bend point `index`'s field `key` to `display` mm. */
export function bendPatch(
  stick: Pick<SceneStickDescription, 'definition' | 'pose'>,
  index: number,
  key: BendField,
  display: number,
): Partial<StickPose> {
  const bend = [...(stick.pose.bend ?? [])];
  const point = bend[index];
  if (!point) throw new RangeError(`No bend point ${index + 1}`);
  bend[index] = { ...point, [key]: mmToCm(display) };
  return withBend(stick, bend);
}

/** Whether another bend point fits: fewer than the most, and a gap wide enough for one. */
export function canAddBendPoint(
  stick: Pick<SceneStickDescription, 'definition' | 'pose'>,
): boolean {
  return newBendPoint(stick) !== undefined;
}

/**
 * Where "Add bend point" puts a point: the first goes at the centre; after that, at whichever
 * free stick end or midpoint between neighbouring points is furthest from every point, at the
 * offset the stick's shape already has there, so adding a point does not move the stick.
 * Undefined when there is no room (the most points, or nowhere {@link MIN_BEND_POINT_SPACING}
 * clear of the others).
 */
function newBendPoint(
  stick: Pick<SceneStickDescription, 'definition' | 'pose'>,
): BendPoint | undefined {
  const bend = stick.pose.bend ?? [];
  if (bend.length >= MAX_BEND_POINTS) return undefined;
  const half = stickHalfLength(stick.definition);
  const sorted = bend.map((p) => p.at).sort((a, b) => a - b);
  const candidates = sorted.length === 0 ? [0] : [-half, half];
  for (let i = 1; i < sorted.length; i++) candidates.push((sorted[i - 1]! + sorted[i]!) / 2);
  let best: { at: number; room: number } | undefined;
  for (const at of candidates) {
    const room = Math.min(Infinity, ...sorted.map((s) => Math.abs(s - at)));
    if (!best || room > best.room + 1e-9) best = { at, room };
  }
  if (!best || best.room < MIN_BEND_POINT_SPACING) return undefined;
  const at = Math.round(best.at * 1e4) / 1e4; // 0.1 µm: shows as the round mm value it is
  // On the stick as it is: its bent shape, or its straight line while it has too few points to bend.
  const here = isStraight(bend) ? 0 : bendHeightAt(bendProfileFor(stick.definition, bend), at);
  const offset = Math.round(here * 1e4) / 1e4;
  return { at, offset: Object.is(offset, -0) ? 0 : offset };
}

/** The pose change "Add bend point" makes (see {@link newBendPoint}); undefined if none fits. */
export function addBendPointPatch(
  stick: Pick<SceneStickDescription, 'definition' | 'pose'>,
): Partial<StickPose> | undefined {
  const point = newBendPoint(stick);
  return point && withBend(stick, [...(stick.pose.bend ?? []), point]);
}

/** The pose change that removes bend point `index`, keeping the lift. */
export function removeBendPointPatch(
  stick: Pick<SceneStickDescription, 'definition' | 'pose'>,
  index: number,
): Partial<StickPose> {
  return withBend(
    stick,
    (stick.pose.bend ?? []).filter((_, i) => i !== index),
  );
}
