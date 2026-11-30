import { describe, expect, it } from 'vitest';
import * as units from './units';

describe('units (1 sim unit = 1 cm, kg, s)', () => {
  it('uses 981 cm/s² for standard gravity', () => {
    expect(units.GRAVITY_SIM).toBeCloseTo(981, 10);
  });

  it('converts the base quantities', () => {
    expect(units.lengthToSim(1)).toBe(100);
    expect(units.lengthToSim(0.114)).toBeCloseTo(11.4, 12); // standard stick length
    expect(units.massToSim(0.00148)).toBe(0.00148);
    expect(units.timeToSim(1 / 240)).toBe(1 / 240);
    expect(units.velocityToSim(8)).toBe(800);
  });

  it('converts derived quantities with the documented factors', () => {
    expect(units.forceToSim(1)).toBe(100); // 1 force unit = 0.01 N
    expect(units.torqueToSim(1)).toBe(1e4); // 1 torque unit = 1e-4 N·m
    expect(units.energyToSim(0.048)).toBeCloseTo(480, 9); // ADR release energy, 48 mJ
    expect(units.linearStiffnessToSim(1000)).toBe(1000); // N/m = kg/s², unchanged
    expect(units.densityToSim(650)).toBeCloseTo(6.5e-4, 15); // birch, kg/cm³
    expect(units.inertiaToSim(2e-9)).toBeCloseTo(2e-5, 15); // one segment's bend inertia
  });

  it('maps a joint stiffness k = EI/ℓ from N·m/rad', () => {
    const EI = 0.08; // standard stick, N·m²
    const segmentLength = 0.0127; // N = 9, m
    expect(units.angularStiffnessToSim(EI / segmentLength)).toBeCloseTo(62992.1, 1); // 6.299 N·m/rad
  });

  it('maps a joint damping from N·m·s/rad like a torque (time scale 1)', () => {
    expect(units.angularDampingToSim(1)).toBe(1e4);
    expect(units.angularDampingToSim(2.5e-6)).toBeCloseTo(0.025, 15);
  });

  it('round-trips every conversion', () => {
    const pairs: Array<[(v: number) => number, (v: number) => number]> = [
      [units.lengthToSim, units.lengthFromSim],
      [units.velocityToSim, units.velocityFromSim],
      [units.accelerationToSim, units.accelerationFromSim],
      [units.massToSim, units.massFromSim],
      [units.timeToSim, units.timeFromSim],
      [units.forceToSim, units.forceFromSim],
      [units.torqueToSim, units.torqueFromSim],
      [units.energyToSim, units.energyFromSim],
      [units.angularStiffnessToSim, units.angularStiffnessFromSim],
      [units.angularDampingToSim, units.angularDampingFromSim],
      [units.linearStiffnessToSim, units.linearStiffnessFromSim],
      [units.densityToSim, units.densityFromSim],
      [units.inertiaToSim, units.inertiaFromSim],
    ];
    for (const [toSim, fromSim] of pairs) {
      for (const value of [0, 1, -2.5, 1.23e-7, 6.5e3]) {
        expect(fromSim(toSim(value))).toBeCloseTo(value, 12);
      }
    }
  });
});
