// #99: the app's woven bomb (`DemoScene` 'basket-weave') with jumbo sticks arms and is still a bomb:
// it holds above the stability readout's predicted friction threshold and goes off well below it,
// in a cascade that releases every stick, stays within its energy budget and settles on the
// ground. The same outcomes `explosion.test.ts` checks for the standard bomb (it has the poke and
// low-friction cases), per the `physics-testing` skill: outcomes, not trajectories.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readContacts, summarizeFriction } from './contact-forces';
import { DemoScene } from './demo-scene';
import { totalKineticEnergy } from './energy';
import { EquilibriumDetector } from './equilibrium';
import { ExplosionDetector } from './explosion';
import { GROUND_HALF_SIZE } from './ground';
import { STICK_PRESETS } from './stick-definition';
import { WOVEN_BOMB_MAX_ARM_TIME, JUMBO_MIN_STORED } from './testing/woven-bombs';
import { energyToSim } from './units';
import type { WorldSnapshot } from './world';

const JUMBO = STICK_PRESETS.jumbo;
/** No stick moves faster than this while the bomb holds (resting KE ≈ 1e-14 J). */
const HOLDING_KE = energyToSim(1e-9);
/** How long after a friction change the hold check starts, s. */
const TRANSIENT = 0.1;
/** Friction for the full release, as a share of the predicted threshold (as for the standard bomb). */
const FULL_RELEASE_SHARE = 0.3;
/** Released: each stick keeps under this share of the energy it held. */
const RELEASED_SHARE = 0.05;
/** A release's peak kinetic energy is at least this share of the stored energy (measured 39%). */
const MIN_PEAK_SHARE = 0.1;
/** After the trigger, the sticks must be back at rest within this long, s (measured 1.6 s). */
const MAX_SETTLE_AFTER = 6;
/**
 * Every stick must move at least this far, cm (its farthest segment). Measured: the middle row
 * and column straighten nearly in place (2.9 and 4.1 mm); the other four go 22–27 cm.
 */
const MIN_DISPLACEMENT = 0.2;
/** Highest a resting segment may sit, cm: on the ground or on a low pile of sticks. */
const MAX_REST_HEIGHT = 1.2;

let scene: DemoScene;
let armed: WorldSnapshot;
let armTime: number;

const sticks = () => scene.sticks.map((s) => s.stick);
const segments = () => sticks().flatMap((s) => s.segments);
const elastic = () => sticks().reduce((sum, s) => sum + s.elasticEnergy(), 0);
const kinetic = () => totalKineticEnergy(segments());
const potential = () =>
  sticks().reduce(
    (sum, s) =>
      sum + s.segments.reduce((e, b) => e + s.params.segmentMass * 981 * b.position().y, 0),
    0,
  );

function restoreArmed(): void {
  scene.world.restoreState(armed);
  scene.friction.setGlobal(undefined);
}

beforeAll(() => {
  scene = new DemoScene({ preset: 'basket-weave', stick: JUMBO });
  const loader = scene.weave!;
  for (let i = 0; i < Math.round(WOVEN_BOMB_MAX_ARM_TIME / scene.world.frameDt); i++) {
    if (loader.phase !== 'loading') break;
    scene.world.step();
  }
  armTime = loader.armed ? scene.world.time : Number.POSITIVE_INFINITY;
  armed = scene.world.saveState();
}, 120_000);

afterAll(() => scene?.dispose());

describe('the jumbo woven bomb in the app', () => {
  it('is woven on 7 segments, so each 18 mm crossing fits on one 21.4 mm segment', () => {
    for (const s of sticks()) {
      expect(s.params.segmentCount).toBe(7);
      expect(s.params.segmentLength).toBeGreaterThan(2 * s.params.segmentHalfExtents.z);
    }
  });

  it('arms at play damping within the bound, tensioned', () => {
    expect(armTime).toBeLessThan(WOVEN_BOMB_MAX_ARM_TIME);
    expect(scene.weave!.phase).toBe('armed');
    for (const s of sticks()) expect(s.dampingRatio).toBe(JUMBO.dampingRatio);
    expect(elastic()).toBeGreaterThan(JUMBO_MIN_STORED);
  });
});

describe('the jumbo woven bomb, friction trigger', () => {
  let predicted: number;

  beforeAll(() => {
    restoreArmed();
    scene.world.step();
    predicted = summarizeFriction(readContacts(scene.world)).holdingFriction;
  });

  it('reads a holding threshold below the sticks’ friction', () => {
    expect(predicted).toBeGreaterThan(0);
    expect(predicted).toBeLessThan(JUMBO.staticFriction);
  });

  it('holds just above the predicted threshold', () => {
    restoreArmed();
    scene.friction.setGlobal(1.05 * predicted);
    const before = elastic();
    let peak = 0;
    for (let i = 0; i < Math.round(1 / scene.world.frameDt); i++) {
      scene.world.step();
      // The first frames carry the friction change's transient (≤ 1.3e-9 J measured at 1.05×,
      // gone within 0.1 s; at 1.5× and untouched the peak is ≈ 1e-14 J).
      if (i * scene.world.frameDt >= TRANSIENT) {
        peak = Math.max(peak, ...sticks().map((s) => s.kineticEnergy()));
      }
    }
    expect(peak).toBeLessThan(HOLDING_KE); // measured 5.6e-11 J
    expect(elastic() / before).toBeGreaterThan(0.999); // keeps its energy: measured unchanged
  });

  it(
    `explodes at ${FULL_RELEASE_SHARE}× it, in a cascade that settles on the ground`,
    { timeout: 120_000 },
    () => {
      restoreArmed();
      const world = scene.world;
      const detector = new ExplosionDetector();
      for (let i = 0; i < 5; i++) {
        world.step();
        detector.update(kinetic(), elastic());
      }
      expect(detector.armed).toBe(true);
      const stored = elastic() + kinetic();
      const storedPerStick = sticks().map((s) => s.elasticEnergy());
      const start = sticks().map((s) => s.segmentPoses().map((p) => p.position));
      const potential0 = potential();
      scene.friction.setGlobal(FULL_RELEASE_SHARE * predicted);
      const rest = new EquilibriumDetector(segments());
      let peakKe = 0;
      let gravityWork = 0;
      let settleTime = Number.POSITIVE_INFINITY;
      const t0 = world.time;
      for (let i = 0; i < Math.round(MAX_SETTLE_AFTER / world.frameDt); i++) {
        world.step();
        const ke = kinetic();
        peakKe = Math.max(peakKe, ke);
        gravityWork = Math.max(gravityWork, potential0 - potential());
        detector.update(ke, elastic());
        if (rest.update(world.time).settled) {
          settleTime = world.time - t0;
          break;
        }
      }
      sticks().forEach((s, i) => {
        expect(s.elasticEnergy() / storedPerStick[i]!).toBeLessThan(RELEASED_SHARE);
        const moved = Math.max(
          ...s.segmentPoses().map((p, k) => {
            const q = start[i]![k]!;
            return Math.hypot(p.position.x - q.x, p.position.y - q.y, p.position.z - q.z);
          }),
        );
        expect(moved).toBeGreaterThan(MIN_DISPLACEMENT);
      });
      expect(peakKe).toBeLessThanOrEqual(stored + gravityWork);
      expect(peakKe).toBeGreaterThan(MIN_PEAK_SHARE * stored);
      expect(detector.explosions).toBe(1);
      expect(settleTime).toBeLessThan(MAX_SETTLE_AFTER);
      const heights = segments().map((b) => b.position().y);
      expect(Math.max(...heights)).toBeLessThan(MAX_REST_HEIGHT);
      expect(Math.min(...heights)).toBeGreaterThan(0);
      const reach = Math.max(
        ...segments().map((b) => Math.max(Math.abs(b.position().x), Math.abs(b.position().z))),
      );
      expect(reach).toBeLessThan(GROUND_HALF_SIZE);
    },
  );
});
