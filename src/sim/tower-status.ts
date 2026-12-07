/**
 * The block tower game's tower and rules (#176), without the physics: the block, the layout of a
 * fresh tower, and {@link towerStatus}, which counts the blocks pulled clear and says when the
 * tower has fallen. No Jolt imports, so the main thread can follow the game from mirrored poses
 * (`app/tower-game.ts`); `block-tower.ts` builds the bodies.
 *
 * Real-world units (mm, kg/m³) stay in {@link BLOCK_DEFINITION}; the rest is sim units (cm).
 */
import { vec3, type Quat, type Vec3 } from './math';
import { BIRCH_MATERIAL, mmToMetres } from './stick-definition';
import { lengthToSim } from './units';

/**
 * One tower block: the standard tumbling-tower size (75 × 25 × 15 mm), in the project's wood
 * (`BIRCH_MATERIAL`: 650 kg/m³, μs 0.4, μk 0.3, restitution 0.3). In the stick frame: length
 * along x, thickness (the stacking height) along y, width along z.
 */
export const BLOCK_DEFINITION = Object.freeze({
  name: 'Tower block',
  lengthMm: 75,
  widthMm: 25,
  thicknessMm: 15,
  ...BIRCH_MATERIAL,
});

/**
 * Where the camera of the tower's starting view stands, m (`HOME_VIEWS.tower` in
 * `render/scene.ts`), looking at the tower's axis. Keyboard pokes (#178) say "toward you" and
 * "away from you" as seen from here.
 */
export const TOWER_HOME_CAMERA: Readonly<{ x: number; y: number; z: number }> = Object.freeze({
  x: 0.32,
  y: 0.3,
  z: 0.4,
});

/** Blocks per level. Three blocks side by side are exactly one block length wide. */
export const BLOCKS_PER_LEVEL = 3;
/** Levels in a fresh tower. */
export const TOWER_LEVELS = 18;
/** Blocks in a fresh tower. */
export const TOWER_BLOCK_COUNT = BLOCKS_PER_LEVEL * TOWER_LEVELS;

/** Block size in sim units (cm). */
export const BLOCK_LENGTH = lengthToSim(mmToMetres(BLOCK_DEFINITION.lengthMm));
export const BLOCK_WIDTH = lengthToSim(mmToMetres(BLOCK_DEFINITION.widthMm));
export const BLOCK_THICKNESS = lengthToSim(mmToMetres(BLOCK_DEFINITION.thicknessMm));

/**
 * How far a block centre must be from the tower's axis (along x or z, cm) to be clear of the
 * tower: half the footprint plus the block's half-diagonal in plan, so no part of it can still
 * be over the footprint however it has turned.
 */
export const PULLED_CLEARANCE = BLOCK_LENGTH / 2 + Math.hypot(BLOCK_LENGTH / 2, BLOCK_WIDTH / 2);

/**
 * Whether a block centre lies outside the tower's square footprint (one block length across,
 * centred on the origin). Rubble from a collapse mostly lands inside it; a block pulled out does
 * not.
 */
export function isOutsideFootprint(position: Vec3): boolean {
  return Math.max(Math.abs(position.x), Math.abs(position.z)) > BLOCK_LENGTH / 2;
}

/**
 * How far a block may sink below its starting height, cm, before it counts as fallen: half a
 * block thickness. A standing tower settles by micrometres; a block that has lost its support
 * drops by at least a level.
 */
export const FALL_DROP = BLOCK_THICKNESS / 2;

/** Where one block of a fresh tower goes. */
export interface TowerBlockPlacement {
  /** `level-<n>/block-<i>`: levels from 0 at the bottom, blocks from the −x or −z side. */
  readonly name: string;
  readonly level: number;
  /** Centre, cm. */
  readonly position: Vec3;
  /** Even levels lie along x; odd levels are turned 90° about y, along z. */
  readonly rotation: Quat;
}

/** A quarter turn about +y: the stick frame's x (length) onto −z. */
const QUARTER_TURN_Y: Quat = Object.freeze({ x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 });
const NO_TURN: Quat = Object.freeze({ x: 0, y: 0, z: 0, w: 1 });

/**
 * The fresh tower, centred on the origin and standing on the ground (y = 0): blocks of a level
 * touching side by side, each level resting exactly on the one below.
 */
export function towerLayout(levels: number = TOWER_LEVELS): TowerBlockPlacement[] {
  if (!Number.isInteger(levels) || levels < 1) {
    throw new RangeError(`towerLayout: levels must be a positive integer (got ${levels})`);
  }
  const placements: TowerBlockPlacement[] = [];
  for (let level = 0; level < levels; level++) {
    const y = BLOCK_THICKNESS * (level + 0.5);
    const alongX = level % 2 === 0;
    for (let i = 0; i < BLOCKS_PER_LEVEL; i++) {
      const offset = (i - (BLOCKS_PER_LEVEL - 1) / 2) * BLOCK_WIDTH;
      placements.push(
        Object.freeze({
          name: `level-${level + 1}/block-${i + 1}`,
          level,
          position: Object.freeze(alongX ? vec3(0, y, offset) : vec3(offset, y, 0)),
          rotation: alongX ? NO_TURN : QUARTER_TURN_Y,
        }),
      );
    }
  }
  return placements;
}

/** What {@link towerStatus} reads for one block. */
export interface TowerBlockState {
  /** Where it was built, cm. */
  readonly spawnPosition: Vec3;
  /** Where its centre is now, cm. */
  readonly position: Vec3;
  /** Whether the player has poked it (the poke rod touched it). */
  readonly touched: boolean;
}

export interface TowerStatus {
  /** Poked blocks that are out of the tower: clear of its footprint, or fallen out of it. */
  readonly pulled: number;
  /**
   * Whether the tower has fallen: a block the player never touched has dropped from its level
   * (by more than {@link FALL_DROP}). The one being pulled may fall; any other may not.
   */
  readonly fallen: boolean;
}

/**
 * Whether a block is out of its place in the tower: dropped from its level (by more than
 * {@link FALL_DROP}) or clear of the footprint (its centre beyond {@link PULLED_CLEARANCE} along
 * x or z).
 */
export function isOutOfPlace(block: Pick<TowerBlockState, 'spawnPosition' | 'position'>): boolean {
  const { spawnPosition, position } = block;
  return (
    spawnPosition.y - position.y > FALL_DROP ||
    Math.max(Math.abs(position.x), Math.abs(position.z)) > PULLED_CLEARANCE
  );
}

/** The game's state for the blocks of a tower built from {@link towerLayout}. */
export function towerStatus(blocks: readonly TowerBlockState[]): TowerStatus {
  let pulled = 0;
  let fallen = false;
  for (const block of blocks) {
    if (block.touched) {
      if (isOutOfPlace(block)) pulled++;
    } else if (block.spawnPosition.y - block.position.y > FALL_DROP) {
      fallen = true;
    }
  }
  return { pulled, fallen };
}

/** The status as one line for the scene hint. */
export function towerStatusText(status: TowerStatus): string {
  const count = `${status.pulled} block${status.pulled === 1 ? '' : 's'}`;
  if (!status.fallen) return `${count} pulled. The tower is standing.`;
  return status.pulled === 0
    ? 'The tower fell before any block was pulled. Reset simulation to rebuild it.'
    : `The tower fell after ${count} pulled. Reset simulation to rebuild it.`;
}
