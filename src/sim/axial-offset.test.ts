// The segmented stick held off centre in the three-point bend (#70). A continuous beam is neutral
// along its axis there; the chain is not, because its joint springs see the bending moment only
// at the joints. Shifting the stick slides the joints under the moment triangle, so the stored
// energy at a fixed press depth peaks when the stick is centred. These tests pin the size of the
// effect, its cause (a closed form with no contact geometry predicts it), and the friction the
// model needs to hold an off-centre stick: about 0.28 × the largest joint angle of the centred
// bend, far below wood's μ ≈ 0.4. See docs/plans/2026-11-29-issue-070-axial-instability.md.
//
// These tests pin the defect as it is. A model change that removes it (more segments, a different
// bending model) is expected to fail the first two; then update the bound in ADR 001, the
// stick-physics-domain skill and this file together.
import { afterEach, describe, expect, it } from 'vitest';
import { threePointBendFor } from './demo-scene';
import { vec3 } from './math';
import { DEFAULT_PRESS_RAMP_TIME, PressPoints } from './press-points';
import { createStick, type SegmentedStick } from './stick-body';
import { createStickDefinition, type StickDefinition } from './stick-definition';
import { stepFor } from './testing/helpers';
import { energyFromSim, lengthFromSim } from './units';
import { PhysicsWorld } from './world';

// Height of the straight stick, as in THREE_POINT_BEND, cm.
const HEIGHT = 10;
// Ramp, then hold, as in press-points.test.ts.
const HOLD_TIME = DEFAULT_PRESS_RAMP_TIME + 0.6;
// Sim vs. closed form, in percentage points of E(0): measured ≤ 0.11 (N = 13 at 4.5 mm). A model
// that missed the mechanism (or a neutral stick) would be off by the whole 2–4%.
const PREDICTION_TOLERANCE_PP = 0.3;
// The documented rule: the friction needed, |dE/du| / ΣN, is at most this × the centred bend's
// largest joint angle. The closed form gives 0.27–0.28 for every preset and N over a whole
// segment of load positions (demand = δ·|C′(u)| / (4·C)); measured 0.23 (0.0147 / 0.065).
const AXIAL_DEMAND_PER_JOINT_ANGLE = 0.3;
// Wood on wood (stick-physics-domain skill). The demand must stay an order of magnitude below it.
const WOOD_ON_WOOD_MU = 0.4;
// μ_eff for the hold checks, above the 0.018 the closed form predicts for the standard bend.
const HOLD_MU = 0.03;
// μ_eff below the 0.018 bound: the 6 mm stick slides out (measured: thrown off its supports).
const SLIP_MU = 0.008;
// A stick that slides out moves this far or loses a contact, cm (1 mm).
const SLIP_DISTANCE = 0.1;
// Solver KE / stored energy for "at rest", as in bend-limits.test.ts. Measured ≤ 1.3e-13.
const AT_REST = 1e-6;
// "Stays stable" checks run at least 5 s (physics-testing skill).
const STABLE_TIME = 5;
// Drift allowed after the ramp, at any frame, cm (1 µm). Measured 0 µm at μ_eff ≥ 0.016; below
// the bound the stick slides millimetres or is thrown off its supports.
const DRIFT_TOLERANCE = 1e-4;
// How far the ramp may push the stick from where it was placed, cm (0.5 mm). Measured ≤ 0.34 mm.
const RAMP_SHIFT_TOLERANCE = 0.05;
// Each hold steps 1–6 s at 3840 Hz.
const SLOW_TEST = { timeout: 120_000 };

const worlds: PhysicsWorld[] = [];
const presses: PressPoints[] = [];
afterEach(() => {
  for (const press of presses.splice(0)) press.dispose();
  for (const world of worlds.splice(0)) world.dispose();
});

interface Hold {
  readonly stick: SegmentedStick;
  readonly press: PressPoints;
  readonly world: PhysicsWorld;
}

/**
 * The standard bend's press points (no guide) on `def` built `u` cm along its axis from their
 * centre, ramped in and held.
 */
function holdOffCentre(def: StickDefinition, u: number, segmentCount?: number): Hold {
  // The press points' frame is centred on them, not on the stick, so `forceN` fits the moments
  // with each support u off (≈ 5% per support at 6 mm). Their sum, all these tests use, is
  // within 0.1%.
  const world = new PhysicsWorld();
  worlds.push(world);
  const stick = createStick(world, def, {
    position: vec3(u, HEIGHT, 0),
    ...(segmentCount !== undefined && { sim: { segmentCount } }),
  });
  const specs = threePointBendFor(def).map((spec) => ({ ...spec, guide: false }));
  const press = new PressPoints(world, stick, { position: vec3(0, HEIGHT, 0) }, specs);
  presses.push(press);
  stepFor(world, HOLD_TIME);
  return { stick, press, world };
}

/**
 * E(u)/E(0) − 1 for a displacement-controlled three-point bend on a chain of `n` rigid segments
 * with joint springs: E = δ²/(2·Σ mⱼ²/k), mⱼ = ½·max(0, a − |xⱼ|) the moment at joint j from a
 * unit centre load, xⱼ its distance from the press. Nothing about the contacts enters it.
 */
function predictedEnergyChange(length: number, n: number, halfSpan: number, u: number): number {
  const compliance = (shift: number) => {
    let sum = 0;
    for (let j = 1; j < n; j++) {
      const m = 0.5 * Math.max(0, halfSpan - Math.abs(-length / 2 + (j * length) / n + shift));
      sum += m * m;
    }
    return sum;
  };
  return compliance(0) / compliance(u) - 1;
}

const STANDARD = createStickDefinition({});

/** The standard stick, with a μ whose contact with the press points (μ = 0.4) is `muEff`. */
function withPressFriction(muEff: number): StickDefinition {
  const mu = muEff ** 2 / 0.4; // Jolt combines √(μ₁·μ₂)
  return createStickDefinition({ staticFriction: mu, kineticFriction: mu });
}
const [, RIGHT_SUPPORT] = threePointBendFor(STANDARD);
const HALF_SPAN = RIGHT_SUPPORT!.x;

describe('the segmented stick held off centre in the three-point bend (#70)', () => {
  it('stores what sampling the moment at the joints predicts', SLOW_TEST, () => {
    const cases = [
      { n: 9, offsets: [0.3, 0.45, 0.6] }, // the default: falls 1.1%, 2.4%, 4.2%
      { n: 13, offsets: [0.6] }, // recovers once a joint has passed the press (−0.9%)
    ];
    for (const { n, offsets } of cases) {
      const centred = holdOffCentre(STANDARD, 0, n).stick;
      expect(centred.segments).toHaveLength(n);
      const e0 = centred.elasticEnergy();
      const length = centred.params.length;
      for (const u of offsets) {
        const measured = holdOffCentre(STANDARD, u, n).stick.elasticEnergy() / e0 - 1;
        const predicted = predictedEnergyChange(length, n, HALF_SPAN, u);
        expect(Math.abs(measured - predicted) * 100, `N = ${n}, u = ${u} cm`).toBeLessThan(
          PREDICTION_TOLERANCE_PP,
        );
      }
    }
  });

  it('needs friction of under 0.3 × its largest joint angle', SLOW_TEST, () => {
    // The steepest stretch of the default stick's curve that keeps both supports well on it.
    const centred = holdOffCentre(STANDARD, 0).stick;
    const thetaMax = Math.max(...centred.jointAngles().map(Math.abs));
    const [u1, u2] = [0.45, 0.6];
    const a = holdOffCentre(STANDARD, u1);
    const b = holdOffCentre(STANDARD, u2);
    const axialForce =
      energyFromSim(a.stick.elasticEnergy() - b.stick.elasticEnergy()) / lengthFromSim(u2 - u1); // N
    const normal = (h: Hold) => h.press.list().reduce((sum, p) => sum + p.forceN, 0);
    const demand = axialForce / ((normal(a) + normal(b)) / 2);

    expect(demand).toBeGreaterThan(0); // the stick is pushed away from the centre
    expect(demand).toBeLessThan(AXIAL_DEMAND_PER_JOINT_ANGLE * thetaMax);
    // So wood on wood holds it with an order of magnitude to spare.
    expect(demand).toBeLessThan(WOOD_ON_WOOD_MU / 10);
  });

  it.each([0.45, 0.6])(
    `holds a stick %s cm off centre at μ = ${HOLD_MU}, above that bound`,
    { timeout: SLOW_TEST.timeout },
    (u) => {
      const { stick, press, world } = holdOffCentre(withPressFriction(HOLD_MU), u);
      const afterRamp = stick.centerOfMass().x;
      expect(Math.abs(afterRamp - u)).toBeLessThan(RAMP_SHIFT_TOLERANCE);

      let drift = 0;
      let restRatio = 0;
      const frames = Math.round(STABLE_TIME / world.frameDt);
      for (let i = 0; i < frames; i++) {
        world.step();
        drift = Math.max(drift, Math.abs(stick.centerOfMass().x - afterRamp));
        restRatio = Math.max(restRatio, stick.kineticEnergy('solver') / stick.elasticEnergy());
      }
      expect(press.list().every((p) => p.touching)).toBe(true);
      expect(drift).toBeLessThan(DRIFT_TOLERANCE);
      expect(restRatio).toBeLessThan(AT_REST);
    },
  );

  it(`slides out 6 mm off centre at μ = ${SLIP_MU}, below that bound`, SLOW_TEST, () => {
    // The control for the hold checks: the effect is real in the sim, not only in the closed form.
    const u = 0.6;
    const { stick, press, world } = holdOffCentre(withPressFriction(SLIP_MU), u);
    stepFor(world, 1);
    const moved = Math.abs(stick.centerOfMass().x - u);
    const touching = press.list().every((p) => p.touching);
    expect(moved > SLIP_DISTANCE || !touching).toBe(true);
  });
});
