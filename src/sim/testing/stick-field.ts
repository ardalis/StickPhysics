/**
 * The scaling scene of #17's benchmarks (`src/sim/scaling.bench.ts`, `src/render/scaling.bench.ts`):
 * `count` standard sticks lying criss-cross in pairs on the ground, so every stick has ground
 * contacts and one stick–stick crossing, which is the contact load of a resting woven scene.
 */
import { addGround } from '../ground';
import { quatFromAxisAngle, vec3 } from '../math';
import { createStick, type SegmentedStick } from '../stick-body';
import { STICK_PRESETS } from '../stick-definition';
import { lengthToSim } from '../units';
import { PhysicsWorld } from '../world';
import { stepFor } from './helpers';

/** The scene sizes #17 asks for. */
export const STICK_COUNTS = [10, 50, 100, 250] as const;

/** Centre-to-centre spacing of the crossed pairs, cm: a standard stick is 11.4 cm long. */
const PAIR_SPACING = 14;
/** Starting gap above whatever a stick rests on, cm. */
const DROP_GAP = 0.01;
/** Settling time before the field is handed out, s (the drop is 0.1 mm). */
const SETTLE_SECONDS = 0.05;

/** The stick model to build the field with: ADR 001's default, or its large-scene fallback. */
export interface FieldModel {
  /** Segments per stick; default from `simTuningFor` (9 for the standard stick). */
  readonly segmentCount?: number;
  /** Substeps per 1/240 s frame; default `SUBSTEPS` (16, 3840 Hz). */
  readonly substeps?: number;
}

export interface StickField {
  readonly world: PhysicsWorld;
  readonly sticks: readonly SegmentedStick[];
}

/**
 * Builds `count` standard sticks in crossed pairs on a square grid, the lower one along x and the
 * upper one along z resting on it, and steps 0.05 s so the contacts are in place. The caller owns
 * the world: dispose it.
 */
export function stickField(count: number, model: FieldModel = {}): StickField {
  const world = new PhysicsWorld(model.substeps === undefined ? {} : { substeps: model.substeps });
  try {
    addGround(world);
    const halfThickness = lengthToSim(STICK_PRESETS.standard.thicknessMm / 1000) / 2;
    const columns = Math.ceil(Math.sqrt(count / 2));
    const sticks: SegmentedStick[] = [];
    for (let i = 0; i < count; i++) {
      const pair = Math.floor(i / 2);
      const upper = i % 2;
      sticks.push(
        createStick(world, STICK_PRESETS.standard, {
          position: vec3(
            (pair % columns) * PAIR_SPACING,
            halfThickness * (1 + 2 * upper) + DROP_GAP,
            Math.floor(pair / columns) * PAIR_SPACING,
          ),
          rotation: quatFromAxisAngle(vec3(0, 1, 0), upper ? Math.PI / 2 : 0),
          ...(model.segmentCount !== undefined && { sim: { segmentCount: model.segmentCount } }),
        }),
      );
    }
    stepFor(world, SETTLE_SECONDS);
    return { world, sticks };
  } catch (error) {
    world.dispose();
    throw error;
  }
}
