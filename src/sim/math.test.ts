import { describe, expect, it } from 'vitest';
import { UNIT_QUAT_TOLERANCE, quatFromAxisAngle, rotateVec3, toUnitQuat, vec3 } from './math';

const norm = (q: { x: number; y: number; z: number; w: number }) => Math.hypot(q.x, q.y, q.z, q.w);

describe('quatFromAxisAngle', () => {
  it('normalizes a non-unit axis (#87: |(sin i, 1, cos i)| = √2)', () => {
    for (let i = 0; i < 30; i++) {
      const q = quatFromAxisAngle(vec3(Math.sin(i), 1, Math.cos(i)), 0.1 * i);
      expect(norm(q)).toBeCloseTo(1, 12);
    }
  });

  it('rotates about the axis direction by the angle, whatever the axis length', () => {
    const q = quatFromAxisAngle(vec3(0, 0, 5), Math.PI / 2);
    const v = rotateVec3(q, vec3(1, 0, 0));
    expect(v.x).toBeCloseTo(0, 12);
    expect(v.y).toBeCloseTo(1, 12);
    expect(v.z).toBeCloseTo(0, 12);
  });

  it('throws for a zero or non-finite axis, or a non-finite angle', () => {
    expect(() => quatFromAxisAngle(vec3(0, 0, 0), 1)).toThrow(RangeError);
    expect(() => quatFromAxisAngle(vec3(NaN, 1, 0), 1)).toThrow(RangeError);
    expect(() => quatFromAxisAngle(vec3(Infinity, 1, 0), 1)).toThrow(RangeError);
    expect(() => quatFromAxisAngle(vec3(0, 1, 0), NaN)).toThrow(RangeError);
  });
});

describe('toUnitQuat', () => {
  it('returns a unit quaternion unchanged', () => {
    const q = { x: 0, y: 0, z: 0, w: 1 };
    expect(toUnitQuat(q, 'test')).toBe(q);
  });

  it('normalizes a quaternion within the tolerance', () => {
    const s = 1 + UNIT_QUAT_TOLERANCE / 2;
    const q = toUnitQuat({ x: 0, y: 0.6 * s, z: 0, w: 0.8 * s }, 'test');
    expect(norm(q)).toBeCloseTo(1, 15);
    expect(q.y).toBeCloseTo(0.6, 15);
  });

  it('throws, naming the caller, for a clearly non-unit or non-finite quaternion', () => {
    expect(() => toUnitQuat({ x: 0, y: 0, z: 0, w: 1.2 }, 'createStick')).toThrow(
      /createStick: rotation must be a unit quaternion/,
    );
    expect(() => toUnitQuat({ x: 0, y: 0, z: 0, w: 0 }, 'test')).toThrow(RangeError);
    expect(() => toUnitQuat({ x: NaN, y: 0, z: 0, w: 1 }, 'test')).toThrow(RangeError);
  });
});
