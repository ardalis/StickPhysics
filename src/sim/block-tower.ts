/**
 * The block tower game's bodies (#176): 54 standard tumbling-tower blocks, 75 × 25 × 15 mm (one
 * block in many levels a fraction of a millimetre thinner, so loose: #177),
 * stacked in 18 levels of 3, each level turned 90° from the one below (`towerLayout`). The rules
 * are in `tower-status.ts`.
 *
 * A block is a rigid, **one-segment** {@link SegmentedStick} (no joints, so it cannot bend and
 * stores no elastic energy). Everything that moves, draws, pokes or records a body already works
 * on segmented sticks, so the tower needs no second kind of body. Its parameters are built here
 * rather than by `mapStickToSim`: the stick limits (ADR 003) bound a *bending* stick's joints,
 * and a block has none. Headless.
 */
import { vec3, type Vec3 } from './math';
import { mmToMetres, type StickPropertiesSI } from './stick-definition';
import type { StickSimParameters } from './stick-mapping';
import { createStickFromParams, type SegmentedStick } from './stick-body';
import {
  BLOCK_DEFINITION,
  BLOCK_LENGTH,
  BLOCK_WIDTH,
  TOWER_LEVELS,
  towerLayout,
} from './tower-status';
import { inertiaToSim, lengthToSim, massToSim } from './units';
import type { PhysicsWorld } from './world';

/**
 * The rigid-body parameters of one {@link BLOCK_DEFINITION} block, sim units, `thicknessMm` thick
 * (blocks vary a little, #177; `towerLayout` gives each block's thickness).
 */
export function mapBlockToSim(
  thicknessMm: number = BLOCK_DEFINITION.thicknessMm,
): StickSimParameters {
  if (!(thicknessMm > 0) || !Number.isFinite(thicknessMm)) {
    throw new RangeError(`mapBlockToSim: thicknessMm must be positive (got ${thicknessMm})`);
  }
  const d = BLOCK_DEFINITION;
  const length = mmToMetres(d.lengthMm);
  const width = mmToMetres(d.widthMm);
  const thickness = mmToMetres(thicknessMm);
  const mass = d.densityKgPerM3 * length * width * thickness;
  const secondMomentOfArea = (width * thickness ** 3) / 12;
  const youngsModulus = d.youngsModulusGPa * 1e9;
  const si: StickPropertiesSI = Object.freeze({
    length,
    width,
    thickness,
    endRadius: 0,
    density: d.densityKgPerM3,
    youngsModulus,
    dampingRatio: d.dampingRatio,
    staticFriction: d.staticFriction,
    kineticFriction: d.kineticFriction,
    restitution: d.restitution,
    mass,
    secondMomentOfArea,
    bendingStiffness: youngsModulus * secondMomentOfArea,
  });
  // Solid box about its centre (SI), then to sim units.
  const inertia = Object.freeze(
    vec3(
      inertiaToSim((mass * (thickness ** 2 + width ** 2)) / 12),
      inertiaToSim((mass * (length ** 2 + width ** 2)) / 12),
      inertiaToSim((mass * (length ** 2 + thickness ** 2)) / 12),
    ),
  );
  return Object.freeze({
    si,
    segmentCount: 1,
    jointCount: 0,
    length: BLOCK_LENGTH,
    segmentLength: BLOCK_LENGTH,
    segmentHalfExtents: Object.freeze(
      vec3(BLOCK_LENGTH / 2, lengthToSim(thickness) / 2, BLOCK_WIDTH / 2),
    ),
    endRadius: 0,
    segmentMass: massToSim(mass),
    segmentInertiaPhysical: inertia,
    segmentInertia: inertia,
    bendInertiaScale: 1,
    // No joints: nothing bends, so no spring and no bending stress.
    jointStiffness: 0,
    jointDamping: 0,
    dampingRatio: d.dampingRatio,
    torsion: false,
    twistStiffness: 0,
    twistDamping: 0,
    twistInertiaScale: 1,
    friction: d.staticFriction,
    restitution: d.restitution,
  });
}

/** One block of a built tower. */
export interface TowerBlock {
  readonly name: string;
  readonly stick: SegmentedStick;
  /** Where it was built, cm. */
  readonly spawnPosition: Vec3;
}

/** Builds a fresh tower of `levels` levels in `world`, bottom level first. */
export function buildTower(world: PhysicsWorld, levels: number = TOWER_LEVELS): TowerBlock[] {
  const blocks: TowerBlock[] = [];
  try {
    for (const p of towerLayout(levels)) {
      const stick = createStickFromParams(world, mapBlockToSim(p.thicknessMm), {
        position: p.position,
        rotation: p.rotation,
      });
      blocks.push({ name: p.name, stick, spawnPosition: p.position });
    }
  } catch (error) {
    for (const b of blocks) b.stick.remove();
    throw error;
  }
  return blocks;
}
