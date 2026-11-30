import { describe, expect, it } from 'vitest';
import { AngleSweep, tiltAngleOf, turnAngleOf, wrapAngle } from './gizmo-math';

describe('wrapAngle', () => {
  it('wraps to (−π, π]', () => {
    expect(wrapAngle(0)).toBe(0);
    expect(wrapAngle(Math.PI)).toBeCloseTo(Math.PI, 12);
    expect(wrapAngle(-Math.PI)).toBeCloseTo(Math.PI, 12);
    expect(wrapAngle(1.5 * Math.PI)).toBeCloseTo(-0.5 * Math.PI, 12);
    expect(wrapAngle(-1.5 * Math.PI)).toBeCloseTo(0.5 * Math.PI, 12);
    expect(wrapAngle(5 * Math.PI + 0.25)).toBeCloseTo(-Math.PI + 0.25, 12);
  });
});

describe('turnAngleOf', () => {
  it('matches the description’s yaw: positive turns +x towards −z', () => {
    expect(turnAngleOf(1, 0)).toBeCloseTo(0, 12);
    expect(turnAngleOf(0, -1)).toBeCloseTo(Math.PI / 2, 12);
    expect(turnAngleOf(0, 1)).toBeCloseTo(-Math.PI / 2, 12);
    expect(Math.abs(turnAngleOf(-1, 0))).toBeCloseTo(Math.PI, 12); // ±π: the same turn
  });
});

describe('tiltAngleOf', () => {
  it('is the elevation along the stick, in its vertical plane', () => {
    expect(tiltAngleOf(0, 1, 1, 0)).toBeCloseTo(Math.PI / 4, 12);
    expect(tiltAngleOf(0, 1, -1, 0)).toBeCloseTo(-Math.PI / 4, 12);
    // Turned 90°, the stick's +x end points along −z.
    expect(tiltAngleOf(Math.PI / 2, 0, 1, -1)).toBeCloseTo(Math.PI / 4, 12);
    // Offsets across the stick's width do not change it.
    expect(tiltAngleOf(0, 1, 1, 5)).toBeCloseTo(Math.PI / 4, 12);
  });
});

describe('AngleSweep', () => {
  it('keeps counting past half a turn', () => {
    const sweep = new AngleSweep(0);
    expect(sweep.update(0.9 * Math.PI)).toBeCloseTo(0.9 * Math.PI, 12);
    // The pointer crosses the ±π seam: still turning the same way.
    expect(sweep.update(-0.9 * Math.PI)).toBeCloseTo(1.1 * Math.PI, 12);
    expect(sweep.update(0)).toBeCloseTo(2 * Math.PI, 12);
  });

  it('counts back the other way', () => {
    const sweep = new AngleSweep(1);
    expect(sweep.update(0.5)).toBeCloseTo(-0.5, 12);
  });
});
