import { describe, expect, it } from 'vitest';
import { SURFACES, combinedFriction, groundFrictionFor, isSurfaceId } from './ground';

describe('ground friction', () => {
  it('combines two body coefficients the way Jolt does, √(μ₁μ₂)', () => {
    expect(combinedFriction(0.4, 0.4)).toBeCloseTo(0.4, 12);
    expect(combinedFriction(0.9, 0.1)).toBeCloseTo(0.3, 12);
    expect(combinedFriction(0, 0.5)).toBe(0);
  });

  it.each(Object.values(SURFACES))(
    'solves the ground coefficient so a stick sees the $label pair value',
    (surface) => {
      for (const stick of [0.3, 0.4, 0.5]) {
        const ground = groundFrictionFor(surface.stickPairFriction, stick);
        expect(combinedFriction(ground, stick)).toBeCloseTo(surface.stickPairFriction, 12);
      }
    },
  );

  it('uses the stick-physics-domain pair values', () => {
    expect(SURFACES.table.stickPairFriction).toBe(0.35);
    expect(SURFACES['wood-floor'].stickPairFriction).toBe(0.4);
    expect(SURFACES.carpet.stickPairFriction).toBe(0.6);
  });

  it('rejects coefficients it cannot solve for', () => {
    expect(() => groundFrictionFor(0.4, 0)).toThrow(RangeError);
    expect(() => groundFrictionFor(-0.1, 0.4)).toThrow(RangeError);
  });

  it('recognises surface ids', () => {
    expect(isSurfaceId('carpet')).toBe(true);
    expect(isSurfaceId('toString')).toBe(false);
    expect(isSurfaceId('ice')).toBe(false);
  });
});
