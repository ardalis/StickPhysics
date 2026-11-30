// The arm-only robustness cases (#84), shared by the `woven-bomb-arming-*.test.ts` files: each
// perturbed woven bomb must arm within `WOVEN_BOMB_MAX_ARM_TIME`, tensioned and at play damping.
import { describe, expect, it } from 'vitest';
import { DEFAULT_STICK } from '../stick-definition';
import { energyToSim } from '../units';
import {
  WOVEN_BOMB_MAX_ARM_TIME,
  loadWovenBomb,
  perturbedBasketWeave,
  type WeavePerturbation,
} from './woven-bombs';

/** The tensioned weave stores ≈ 118 mJ. */
const MIN_STORED = energyToSim(0.1);

/** One test per perturbation: it arms in time, tensioned, at play damping. */
export function describeArming(
  perturbations: readonly WeavePerturbation[],
  options: { groundHalfSize?: number } = {},
): void {
  const ground =
    options.groundHalfSize === undefined
      ? ''
      : ` on a ${(2 * options.groundHalfSize) / 100} m ground`;
  describe.each(perturbations)(`woven bomb, $label${ground}`, (perturbation) => {
    it(
      `arms within ${WOVEN_BOMB_MAX_ARM_TIME} s, tensioned, at play damping`,
      { timeout: 180_000 },
      () => {
        const { world, weave, loader, armedAfter } = loadWovenBomb(
          perturbedBasketWeave(perturbation),
          options,
        );
        try {
          expect(loader.phase).toBe('armed');
          expect(armedAfter).toBeLessThan(WOVEN_BOMB_MAX_ARM_TIME);
          expect(weave.elasticEnergy()).toBeGreaterThan(MIN_STORED);
          for (const s of weave.sticks) expect(s.dampingRatio).toBe(DEFAULT_STICK.dampingRatio);
        } finally {
          loader.dispose();
          world.dispose();
        }
      },
    );
  });
}
