// #99: the woven bomb with jumbo sticks arms and is still a bomb. It holds above the stability
// readout's predicted friction threshold and goes off well below it, in a cascade that releases
// every stick, stays within its energy budget and settles on the ground. These are the outcomes
// `explosion.test.ts` checks for the standard bomb (which also covers the poke and low-friction
// cases), per the `physics-testing` skill: outcomes, not trajectories.
//
// The cascade is chaotic in its details, so it is checked on #14's five perturbed layouts
// (`WEAVE_PERTURBATION_GROUPS.hold`), and only what held on all 20 of #84's layouts is asserted.
// Measured over those 20 (Windows, Node 24):
// - predicted threshold 0.062–0.064 (sticks μ = 0.4);
// - hold at 1.05× it: stick KE ≤ 2.2e-12 J once the change's transient has passed (0.1 s),
//   stored energy within 3e-5;
// - release at 0.3× it: every stick keeps ≤ 0.01% of its energy, one explosion, peak KE
//   0.366–0.403 of the stored energy (gravity's work 0.012 of it), at rest after 1.04–1.68 s,
//   resting 0.09–0.27 cm high, ≤ 35 cm out;
// - the four outer sticks fly 20.2–28.6 cm. The middle row and column straighten nearly in place:
//   the column moves 4.04–4.07 mm, the row 1.4–10.4 mm (and 1.7 mm on Linux CI for the layout
//   as designed, 2.9 mm here). How far the middle row moves is not something the release
//   guarantees, so it is not bounded; that it straightened is (`RELEASED_SHARE`).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DemoScene } from './demo-scene';
import { GROUND_HALF_SIZE } from './ground';
import { STICK_PRESETS } from './stick-definition';
import { measureFrictionCascade, type CascadeMeasurement } from './testing/woven-bomb-cascade';
import {
  JUMBO_MIN_STORED,
  WEAVE_PERTURBATION_GROUPS,
  WOVEN_BOMB_MAX_ARM_TIME,
} from './testing/woven-bombs';
import { energyToSim } from './units';

const JUMBO = STICK_PRESETS.jumbo;
/** No stick moves faster than this while the bomb holds (measured ≤ 2.2e-12 J). */
const HOLDING_KE = energyToSim(1e-9);
/** Friction for the hold check, as a share of the predicted threshold. */
const HOLD_SHARE = 1.05;
/** Friction for the full release, as a share of the predicted threshold (as for the standard bomb). */
const FULL_RELEASE_SHARE = 0.3;
/** Released: each stick keeps under this share of the energy it held (measured ≤ 1e-4). */
const RELEASED_SHARE = 0.05;
/** A release's peak kinetic energy is at least this share of the stored energy (measured ≥ 0.37). */
const MIN_PEAK_SHARE = 0.1;
/** After the trigger, the sticks must be back at rest within this long, s (measured ≤ 1.7 s). */
const MAX_SETTLE_AFTER = 6;
/** The sticks the release throws (all but the middle row and column) go at least this far, cm. */
const MIN_THROW = 5; // measured ≥ 20.2 cm
/** The middle row and column, which straighten nearly in place. */
const IN_PLACE = new Set(['row-2', 'column-2']);
/** Highest a resting segment may sit, cm: on the ground or on a low pile of sticks (≤ 0.27). */
const MAX_REST_HEIGHT = 1.2;

describe('the jumbo woven bomb in the app', () => {
  let scene: DemoScene;
  let armTime: number;

  beforeAll(() => {
    scene = new DemoScene({ preset: 'basket-weave', stick: JUMBO });
    const loader = scene.weave!;
    for (let i = 0; i < Math.round(WOVEN_BOMB_MAX_ARM_TIME / scene.world.frameDt); i++) {
      if (loader.phase !== 'loading') break;
      scene.world.step();
    }
    armTime = loader.armed ? scene.world.time : Number.POSITIVE_INFINITY;
  }, 120_000);

  afterAll(() => scene?.dispose());

  it('is woven on 7 segments, so each 18 mm crossing fits on one 21.4 mm segment', () => {
    for (const { stick } of scene.sticks) {
      expect(stick.params.segmentCount).toBe(7);
      expect(stick.params.segmentLength).toBeGreaterThan(2 * stick.params.segmentHalfExtents.z);
    }
  });

  it('arms at play damping within the bound, tensioned', () => {
    expect(armTime).toBeLessThan(WOVEN_BOMB_MAX_ARM_TIME);
    expect(scene.weave!.phase).toBe('armed');
    for (const { stick } of scene.sticks) expect(stick.dampingRatio).toBe(JUMBO.dampingRatio);
    expect(scene.sticks.reduce((e, s) => e + s.stick.elasticEnergy(), 0)).toBeGreaterThan(
      JUMBO_MIN_STORED,
    );
  });
});

describe.each(WEAVE_PERTURBATION_GROUPS.hold)(
  'the jumbo woven bomb, $label, friction trigger',
  (perturbation) => {
    let m: CascadeMeasurement;

    beforeAll(() => {
      m = measureFrictionCascade(perturbation, JUMBO, {
        holdShare: HOLD_SHARE,
        holdTime: 1,
        releaseShare: FULL_RELEASE_SHARE,
        maxSettle: MAX_SETTLE_AFTER,
      });
    }, 120_000);

    it('reads a holding threshold below the sticks’ friction', () => {
      expect(m.armedAfter).toBeLessThan(WOVEN_BOMB_MAX_ARM_TIME);
      expect(m.predicted).toBeGreaterThan(0);
      expect(m.predicted).toBeLessThan(JUMBO.staticFriction);
    });

    it(`holds at ${HOLD_SHARE}× the predicted threshold`, () => {
      expect(m.holdPeakKe).toBeLessThan(HOLDING_KE);
      expect(m.holdEnergyRatio).toBeGreaterThan(0.999);
    });

    it(`explodes at ${FULL_RELEASE_SHARE}× it: every stick straightens, within the energy budget`, () => {
      for (const share of m.releasedShare) expect(share).toBeLessThan(RELEASED_SHARE);
      m.names.forEach((name, i) => {
        if (!IN_PLACE.has(name)) expect(m.displacement[i]).toBeGreaterThan(MIN_THROW);
      });
      expect(m.peakKe).toBeLessThanOrEqual(m.stored + m.gravityWork);
      expect(m.peakKe).toBeGreaterThan(MIN_PEAK_SHARE * m.stored);
      expect(m.explosions).toBe(1);
    });

    it('and the sticks come to rest on the ground', () => {
      expect(m.settleTime).toBeLessThan(MAX_SETTLE_AFTER);
      expect(m.maxRestHeight).toBeLessThan(MAX_REST_HEIGHT);
      expect(m.minRestHeight).toBeGreaterThan(0);
      expect(m.maxReach).toBeLessThan(GROUND_HALF_SIZE);
    });
  },
);
