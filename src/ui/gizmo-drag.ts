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
import { lapsWithoutCrossing, stickFootprint } from '../sim/scene-crossings';
import {
  MAX_START_HEIGHT,
  isWoven,
  minimumHeight,
  type SceneDescription,
  type SceneStickDescription,
  type StickPose,
} from '../sim/scene-description';
import { lengthFromSim } from '../sim/units';
import {
  displayValue,
  fieldSpec,
  formatDisplay,
  posePatch,
  wrapDegrees,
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

/**
 * How a release that lands a woven stick on another (#166) looks for a clear spot: the grid it
 * searches when the drag is not snapped (display units), and how far from the release it looks.
 */
export const CLEAR_RELEASE = Object.freeze({
  /** Free-drag search grid for X and Z, mm. */
  freePositionMm: 0.5,
  /** Free-drag search grid for a turn, degrees. */
  freeAngleDeg: 0.5,
  /** The farthest a move is shifted, mm. */
  reachMm: 20,
  /** The farthest a turn is shifted, degrees. */
  reachDeg: 30,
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

/**
 * Where to release a drag that left woven stick `id` lying on another stick without crossing it
 * (the band past another stick's end, which `planWeave` refuses: #149, #166): the pose change to
 * the nearest clear spot on the drag grid (snapped, or {@link CLEAR_RELEASE}'s finer grid when
 * free) within reach, a tie going on in the direction of the drag. `scene` has the stick at its
 * released pose; `start` is the stick before the drag.
 *
 * Undefined when there is nothing to do (a plain scene, a release already clear, a lift or tilt
 * handle, which a woven stick does not have) or no spot within reach is clear.
 */
export function clearDragRelease(
  scene: SceneDescription,
  id: string,
  start: Pick<SceneStickDescription, 'definition' | 'pose'>,
  handle: GizmoDrag['handle'],
  snap: boolean,
): Partial<StickPose> | undefined {
  if (!isWoven(scene) || (handle !== 'move' && handle !== 'turn')) return undefined;
  const stick = scene.sticks.find((s) => s.id === id);
  if (!stick) return undefined;
  const others = scene.sticks.filter((s) => s.id !== id).map(stickFootprint);
  const own = stickFootprint(stick);
  const clear = (patch: Partial<StickPose>) => {
    const pose = { ...stick.pose, ...patch };
    const footprint = { ...own, center: { x: pose.x, z: pose.z }, heading: pose.yaw };
    return !others.some((o) => lapsWithoutCrossing(footprint, o));
  };
  if (clear({})) return undefined;

  /** Candidates, nearest first: offset (display units) and how much it goes on with the drag. */
  const candidates: { patch: () => Partial<StickPose>; distance: number; along: number }[] = [];
  if (handle === 'move') {
    const step = snap ? GIZMO_SNAP.positionMm : CLEAR_RELEASE.freePositionMm;
    const reach = Math.floor(CLEAR_RELEASE.reachMm / step);
    const x = displayValue(stick, 'x');
    const z = displayValue(stick, 'z');
    const dx = x - displayValue(start, 'x');
    const dz = z - displayValue(start, 'z');
    const spec = fieldSpec('x'); // z has the same range
    for (let i = -reach; i <= reach; i++) {
      for (let j = -reach; j <= reach; j++) {
        const distance = Math.hypot(i, j) * step;
        if ((i === 0 && j === 0) || distance > CLEAR_RELEASE.reachMm) continue;
        const cx = x + i * step;
        const cz = z + j * step;
        if (cx < spec.min || cx > spec.max || cz < spec.min || cz > spec.max) continue;
        candidates.push({
          patch: () => ({ ...posePatch(stick, 'x', cx), ...posePatch(stick, 'z', cz) }),
          distance,
          along: i * dx + j * dz,
        });
      }
    }
  } else {
    const step = snap ? GIZMO_SNAP.angleDeg : CLEAR_RELEASE.freeAngleDeg;
    const reach = Math.floor(CLEAR_RELEASE.reachDeg / step);
    const yaw = displayValue(stick, 'yaw');
    const turned = wrapDegrees(yaw - displayValue(start, 'yaw'));
    for (let k = 1; k <= reach; k++) {
      for (const sign of [1, -1]) {
        candidates.push({
          patch: () => posePatch(stick, 'yaw', yaw + sign * k * step),
          distance: k * step,
          along: sign * turned,
        });
      }
    }
  }
  candidates.sort((a, b) => a.distance - b.distance || b.along - a.along);
  for (const candidate of candidates) {
    const patch = candidate.patch();
    if (clear(patch)) return patch;
  }
  return undefined;
}
