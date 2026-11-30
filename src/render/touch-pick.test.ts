import { describe, expect, it } from 'vitest';
import { pickNear, pickOffsets, TOUCH_PICK_RADIUS_PX } from './touch-pick';

const length = ({ dx, dy }: { dx: number; dy: number }) => Math.hypot(dx, dy);

describe('pickOffsets', () => {
  it('is the exact point for a mouse or pen', () => {
    expect(pickOffsets('mouse')).toEqual([{ dx: 0, dy: 0 }]);
    expect(pickOffsets('pen')).toEqual([{ dx: 0, dy: 0 }]);
  });

  it('for touch starts at the point and works outwards, never past the touch radius', () => {
    const offsets = pickOffsets('touch');
    expect(offsets[0]).toEqual({ dx: 0, dy: 0 });
    for (let i = 1; i < offsets.length; i++) {
      expect(length(offsets[i]!)).toBeGreaterThanOrEqual(length(offsets[i - 1]!) - 1e-9);
    }
    expect(length(offsets.at(-1)!)).toBeCloseTo(TOUCH_PICK_RADIUS_PX, 9);
    expect(TOUCH_PICK_RADIUS_PX).toBe(22); // half the 44 px touch target
  });

  it('for touch leaves no gap on the outer ring wider than a small target', () => {
    // A 3 mm press point seen from afar is about 5 px across; no direction may miss it.
    const outer = pickOffsets('touch').filter(
      (o) => Math.abs(length(o) - TOUCH_PICK_RADIUS_PX) < 1e-9,
    );
    const angles = outer.map((o) => Math.atan2(o.dy, o.dx)).sort((a, b) => a - b);
    const gaps = angles.map((a, i) => (angles[i + 1] ?? angles[0]! + 2 * Math.PI) - a);
    expect(Math.max(...gaps) * TOUCH_PICK_RADIUS_PX).toBeLessThanOrEqual(5);
    expect(pickOffsets('touch').length).toBeLessThan(60); // cheap enough per press
  });
});

describe('pickNear', () => {
  /** A round target of radius `r` px at (`cx`, `cy`). */
  const target =
    (name: string, cx: number, cy: number, r: number) =>
    (x: number, y: number): string | undefined =>
      Math.hypot(x - cx, y - cy) <= r ? name : undefined;

  it('a mouse hits only what is under the pointer', () => {
    const pick = target('point', 110, 100, 3);
    expect(pickNear(100, 100, 'mouse', pick)).toBeUndefined();
    expect(pickNear(109, 100, 'mouse', pick)).toBe('point');
  });

  it('a finger hits a small target up to the touch radius away, in any direction', () => {
    for (let a = 0; a < 2 * Math.PI; a += 0.1) {
      const d = TOUCH_PICK_RADIUS_PX - 1;
      const pick = target('point', 100 + d * Math.cos(a), 100 + d * Math.sin(a), 3);
      expect(pickNear(100, 100, 'touch', pick)).toBe('point');
    }
  });

  it('a finger misses a target beyond the touch radius', () => {
    const pick = target('point', 100 + TOUCH_PICK_RADIUS_PX + 4, 100, 3);
    expect(pickNear(100, 100, 'touch', pick)).toBeUndefined();
  });

  it('a finger picks what is under it before anything nearby, and the nearer of two', () => {
    const near = target('near', 108, 100, 3);
    const far = target('far', 100, 120, 3);
    const under = target('under', 100, 100, 1);
    const either = (x: number, y: number) => under(x, y) ?? far(x, y) ?? near(x, y);
    expect(pickNear(100, 100, 'touch', either)).toBe('under');
    const nearOrFar = (x: number, y: number) => far(x, y) ?? near(x, y);
    expect(pickNear(100, 100, 'touch', nearOrFar)).toBe('near');
  });
});
