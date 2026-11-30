import { describe, expect, it } from 'vitest';
import { multiplyQuat, quatFromAxisAngle, vec3 } from './math';
import { mapStickToSim } from './stick-mapping';
import { DEFAULT_STICK } from './stick-definition';
import { MODULUS_OF_RUPTURE_PA, bendAngle, stressRatioPerRadian, twistAngle } from './tension';

const Z = vec3(0, 0, 1);
const X = vec3(1, 0, 0);

describe('bendAngle and twistAngle', () => {
  it('split a relative rotation into bend about z and twist about x', () => {
    const a = quatFromAxisAngle(vec3(0, 1, 0), 0.7); // any common frame
    // b = a · swing(z, 0.2) · twist(x, 0.3), Jolt's swing-twist order.
    const b = multiplyQuat(a, multiplyQuat(quatFromAxisAngle(Z, 0.2), quatFromAxisAngle(X, 0.3)));
    expect(bendAngle(a, b)).toBeCloseTo(0.2, 9);
    expect(twistAngle(a, b)).toBeCloseTo(0.3, 9);
  });

  it('read a pure bend as no twist, and fold q and −q together', () => {
    const a = quatFromAxisAngle(Z, 0);
    const b = quatFromAxisAngle(Z, -0.15);
    const negated = { x: -b.x, y: -b.y, z: -b.z, w: -b.w };
    expect(bendAngle(a, b)).toBeCloseTo(-0.15, 12);
    expect(bendAngle(a, negated)).toBeCloseTo(-0.15, 12);
    expect(twistAngle(a, b)).toBeCloseTo(0, 12);
  });
});

describe('stressRatioPerRadian', () => {
  it('is E·c/(ℓ·MOR): σ = M·c/I with M = (EI/ℓ)·θ', () => {
    const params = mapStickToSim(DEFAULT_STICK);
    const si = params.si;
    const expected = (si.youngsModulus * (si.thickness / 2)) / (si.length / params.segmentCount);
    expect(stressRatioPerRadian(params)).toBeCloseTo(expected / MODULUS_OF_RUPTURE_PA, 9);
  });
});
