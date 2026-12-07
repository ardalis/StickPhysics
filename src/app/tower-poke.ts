/**
 * Keyboard play for the block tower (#178), without the DOM: which block a level and position
 * name, and which way along its long axis a poke pushes it. The UI is `ui/tower-keys.ts`.
 */
import { rotateVec3, vec3, type Quat, type Vec3 } from '../sim/math';
import { BLOCKS_PER_LEVEL, TOWER_LEVELS } from '../sim/tower-status';

/** Which way a keyboard poke pushes a block, as seen from the tower's starting view. */
export type TowerPushWay = 'away' | 'toward';

/**
 * The side of the tower the starting camera looks from, in plan (x, z): the tower home view's
 * camera position (`HOME_VIEWS.tower` in `render/scene.ts`), which looks at the tower's axis.
 */
export const TOWER_VIEW_SIDE: Vec3 = Object.freeze(vec3(0.32, 0, 0.4));

/**
 * The name of block `block` (1–{@link BLOCKS_PER_LEVEL}, from the back as seen from the starting
 * view) of level `level` (1 at the bottom – {@link TOWER_LEVELS}), as `towerLayout` names it.
 */
export function towerBlockName(level: number, block: number): string {
  if (!Number.isInteger(level) || level < 1 || level > TOWER_LEVELS) {
    throw new RangeError(`towerBlockName: level must be 1–${TOWER_LEVELS} (got ${level})`);
  }
  if (!Number.isInteger(block) || block < 1 || block > BLOCKS_PER_LEVEL) {
    throw new RangeError(`towerBlockName: block must be 1–${BLOCKS_PER_LEVEL} (got ${block})`);
  }
  return `level-${level}/block-${block}`;
}

/** Below this horizontal length the block's axis is (nearly) upright: use the level's axis. */
const UPRIGHT_AXIS = 0.1;

/**
 * The unit direction, in the ground plane, that pushes a block lying at `rotation` along its
 * long axis: `toward` the starting camera's side of the tower, or `away` from it. A block of
 * level `level` (1-based) standing on end has no horizontal axis; it gets the level's laid-out
 * axis (x for odd levels, z for even ones).
 */
export function towerPushDirection(rotation: Quat, way: TowerPushWay, level: number): Vec3 {
  const axis = rotateVec3(rotation, vec3(1, 0, 0));
  let x = axis.x;
  let z = axis.z;
  const length = Math.hypot(x, z);
  if (!(length >= UPRIGHT_AXIS)) {
    const alongX = (level - 1) % 2 === 0;
    x = alongX ? 1 : 0;
    z = alongX ? 0 : 1;
  } else {
    x /= length;
    z /= length;
  }
  const facesCamera = x * TOWER_VIEW_SIDE.x + z * TOWER_VIEW_SIDE.z >= 0;
  const sign = facesCamera === (way === 'toward') ? 1 : -1;
  // `+ 0` turns −0 into 0.
  return vec3(sign * x + 0, 0, sign * z + 0);
}
