// The arm-only robustness cases (#84, #99), shared by the `woven-bomb-arming-*.test.ts` and
// `woven-bomb-jumbo-*.test.ts` files: each perturbed woven bomb must arm within
// `WOVEN_BOMB_MAX_ARM_TIME`, tensioned and at play damping.
import { describe, expect, it } from 'vitest';
import { DEFAULT_STICK, type StickDefinition } from '../stick-definition';
import { energyToSim } from '../units';
import {
  WOVEN_BOMB_MAX_ARM_TIME,
  loadWovenBomb,
  perturbedBasketWeave,
  type WeavePerturbation,
  type WovenBombGround,
} from './woven-bombs';

export interface ArmingOptions extends WovenBombGround {
  /** The bomb's sticks. Default the standard stick. */
  readonly definition?: StickDefinition;
  /** Least stored energy once armed, sim units. Default 0.1 J (the standard bomb stores ≈ 118 mJ). */
  readonly minStored?: number;
}

/** One test per perturbation: it arms in time, tensioned, at play damping. */
export function describeArming(
  perturbations: readonly WeavePerturbation[],
  options: ArmingOptions = {},
): void {
  const { definition = DEFAULT_STICK, minStored = energyToSim(0.1), ...ground } = options;
  const where = [
    definition === DEFAULT_STICK ? '' : ` (${definition.name} sticks)`,
    ground.groundHalfSize === undefined
      ? ''
      : ` on a ${(2 * ground.groundHalfSize) / 100} m ground`,
    ground.surface === undefined ? '' : ` on ${ground.surface}`,
    ground.gravitySI === undefined ? '' : ` at ${ground.gravitySI} m/s²`,
  ].join('');
  describe.each(perturbations)(`woven bomb${where}, $label`, (perturbation) => {
    it(
      `arms within ${WOVEN_BOMB_MAX_ARM_TIME} s, tensioned, at play damping`,
      { timeout: 180_000 },
      () => {
        const { world, weave, loader, armedAfter } = loadWovenBomb(
          perturbedBasketWeave(perturbation, definition),
          ground,
        );
        try {
          expect(loader.phase).toBe('armed');
          expect(armedAfter).toBeLessThan(WOVEN_BOMB_MAX_ARM_TIME);
          expect(weave.elasticEnergy()).toBeGreaterThan(minStored);
          for (const s of weave.sticks) expect(s.dampingRatio).toBe(definition.dampingRatio);
        } finally {
          loader.dispose();
          world.dispose();
        }
      },
    );
  });
}
