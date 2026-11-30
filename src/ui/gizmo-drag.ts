/**
 * What a gizmo drag in the 3D view (#46) does to a stick's pose: the drag's offset, snapped to
 * the drag grid unless snapping is off, and kept within the description's limits so a drag never
 * makes an edit the builder would refuse. Pure functions, unit tested without a DOM.
 *
 * The drag comes from the view in sim units (cm, rad); the snapping works in the builder panel's
 * display units (mm, degrees), so a snapped drag lands on values the fields show exactly. The
 * pose changes go through `posePatch`, like a typed value: tilt keeps the lift, turn wraps.
 */
import type { GizmoDrag } from '../render/gizmo-math';
import {
  MAX_START_HEIGHT,
  minimumHeight,
  type SceneStickDescription,
  type StickPose,
} from '../sim/scene-description';
import { lengthFromSim } from '../sim/units';
import {
  displayValue,
  fieldSpec,
  formatDisplay,
  posePatch,
  type PoseField,
} from './builder-format';

/** The drag grid, display units: where a snapped drag lands. */
export const GIZMO_SNAP = Object.freeze({
  /** X and Z, mm (the coarse nudge). */
  positionMm: 10,
  /** Lift, mm (the coarse nudge). */
  liftMm: 5,
  /** Turn and tilt, degrees. */
  angleDeg: 15,
});

/** `value` to the nearest multiple of `step`, never −0. */
export function snapTo(value: number, step: number): number {
  const snapped = Math.round(value / step) * step;
  return snapped === 0 ? 0 : snapped;
}

const cmToMm = (cm: number) => lengthFromSim(cm) * 1000;
const radToDeg = (rad: number) => (rad * 180) / Math.PI;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** The highest lift `stick` may have at its tilt and bend, mm (its centre at most 100 cm up). */
function maxLiftMm(stick: Pick<SceneStickDescription, 'definition' | 'pose'>): number {
  const { definition, pose } = stick;
  return cmToMm(MAX_START_HEIGHT - minimumHeight(definition, pose.tilt, pose.bend));
}

/**
 * The pose change a drag makes to `start` (the stick as it was when the drag began): its value
 * plus the drag, snapped when `snap` is true, and kept in range.
 */
export function gizmoPosePatch(
  start: Pick<SceneStickDescription, 'definition' | 'pose'>,
  drag: GizmoDrag,
  snap: boolean,
): Partial<StickPose> {
  /** `key`'s value after the drag moved it by `delta` display units, snapped and in range. */
  const dragged = (key: PoseField, delta: number, step: number, max?: number) => {
    const spec = fieldSpec(key);
    const value = displayValue(start, key) + delta;
    const snapped = snap ? snapTo(value, step) : value;
    return clamp(snapped, spec.min, max ?? spec.max);
  };
  switch (drag.handle) {
    case 'move':
      return {
        ...posePatch(start, 'x', dragged('x', cmToMm(drag.dx), GIZMO_SNAP.positionMm)),
        ...posePatch(start, 'z', dragged('z', cmToMm(drag.dz), GIZMO_SNAP.positionMm)),
      };
    case 'lift': {
      const max = Math.max(0, maxLiftMm(start));
      return posePatch(start, 'lift', dragged('lift', cmToMm(drag.dy), GIZMO_SNAP.liftMm, max));
    }
    case 'turn': {
      // No clamp: `posePatch` wraps a turn to (−180°, 180°].
      const yaw = displayValue(start, 'yaw') + radToDeg(drag.angle);
      return posePatch(start, 'yaw', snap ? snapTo(yaw, GIZMO_SNAP.angleDeg) : yaw);
    }
    case 'tilt': {
      const patch = posePatch(
        start,
        'tilt',
        dragged('tilt', radToDeg(drag.angle), GIZMO_SNAP.angleDeg),
      );
      // Tilting keeps the lift; near the top of the range that could lift the centre too high.
      const top = MAX_START_HEIGHT;
      return patch.height !== undefined && patch.height > top ? { ...patch, height: top } : patch;
    }
  }
}

/** The status line after a drag of `handle` left the stick (`label`) at `stick`'s pose. */
export function gizmoDragMessage(
  label: string,
  handle: GizmoDrag['handle'],
  stick: Pick<SceneStickDescription, 'definition' | 'pose'>,
): string {
  const show = (key: PoseField) =>
    `${formatDisplay(displayValue(stick, key))}${fieldSpec(key).unit === '°' ? '°' : ' mm'}`;
  switch (handle) {
    case 'move':
      return `Moved ${label} to X ${show('x')}, Z ${show('z')}.`;
    case 'lift':
      return `Lifted ${label} to ${show('lift')}.`;
    case 'turn':
      return `Turned ${label} to ${show('yaw')}.`;
    case 'tilt':
      return `Tilted ${label} to ${show('tilt')}.`;
  }
}
