// A user-placed press layout (#35, story #2's "or user-placed"): an asymmetric three-point bend
// of the standard stick bends as beam theory says, holds, and releases within the energy bound.
import { afterEach, describe, expect, it } from 'vitest';
import { DemoScene } from './demo-scene';
import { pressLayoutErrors, type PressLayout } from './press-layout';
import { DEFAULT_STICK, createStickDefinition } from './stick-definition';
import { relativeError, stepFor } from './testing/helpers';
import { centrelineHeightAt, maxDisplacement } from './testing/stick-fixtures';
import { DEFAULT_PRESS_RAMP_TIME } from './press-points';
import { lengthFromSim } from './units';

// As press-points.test.ts: 10% catches a joint stiffness off by 2×. The press here falls between
// joints, where the point-load formulas assume a continuous beam. Measured: press force −4%
// (17.4 N vs 18.1 N), supports −4%, stored energy −9% (28.7 vs 31.7 mJ). Deterministic, so the
// energy's small margin is not a flake risk.
const BEAM_THEORY_TOLERANCE = 0.1;
// ADR 001: release overshoot from position correction, ≤ 1.05× stored energy.
const RELEASE_ENERGY_MARGIN = 1.05;
// physics-testing: a "stays stable" test runs ≥ 5 s.
const HOLD_SECONDS = 5;
// Held means still: kinetic energy a millionth of the stored, segments within 50 µm (a seventieth
// of the press depth) of the settled pose. Measured without friction, where only the guide (#55)
// holds the stick: KE 1.5e-11 of the stored, 17 µm.
const HELD_KE_RATIO = 1e-6;
const HELD_DISPLACEMENT_CM = 5e-3;
const SLOW_TEST = { timeout: 90_000 };

/**
 * Supports 95 mm apart, off centre (−45 and +50 mm), and a 3.5 mm press 15 mm right of the
 * centre: a = 60 mm and b = 35 mm from them. Its depth cap is 7 mm (`maxPressDepth`).
 */
const ASYMMETRIC: PressLayout = [
  { name: 'Left support', x: -4.5, side: 'below', depth: 0 },
  { name: 'Right support', x: 5, side: 'below', depth: 0 },
  { name: 'Press', x: 1.5, side: 'above', depth: 0.35 },
];
const A = lengthFromSim(1.5 - -4.5); // m
const B = lengthFromSim(5 - 1.5);
const SPAN = A + B;

const scenes: DemoScene[] = [];
afterEach(() => {
  for (const scene of scenes.splice(0)) scene.dispose();
});

function heldAsymmetricBend(stick = DEFAULT_STICK) {
  expect(pressLayoutErrors(ASYMMETRIC, stick)).toEqual([]);
  const scene = new DemoScene({ preset: 'three-point-bend', stick, pressLayout: ASYMMETRIC });
  scenes.push(scene);
  stepFor(scene.world, DEFAULT_PRESS_RAMP_TIME + 0.6);
  return { scene, stick: scene.sticks[0]!.stick, press: scene.pressPoints! };
}

describe('a user-placed asymmetric three-point bend', () => {
  it('refuses a layout that cannot bend the stick', () => {
    expect(
      () => new DemoScene({ preset: 'three-point-bend', pressLayout: ASYMMETRIC.slice(0, 2) }),
    ).toThrow(/Invalid press layout: A layout needs 3 to 9 press points/);
    // Other scenes ignore it.
    const drop = new DemoScene({ pressLayout: ASYMMETRIC.slice(0, 2) });
    scenes.push(drop);
    expect(drop.pressPoints).toBeUndefined();
  });

  it('bends as beam theory says, with lever-rule support forces', SLOW_TEST, () => {
    const { stick, press } = heldAsymmetricBend();
    const EI = stick.params.si.bendingStiffness; // N·m²
    const poses = stick.segmentPoses();
    const l = stick.params.segmentLength;
    // Deflection under the press relative to the line through the supports.
    const yL = centrelineHeightAt(poses, l, -4.5);
    const yR = centrelineHeightAt(poses, l, 5);
    const line = yL + ((yR - yL) * A) / SPAN;
    const delta = lengthFromSim(line - centrelineHeightAt(poses, l, 1.5)); // m
    expect(relativeError(delta, lengthFromSim(0.35))).toBeLessThan(BEAM_THEORY_TOLERANCE);

    // Off-centre point load: δ = F·a²·b²/(3·EI·L), supports take F·b/L and F·a/L.
    const force = (3 * EI * SPAN * delta) / (A ** 2 * B ** 2); // N
    const [left, right, centre] = press.list();
    expect([left, right, centre].every((p) => p!.touching && p!.rampProgress === 1)).toBe(true);
    expect(relativeError(centre!.forceN, force)).toBeLessThan(BEAM_THEORY_TOLERANCE);
    expect(relativeError(left!.forceN, (force * B) / SPAN)).toBeLessThan(BEAM_THEORY_TOLERANCE);
    expect(relativeError(right!.forceN, (force * A) / SPAN)).toBeLessThan(BEAM_THEORY_TOLERANCE);
    // The nearer support carries more: the layout really is asymmetric.
    expect(right!.forceN).toBeGreaterThan(1.5 * left!.forceN);

    // Stored energy ½·F·δ (sim energy unit 1e-4 J).
    const storedTheory = 0.5 * force * delta * 1e4;
    expect(relativeError(stick.elasticEnergy(), storedTheory)).toBeLessThan(BEAM_THEORY_TOLERANCE);
  });

  it.each([
    ['birch (μ 0.4)', DEFAULT_STICK],
    // The guide on the press (#55) is all that keeps a frictionless stick from twisting off.
    ['frictionless', createStickDefinition({ staticFriction: 0, kineticFriction: 0 })],
  ])(
    '%s: holds for 5 s, then launches when the press is removed, within the energy bound',
    SLOW_TEST,
    (_, definition) => {
      const { scene, stick, press } = heldAsymmetricBend(definition);
      const settled = stick.segmentPoses();
      const stored = stick.elasticEnergy();
      let worstKe = 0;
      const frames = Math.round(HOLD_SECONDS / scene.world.frameDt);
      for (let i = 0; i < frames; i++) {
        scene.world.step();
        worstKe = Math.max(worstKe, stick.kineticEnergy('solver'));
      }
      expect(worstKe / stored).toBeLessThan(HELD_KE_RATIO);
      expect(maxDisplacement(stick.segmentPoses(), settled)).toBeLessThan(HELD_DISPLACEMENT_CM);
      expect(relativeError(stick.elasticEnergy(), stored)).toBeLessThan(0.01);

      const heldY = stick.centerOfMass().y;
      expect(press.remove('Press')).toBe(true);
      let peakKe = 0;
      let peakY = heldY;
      const flight = Math.round(0.5 / scene.world.frameDt);
      for (let i = 0; i < flight; i++) {
        scene.world.step();
        peakKe = Math.max(peakKe, stick.kineticEnergy());
        peakY = Math.max(peakY, stick.centerOfMass().y);
      }
      // A real launch (measured: peak KE 30% of the stored energy, rising 60 cm) that cannot
      // have made energy.
      expect(peakKe).toBeGreaterThan(0.2 * stored);
      expect(peakKe).toBeLessThanOrEqual(RELEASE_ENERGY_MARGIN * stored);
      expect(peakY - heldY).toBeGreaterThan(10);
    },
  );
});
