import { describe, expect, it } from 'vitest';
import { BIRCH_MATERIAL, STICK_PRESETS, createStickDefinition } from './stick-definition';
import {
  MAX_SEGMENT_COUNT,
  SEGMENT_BEND_AXIS,
  SEGMENT_LONG_AXIS,
  STICK_SIM_TUNING,
  mapStickToSim,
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
