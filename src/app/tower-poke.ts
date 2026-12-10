/**
 * Keyboard play for the block tower (#178), without the DOM: which block a level and position
 * name, and which way along its long axis a poke pushes it. The UI is `ui/tower-keys.ts`.
 */
import { rotateVec3, vec3, type Quat, type Vec3 } from '../sim/math';
import { BLOCKS_PER_LEVEL, TOWER_HOME_CAMERA, TOWER_LEVELS } from '../sim/tower-status';

/** Which way a keyboard poke pushes a block, as seen from the tower's starting view. */
export type TowerPushWay = 'away' | 'toward';

/** The side of the tower the starting camera looks from, in plan (x, z). */
export const TOWER_VIEW_SIDE: Vec3 = Object.freeze(
  vec3(TOWER_HOME_CAMERA.x, 0, TOWER_HOME_CAMERA.z),
);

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

/**
 * Below this share of the asked push along a block, the ask is square to it (the view faces the
 * block's long side, or a drag runs across it): where the click landed says which way instead.
 */
const SQUARE_ON = 0.2;

/**
 * The way a pointer poke (a click along the view ray, or a drag) on a tower block lying at
 * `rotation` pushes it (#191): along the block's length, flat, the way `asked` points along it.
 * When `asked` is square to the block, the push goes in from the end the poke landed nearer:
 * `offset` is where it landed relative to the block's centre (cm).
 *
 * The view ray from the tower's corner view points down into the tower and mostly across the
 * block, into its neighbours; pushed that way, friction absorbs the poke and nothing moves. A
 * block standing on end (no horizontal axis) is pushed horizontally the way `asked` points; a
 * straight-down ask on one is kept, having no horizontal part to use.
 */
export function towerPointerPushDirection(rotation: Quat, asked: Vec3, offset?: Vec3): Vec3 {
  const axis = rotateVec3(rotation, vec3(1, 0, 0));
  const length = Math.hypot(axis.x, axis.z);
  if (length >= UPRIGHT_AXIS) {
    const x = axis.x / length;
    const z = axis.z / length;
    const along = x * asked.x + z * asked.z;
    const share = along / (Math.hypot(asked.x, asked.y, asked.z) || 1);
    const landed = offset ? x * offset.x + z * offset.z : 0;
    const sign =
      Math.abs(share) < SQUARE_ON && landed !== 0 ? -Math.sign(landed) : along >= 0 ? 1 : -1;
    // `+ 0` turns −0 into 0.
    return vec3(sign * x + 0, 0, sign * z + 0);
  }
  const flat = Math.hypot(asked.x, asked.z);
  if (!(flat > 0)) return vec3(asked.x, asked.y, asked.z);
  return vec3(asked.x / flat + 0, 0, asked.z / flat + 0);
}

/** How the controls name a level's blocks and pushes (#178), as seen from the starting view. */
export interface TowerKeyLabels {
  /** Where each block of the level is, block 1 first: e.g. "back right". */
  readonly blocks: readonly string[];
  /** The two pushes along the level's blocks: e.g. "away from you and left". */
  readonly away: string;
  readonly toward: string;
}

/** Below this share of a direction, its sideways (or depth) part goes unsaid. */
const NOTICEABLE = 0.5;

/**
 * The words for level `level` (1-based) of a fresh tower. The starting camera looks at the tower
 * from a corner (`TOWER_HOME_CAMERA`), so a block's axis runs partly sideways on screen and partly
 * toward the viewer: both parts are named when each is at least half of it.
 */
export function towerKeyLabels(level: number): TowerKeyLabels {
  towerBlockName(level, 1); // validates `level`
  const side = Math.hypot(TOWER_VIEW_SIDE.x, TOWER_VIEW_SIDE.z);
  const depth = (d: Vec3) => (d.x * TOWER_VIEW_SIDE.x + d.z * TOWER_VIEW_SIDE.z) / side;
  // Screen right, in plan: the view direction (towards −TOWER_VIEW_SIDE) crossed with up.
  const right = (d: Vec3) => (d.x * TOWER_VIEW_SIDE.z - d.z * TOWER_VIEW_SIDE.x) / side;
  const alongX = (level - 1) % 2 === 0;
  const axis = alongX ? vec3(1, 0, 0) : vec3(0, 0, 1);
  // Blocks of a level sit side by side across its axis, block 1 on the −x or −z side.
  const across = alongX ? vec3(0, 0, 1) : vec3(1, 0, 0);
  const words = (d: Vec3, front: string, back: string) => {
    const parts: string[] = [];
    const ahead = depth(d);
    const sideways = right(d);
    if (Math.abs(ahead) >= NOTICEABLE) parts.push(ahead > 0 ? front : back);
    if (Math.abs(sideways) >= NOTICEABLE) parts.push(sideways > 0 ? 'right' : 'left');
    return parts;
  };
  const toward = depth(axis) >= 0 ? axis : vec3(-axis.x, 0, -axis.z);
  const away = vec3(-toward.x, 0, -toward.z);
  const middle = (BLOCKS_PER_LEVEL + 1) / 2;
  const blocks = Array.from({ length: BLOCKS_PER_LEVEL }, (_, i) => {
    const offset = i + 1 - middle;
    if (offset === 0) return 'middle';
    return words(vec3(across.x * offset, 0, across.z * offset), 'front', 'back').join(' ');
  });
  return {
    blocks,
    away: words(away, 'toward you', 'away from you').join(' and '),
    toward: words(toward, 'toward you', 'away from you').join(' and '),
  };
}
