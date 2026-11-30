import { describe, expect, it } from 'vitest';
import {
  BIRCH_MATERIAL,
  STICK_LIMITS,
  STICK_PRESETS,
  createStickDefinition,
  type StickDefinition,
} from './stick-definition';
import {
  MAX_JOINT_FREQUENCY,
  MAX_SEGMENT_COUNT,
  MIN_DEFAULT_SEGMENT_COUNT,
  MIN_TWIST_SEGMENT_COUNT,
  SEGMENT_BEND_AXIS,
  SEGMENT_LONG_AXIS,
  STICK_SIM_TUNING,
  bendInertiaScaleFor,
  jointDampingFor,
  jointFrequency,
  mapStickToSim,
  maxThicknessFor,
  simTuningFor,
  stickSimulationErrors,
} from './stick-mapping';
import { relativeError } from './testing/helpers';
import {
  angularDampingFromSim,
  angularStiffnessFromSim,
  inertiaFromSim,
  lengthFromSim,
} from './units';

const EXACT = 1e-12; // closed forms computed exactly; only rounding error remains
// Hand-computed reference values below are quoted to 4–5 significant figures.
const HAND_CALC = 1e-4;

const standard = STICK_PRESETS.standard;

describe('mapStickToSim, standard stick at the ADR 001 defaults', () => {
  const p = mapStickToSim(standard);

  it('bends about local z (the width) and runs along local x', () => {
    expect(SEGMENT_BEND_AXIS).toEqual({ x: 0, y: 0, z: 1 });
    expect(SEGMENT_LONG_AXIS).toEqual({ x: 1, y: 0, z: 0 });
  });

  it('defaults the birch damping ratio to the play value', () => {
    expect(BIRCH_MATERIAL.dampingRatio).toBe(STICK_SIM_TUNING.playDampingRatio);
  });

  it('uses N = 9 segments, × 10 bend inertia and the definition ζ', () => {
    expect(STICK_SIM_TUNING).toMatchObject({
      segmentCount: 9,
      largeSceneSegmentCount: 7,
      bendInertiaScale: 10,
    });
    expect(p.segmentCount).toBe(9);
    expect(p.jointCount).toBe(8);
    expect(p.bendInertiaScale).toBe(10);
    expect(p.dampingRatio).toBe(0.05);
  });

  it('gives 1.267 cm box segments of 2 × 10 mm cross-section, in sim units (cm)', () => {
    expect(p.length).toBeCloseTo(11.4, 12);
    expect(p.segmentLength).toBeCloseTo(11.4 / 9, 12);
    expect(p.segmentHalfExtents.x).toBeCloseTo(11.4 / 18, 12);
    expect(p.segmentHalfExtents.y).toBeCloseTo(0.1, 12);
    expect(p.segmentHalfExtents.z).toBeCloseTo(0.5, 12);
    expect(p.endRadius).toBeCloseTo(0.5, 12);
  });

  it('splits the stick mass evenly over the segments (kg, unscaled)', () => {
    expect(relativeError(p.segmentMass * p.segmentCount, p.si.mass)).toBeLessThan(EXACT);
    expect(p.segmentMass * 1000).toBeCloseTo(0.1647, 4); // g
  });

  it('has a bend-axis segment inertia of ≈ 2.3e-9 kg·m², scaled × 10 on z only', () => {
    const phys = p.segmentInertiaPhysical;
    // m(ℓ² + t²)/12 = 1.6467e-4 kg × (1.6044e-4 + 4e-6) m² / 12; ADR 001: "about 2e-9 kg·m²"
    expect(relativeError(inertiaFromSim(phys.z), 2.2565e-9)).toBeLessThan(HAND_CALC);
    expect(p.segmentInertia.x).toBe(phys.x);
    expect(p.segmentInertia.y).toBe(phys.y);
    expect(relativeError(p.segmentInertia.z, phys.z * 10)).toBeLessThan(EXACT);
  });

  it('matches the solid-box inertia formulas', () => {
    const m = p.si.mass / 9;
    const l = p.si.length / 9;
    const { thickness: t, width: w } = p.si;
    const phys = p.segmentInertiaPhysical;
    expect(relativeError(inertiaFromSim(phys.x), (m * (t * t + w * w)) / 12)).toBeLessThan(EXACT);
    expect(relativeError(inertiaFromSim(phys.y), (m * (l * l + w * w)) / 12)).toBeLessThan(EXACT);
    expect(relativeError(inertiaFromSim(phys.z), (m * (l * l + t * t)) / 12)).toBeLessThan(EXACT);
  });

  it('gives each hinge k = EI/ℓ ≈ 6.32 N·m/rad (× 1e4 in sim units)', () => {
    const kSI = p.si.bendingStiffness / (p.si.length / 9);
    expect(relativeError(angularStiffnessFromSim(p.jointStiffness), kSI)).toBeLessThan(EXACT);
    expect(p.jointStiffness).toBeCloseTo(63158, 0);
  });

  it('gives each hinge c = ζ·2·√(k·I_eff), I_eff = ½ scaled bend inertia (sim units)', () => {
    const expected = 0.05 * 2 * Math.sqrt(p.jointStiffness * (p.segmentInertia.z / 2));
    expect(relativeError(p.jointDamping, expected)).toBeLessThan(EXACT);
    // Independent SI hand calculation: k = 6.3158 N·m/rad, I_eff = ½ × 10 × 2.2565e-9 kg·m²,
    // c = 0.05 × 2 × √(6.3158 × 1.12825e-8) = 2.6694e-5 N·m·s/rad.
    expect(relativeError(angularDampingFromSim(p.jointDamping), 2.6694e-5)).toBeLessThan(HAND_CALC);
  });

  it('maps the static friction coefficient and restitution to the Jolt body', () => {
    expect(p.friction).toBe(standard.staticFriction);
    expect(p.restitution).toBe(standard.restitution);
  });

  it('returns frozen values', () => {
    expect(Object.isFrozen(p)).toBe(true);
    expect(Object.isFrozen(p.segmentInertia)).toBe(true);
    expect(Object.isFrozen(p.segmentInertiaPhysical)).toBe(true);
    expect(Object.isFrozen(p.segmentHalfExtents)).toBe(true);
    expect(Object.isFrozen(p.si)).toBe(true);
  });
});

describe('mapStickToSim, model consistency', () => {
  it.each(Object.entries(STICK_PRESETS))(
    '%s: N − 1 series joints of EI/ℓ give the beam end slope under a uniform moment',
    (_, def) => {
      // A uniform moment M bends a beam by θ = M·L/EI end to end. The chain concentrates
      // it in N − 1 joints, so its total rotation is (N − 1)·M/k = (N − 1)/N · M·L/EI: the
      // discretization error is exactly 1/N, a property of the mapping (not a tolerance).
      const p = mapStickToSim(def);
      const M = 0.01; // N·m
      const chainRotation = (p.jointCount * M) / angularStiffnessFromSim(p.jointStiffness);
      const beamRotation = (M * p.si.length) / p.si.bendingStiffness;
      expect(chainRotation / beamRotation).toBeCloseTo((p.segmentCount - 1) / p.segmentCount, 12);
    },
  );

  it('keeps the segments the same total length and mass for any N', () => {
    for (const n of [2, 5, 7, 9, 17]) {
      const p = mapStickToSim(standard, { segmentCount: n });
      expect(lengthFromSim(p.segmentLength * n)).toBeCloseTo(0.114, 14);
      expect(relativeError(p.segmentMass * n, p.si.mass)).toBeLessThan(EXACT);
      expect(p.jointCount).toBe(n - 1);
    }
  });

  it('stiffens each joint in proportion to N (k = EI·N/L)', () => {
    const k9 = mapStickToSim(standard).jointStiffness;
    const k7 = mapStickToSim(standard, { segmentCount: STICK_SIM_TUNING.largeSceneSegmentCount });
    expect(k7.jointStiffness / k9).toBeCloseTo(7 / 9, 12);
  });

  it('scales joint stiffness with E and keeps mass independent of E', () => {
    const soft = mapStickToSim(createStickDefinition({ youngsModulusGPa: 6 }));
    const base = mapStickToSim(standard);
    expect(soft.jointStiffness / base.jointStiffness).toBeCloseTo(0.5, 12);
    expect(soft.segmentMass).toBe(base.segmentMass);
  });
});

describe('mapStickToSim options', () => {
  it('overrides ζ (e.g. for settling) and scales the damping linearly', () => {
    const play = mapStickToSim(standard);
    const settle = mapStickToSim(standard, { dampingRatio: STICK_SIM_TUNING.settlingDampingRatio });
    expect(settle.dampingRatio).toBe(0.5);
    expect(settle.jointDamping / play.jointDamping).toBeCloseTo(10, 12);
    expect(mapStickToSim(standard, { dampingRatio: 0 }).jointDamping).toBe(0);
  });

  it('keeps bend inertia physical with a scale of 1, and leaves k and mass alone', () => {
    const unscaled = mapStickToSim(standard, { bendInertiaScale: 1 });
    const scaled = mapStickToSim(standard);
    expect(unscaled.segmentInertia).toEqual(unscaled.segmentInertiaPhysical);
    expect(unscaled.jointStiffness).toBe(scaled.jointStiffness);
    expect(unscaled.segmentMass).toBe(scaled.segmentMass);
    expect(scaled.jointDamping / unscaled.jointDamping).toBeCloseTo(Math.sqrt(10), 12);
  });

  it.each([
    [{ segmentCount: 1 }, 'segmentCount'],
    [{ segmentCount: 8.5 }, 'segmentCount'],
    [{ bendInertiaScale: 0.5 }, 'bendInertiaScale'],
    [{ bendInertiaScale: Number.NaN }, 'bendInertiaScale'],
    [{ dampingRatio: -0.1 }, 'dampingRatio'],
    [{ dampingRatio: 11 }, 'dampingRatio'],
    [{ segmentCount: MAX_SEGMENT_COUNT + 1 }, 'segmentCount'],
  ])('rejects %o', (options, field) => {
    expect(() => mapStickToSim(standard, options)).toThrow(new RegExp(field));
  });

  it('rejects an invalid definition', () => {
    expect(() => mapStickToSim({ ...standard, thicknessMm: 0 })).toThrow(RangeError);
  });

  it('splits the mini stick into 7 segments of L/7', () => {
    const p = mapStickToSim(STICK_PRESETS.mini, { segmentCount: 7 });
    expect(lengthFromSim(p.segmentLength)).toBeCloseTo(0.065 / 7, 15);
  });
});

describe('simTuningFor: per-stick segment count and inertia scale (ADR 002)', () => {
  /** ω² = E·t² / (s·ρ·ℓ²·(ℓ² + t²)) for a box segment, rad/s: an independent closed form. */
  const closedFormFrequency = (lengthMm: number, thicknessMm: number, n: number, s: number) => {
    const l = lengthMm / 1000 / n;
    const t = thicknessMm / 1000;
    return Math.sqrt((12e9 * t * t) / (s * 650 * l * l * (l * l + t * t)));
  };

  it('takes ω_max from the standard stick at N = 9 × 10, ≈ 1.67e4 rad/s', () => {
    expect(relativeError(MAX_JOINT_FREQUENCY, closedFormFrequency(114, 2, 9, 10))).toBeLessThan(
      1e-9,
    );
    expect(MAX_JOINT_FREQUENCY).toBeCloseTo(16730, -1);
  });

  it('is a bend frequency, the same for twisting joints (ADR 005)', () => {
    // The ceiling and the tuning rule map with hinges; a twisting joint's bend spring and
    // bend-axis inertia are the same, so the rule holds for both joint models.
    for (const def of Object.values(STICK_PRESETS)) {
      const { segmentCount, bendInertiaScale } = simTuningFor(def);
      const hinge = mapStickToSim(def, { segmentCount, bendInertiaScale, torsion: false });
      const twist = mapStickToSim(def, { segmentCount, bendInertiaScale, torsion: true });
      expect(jointFrequency(twist)).toBe(jointFrequency(hinge));
      // The twist spring has its own mode; the long-axis inertia scale keeps it under the ceiling.
      const twistFrequency = Math.sqrt(twist.twistStiffness / twist.segmentInertia.x);
      expect(twistFrequency).toBeLessThanOrEqual(MAX_JOINT_FREQUENCY * (1 + 1e-12));
    }
    const standard = { segmentCount: 9, bendInertiaScale: 10, torsion: true };
    expect(jointFrequency(mapStickToSim(STICK_PRESETS.standard, standard))).toBe(
      MAX_JOINT_FREQUENCY,
    );
  });

  it('computes ω = √(k/I_z) from the mapping output (solver inertia)', () => {
    const p = mapStickToSim(STICK_PRESETS.jumbo, { segmentCount: 9, bendInertiaScale: 10 });
    expect(jointFrequency(p)).toBe(Math.sqrt(p.jointStiffness / p.segmentInertia.z));
    expect(relativeError(jointFrequency(p), closedFormFrequency(150, 1.8, 9, 10))).toBeLessThan(
      1e-9,
    );
  });

  it('keeps the standard and jumbo sticks at ADR 001 defaults: N = 9, × 10', () => {
    for (const def of [STICK_PRESETS.standard, STICK_PRESETS.jumbo]) {
      expect(simTuningFor(def)).toEqual({
        segmentCount: STICK_SIM_TUNING.segmentCount,
        bendInertiaScale: STICK_SIM_TUNING.bendInertiaScale,
      });
    }
    // Jumbo's joints run at about half the limit (the issue's estimate).
    const jumbo = mapStickToSim(STICK_PRESETS.jumbo);
    expect(jointFrequency(jumbo) / MAX_JOINT_FREQUENCY).toBeCloseTo(0.52, 2);
  });

  it('gives the mini stick N = 7 with inertia × 19.45, because N = 9 would need × ≈ 52', () => {
    const mini = STICK_PRESETS.mini;
    // At the old default its joints are 2.3× too fast (the issue's estimate).
    const old = mapStickToSim(mini, { segmentCount: 9, bendInertiaScale: 10 });
    expect(jointFrequency(old) / MAX_JOINT_FREQUENCY).toBeCloseTo(2.29, 2);
    expect(bendInertiaScaleFor(mini, 9)).toBeGreaterThan(STICK_SIM_TUNING.maxBendInertiaScale);

    const tuning = simTuningFor(mini);
    expect(tuning.segmentCount).toBe(7);
    expect(tuning.bendInertiaScale).toBeCloseTo(19.45, 2);
    expect(tuning.bendInertiaScale).toBeLessThanOrEqual(STICK_SIM_TUNING.maxBendInertiaScale);
  });

  it.each(Object.entries(STICK_PRESETS))(
    '%s: the default mapping keeps every joint at or below ω_max, with an odd N',
    (_, def) => {
      const p = mapStickToSim(def);
      expect(p.segmentCount).toBe(simTuningFor(def).segmentCount);
      expect(p.bendInertiaScale).toBe(simTuningFor(def).bendInertiaScale);
      expect(p.segmentCount % 2).toBe(1);
      expect(jointFrequency(p)).toBeLessThanOrEqual(MAX_JOINT_FREQUENCY * (1 + 1e-12));
    },
  );

  it('rejects a short, thick stick that would need more than × 20 even at N = 3 (#41)', () => {
    // ADR 002 used to fall back to N = 3 with whatever scale it took (× ≈ 35 here); from × 80
    // up that released more energy than it stored, so such a stick is now refused.
    const stubby = { ...standard, name: 'Custom', lengthMm: 40, thicknessMm: 4 };
    expect(bendInertiaScaleFor(stubby, MIN_DEFAULT_SEGMENT_COUNT)).toBeGreaterThan(
      STICK_SIM_TUNING.maxBendInertiaScale,
    );
    expect(() => simTuningFor(stubby)).toThrow(/thicknessMm must be at most 3\.1 mm/);
    expect(() => mapStickToSim(stubby)).toThrow(RangeError);
    // An explicit tuning still maps it (for experiments; the app never asks for one).
    expect(mapStickToSim(stubby, { segmentCount: 3 }).segmentCount).toBe(3);
  });

  it('never goes above N = 9 or below × 10 for a long, thin stick', () => {
    expect(simTuningFor(createStickDefinition({ lengthMm: 200, thicknessMm: 1 }))).toEqual({
      segmentCount: 9,
      bendInertiaScale: 10,
    });
  });

  it('lets explicit options win, and scales inertia for an explicit N', () => {
    const mini = STICK_PRESETS.mini;
    const forced = mapStickToSim(mini, { segmentCount: 9, bendInertiaScale: 10 });
    expect([forced.segmentCount, forced.bendInertiaScale]).toEqual([9, 10]);
    // Only N given: the scale follows the rule for that N, so the joints stay stable.
    const nineOnly = mapStickToSim(mini, { segmentCount: 9 });
    expect(nineOnly.bendInertiaScale).toBe(bendInertiaScaleFor(mini, 9));
    expect(relativeError(jointFrequency(nineOnly), MAX_JOINT_FREQUENCY)).toBeLessThan(1e-12);
    // Only the scale given: N still comes from the rule.
    expect(mapStickToSim(mini, { bendInertiaScale: 30 }).segmentCount).toBe(7);
  });

  it('does not depend on the width (ω² = E·t²/(s·ρ·ℓ²·(ℓ² + t²)))', () => {
    const wide = createStickDefinition({ widthMm: 18 });
    expect(simTuningFor(wide)).toEqual(simTuningFor(STICK_PRESETS.standard));
  });

  it('rejects an invalid segment count', () => {
    expect(() => bendInertiaScaleFor(STICK_PRESETS.standard, 1)).toThrow(/segmentCount/);
  });
});

describe('jointDampingFor', () => {
  it('matches mapStickToSim at the play and settling ratios, for every preset', () => {
    for (const def of Object.values(STICK_PRESETS)) {
      const play = mapStickToSim(def);
      for (const zeta of [
        STICK_SIM_TUNING.playDampingRatio,
        STICK_SIM_TUNING.settlingDampingRatio,
      ]) {
        const expected = mapStickToSim(def, { dampingRatio: zeta }).jointDamping;
        // Same formula, computed in sim units instead of SI: equal up to float rounding.
        expect(relativeError(jointDampingFor(play, zeta), expected)).toBeLessThan(1e-12);
      }
    }
  });

  it('rejects a damping ratio out of range', () => {
    const params = mapStickToSim(STICK_PRESETS.standard);
    expect(() => jointDampingFor(params, -0.1)).toThrow(RangeError);
    expect(() => jointDampingFor(params, Number.NaN)).toThrow(RangeError);
  });
});

describe('stickSimulationErrors: the stiffness ceiling (#41)', () => {
  // The stiffest corner of STICK_LIMITS: shortest, stiffest and lightest, widest.
  const stiffCorner = (thicknessMm: number): StickDefinition => ({
    ...standard,
    name: 'Custom',
    lengthMm: STICK_LIMITS.lengthMm.min,
    widthMm: STICK_LIMITS.widthMm.max,
    endRadiusMm: STICK_LIMITS.widthMm.max / 2,
    thicknessMm,
    youngsModulusGPa: STICK_LIMITS.youngsModulusGPa.max,
    densityKgPerM3: STICK_LIMITS.densityKgPerM3.min,
  });

  it('accepts every preset', () => {
    for (const def of Object.values(STICK_PRESETS)) expect(stickSimulationErrors(def)).toEqual([]);
  });

  it('reports the stiffness alongside errors in unrelated fields', () => {
    expect(stickSimulationErrors({ ...stiffCorner(4), restitution: 2 })).toEqual([
      'restitution must be between 0 and 0.9 (got 2)',
      expect.stringMatching(/^thicknessMm must be at most 0\.7 mm/),
    ]);
  });

  it('skips the stiffness check while a value it depends on is out of range', () => {
    expect(stickSimulationErrors({ ...stiffCorner(4), lengthMm: 10 })).toEqual([
      'lengthMm must be between 40 and 300 mm (got 10)',
    ]);
  });

  it('puts the thickest stick it accepts at exactly × 20 at N = 3', () => {
    const tMax = maxThicknessFor(stiffCorner(1));
    expect(tMax).toBeCloseTo(0.769, 3); // the probe's edge (plan for #41)
    expect(
      relativeError(
        bendInertiaScaleFor(stiffCorner(tMax), MIN_DEFAULT_SEGMENT_COUNT),
        STICK_SIM_TUNING.maxBendInertiaScale,
      ),
    ).toBeLessThan(1e-9);
  });

  it('accepts a stick at the ceiling and refuses one just past it, naming the limit', () => {
    expect(stickSimulationErrors(stiffCorner(0.76))).toEqual([]);
    expect(simTuningFor(stiffCorner(0.76))).toMatchObject({ segmentCount: 3 });
    expect(stickSimulationErrors(stiffCorner(0.78))).toEqual([
      'thicknessMm must be at most 0.7 mm for this lengthMm, youngsModulusGPa and ' +
        'densityKgPerM3, or the stick is too stiff for the simulation to run stably',
    ]);
  });

  it('agrees with simTuningFor across the limits', () => {
    const { lengthMm: L, thicknessMm: T, youngsModulusGPa: E, densityKgPerM3: R } = STICK_LIMITS;
    for (const lengthMm of [L.min, 50, 65, L.max])
      for (const thicknessMm of [T.min, 1, 2, 3, T.max])
        for (const youngsModulusGPa of [E.min, 12, E.max])
          for (const densityKgPerM3 of [R.min, 650, R.max]) {
            const def = { ...stiffCorner(thicknessMm), lengthMm, youngsModulusGPa, densityKgPerM3 };
            const fits = thicknessMm <= maxThicknessFor(def);
            expect(stickSimulationErrors(def).length === 0).toBe(fits);
            if (fits) {
              const tuning = simTuningFor(def);
              expect(tuning.bendInertiaScale).toBeLessThanOrEqual(
                STICK_SIM_TUNING.maxBendInertiaScale,
              );
            } else {
              expect(() => simTuningFor(def)).toThrow(RangeError);
            }
          }
  });

  it('gives no thickness limit to a stick soft or long enough for any thickness', () => {
    expect(maxThicknessFor({ ...standard, lengthMm: 300 })).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('twisting joints need at least MIN_TWIST_SEGMENT_COUNT segments (#86)', () => {
  // A short, wide, stiff, light stick the default tuning gives three segments.
  const short = createStickDefinition({
    lengthMm: 40,
    widthMm: 30,
    thicknessMm: 0.7,
    youngsModulusGPa: 30,
    densityKgPerM3: 100,
  });
  // A long one at the ceiling with the fewest segments that keep twisting joints.
  const five = createStickDefinition({
    lengthMm: 150,
    widthMm: 30,
    thicknessMm: 3.5,
    youngsModulusGPa: 30,
    densityKgPerM3: 100,
  });

  it('is 5, above the fewest segments the default tuning picks', () => {
    expect(MIN_TWIST_SEGMENT_COUNT).toBe(5);
    expect(MIN_TWIST_SEGMENT_COUNT).toBeGreaterThan(MIN_DEFAULT_SEGMENT_COUNT);
  });

  it('builds hinges for a stick tuned to N = 3, even when twisting joints are asked for', () => {
    expect(simTuningFor(short).segmentCount).toBe(3);
    const asked = mapStickToSim(short, { torsion: true });
    expect(asked).toMatchObject({ torsion: false, twistStiffness: 0, twistDamping: 0 });
    expect(asked.twistInertiaScale).toBe(1);
    expect(asked.segmentInertia.x).toBe(asked.segmentInertiaPhysical.x);
    // Otherwise the same stick as on hinges.
    expect(asked).toEqual(mapStickToSim(short, { torsion: false }));
  });

  it('applies to explicit segment counts too', () => {
    for (const segmentCount of [2, 3, 4]) {
      const p = mapStickToSim(STICK_PRESETS.standard, { segmentCount, torsion: true });
      expect(p.torsion).toBe(false);
    }
    const p = mapStickToSim(STICK_PRESETS.standard, { segmentCount: 5, torsion: true });
    expect(p.torsion).toBe(true);
  });

  it('keeps twisting joints from N = 5 up, and for every preset', () => {
    const p = mapStickToSim(five, { torsion: true });
    expect(p.segmentCount).toBe(5);
    expect(p).toMatchObject({ torsion: true });
    expect(p.twistStiffness).toBeGreaterThan(0);
    for (const def of Object.values(STICK_PRESETS)) {
      expect(mapStickToSim(def, { torsion: true }).torsion).toBe(true);
    }
  });
});
