/**
 * The builder panel's pose fields (#12): what each one shows, in which display unit, and how a
 * keyboard nudge changes it. Pure functions, unit tested without a DOM.
 *
 * The scene description is in sim units (cm, rad); the panel shows mm and degrees. Height is
 * shown as the gap under the stick's lowest point ("lift"), so 0 means resting on the ground
 * at any tilt; the description stores the centre height, and changing the tilt keeps the lift.
 */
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
  return stick.pose.height - minimumHeight(stick.definition, stick.pose.tilt);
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
      return { height: minimumHeight(stick.definition, stick.pose.tilt) + mmToCm(display) };
    case 'yaw':
      return { yaw: degToRad(wrapDegrees(display)) };
    case 'tilt': {
      const tilt = degToRad(display);
      return { tilt, height: minimumHeight(stick.definition, tilt) + liftOf(stick) };
    }
  }
}

/**
 * The display value one nudge away: snaps to the step grid first, so nudging 12.3 mm up by
 * 1 mm gives 13 mm. Stays within the field's range; a turn wraps around instead.
 */
export function nudgedValue(
  spec: PoseFieldSpec,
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
