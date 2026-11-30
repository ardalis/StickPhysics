import { describe, expect, it } from 'vitest';
import {
  QUICK_SLOW_MOTION_SCALE,
  isSlowMotion,
  lowerFriction,
  nextSlowMotionScale,
} from './quick-bar';

describe('quick bar slow motion', () => {
  it('goes from full speed to slow motion and back', () => {
    expect(nextSlowMotionScale(1)).toBe(QUICK_SLOW_MOTION_SCALE);
    expect(nextSlowMotionScale(QUICK_SLOW_MOTION_SCALE)).toBe(1);
  });

  it('treats any slower speed (such as the explosion slow motion) as on', () => {
    expect(isSlowMotion(0.1)).toBe(true);
    expect(nextSlowMotionScale(0.1)).toBe(1);
    expect(isSlowMotion(1)).toBe(false);
  });

  it('uses the slider maximum as full speed', () => {
    expect(isSlowMotion(1, 2)).toBe(true);
    expect(nextSlowMotionScale(2, 2)).toBe(QUICK_SLOW_MOTION_SCALE);
    expect(nextSlowMotionScale(0.5, 2)).toBe(2);
  });
});

describe('quick bar Lower μ', () => {
  it('halves the friction', () => {
    expect(lowerFriction(0.4, 0.005)).toBeCloseTo(0.2, 12);
  });

  it('stops at the slider minimum', () => {
    expect(lowerFriction(0.008, 0.005)).toBe(0.005);
    expect(lowerFriction(0.005, 0.005)).toBe(0.005);
  });
});
