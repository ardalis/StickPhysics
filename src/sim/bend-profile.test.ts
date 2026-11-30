// The bend model (#47): the least-bending shape through a stick's bend points, and its checks.
import { describe, expect, it } from 'vitest';
import {
  MAX_BEND_POINTS,
  bendCurvatureAt,
  bendErrors,
  bendHeightAt,
  bendProfileFor,
  bendSlopeAt,
  bendStressRatio,
  bentMinimumHeight,
  fitBendProfile,
  stickHalfLength,
} from './bend-profile';
import { minimumHeight } from './scene-description';
import { STICK_PRESETS } from './stick-definition';

const standard = STICK_PRESETS.standard;
const HALF = stickHalfLength(standard); // 5.7 cm

describe('fitBendProfile', () => {
  it('passes through every point', () => {
    const points = [
      { at: -3.8, offset: 0.1 },
      { at: 0, offset: -0.1 },
      { at: 3.8, offset: 0.1 },
      { at: 5, offset: 0.05 },
    ];
    const p = fitBendProfile(HALF, points);
    for (const point of points) expect(bendHeightAt(p, point.at)).toBeCloseTo(point.offset, 5);
  });

  it('is straight with two points or fewer: a line through them, no curvature', () => {
    for (const points of [
      [],
      [{ at: 1, offset: 0.2 }],
      [
        { at: -2, offset: 0.1 },
        { at: 3, offset: -0.1 },
      ],
    ]) {
      const p = fitBendProfile(HALF, points);
      for (const s of [-HALF, -1, 0, 2, HALF]) {
        expect(Math.abs(bendCurvatureAt(p, s))).toBeLessThan(1e-6);
      }
      for (const point of points) expect(bendHeightAt(p, point.at)).toBeCloseTo(point.offset, 5);
    }
  });

  it('bends a symmetric three-point arc into a hump: level and most curved at its middle', () => {
    const p = fitBendProfile(HALF, [
      { at: -HALF, offset: 0 },
      { at: 0, offset: 0.4 },
      { at: HALF, offset: 0 },
    ]);
    expect(bendSlopeAt(p, 0)).toBeCloseTo(0, 9);
    const kappa = [-HALF, -HALF / 2, 0, HALF / 2, HALF].map((s) => bendCurvatureAt(p, s));
    expect(kappa[2]).toBeLessThan(0); // concave down
    expect(Math.abs(kappa[2]!)).toBe(Math.max(...kappa.map(Math.abs)));
    // Free ends carry little moment: the curvature falls off towards them.
    expect(Math.abs(kappa[0]!)).toBeLessThan(0.5 * Math.abs(kappa[2]!));
  });
});

describe('bendErrors', () => {
  const ok = [
    { at: -3.8, offset: 0.1 },
    { at: 0, offset: -0.1 },
    { at: 3.8, offset: 0.1 },
  ];

  it('accepts a weave bend and a straight stick', () => {
    expect(bendErrors(standard, ok)).toEqual([]);
    expect(bendErrors(standard, [])).toEqual([]);
  });

  it('rejects too many points, points off the stick, too close or not finite', () => {
    const many = Array.from({ length: MAX_BEND_POINTS + 1 }, (_, i) => ({ at: i - 3, offset: 0 }));
    expect(bendErrors(standard, many)[0]).toMatch(/at most 6 points/);
    expect(bendErrors(standard, [{ at: 6, offset: 0 }])[0]).toMatch(/on the stick/);
    expect(bendErrors(standard, [{ at: Number.NaN, offset: 0 }])[0]).toMatch(/finite/);
    expect(bendErrors(standard, [{ at: 0, offset: 6 }])[0]).toMatch(/±50 mm/);
    expect(
      bendErrors(standard, [
        { at: 0, offset: 0 },
        { at: 0.3, offset: 0 },
      ])[0],
    ).toMatch(/5 mm apart/);
  });

  it('rejects a bend that would snap a real stick (stress over the modulus of rupture)', () => {
    // 1 mm sag over 38 mm each way: κ ≈ 2·0.1/3.8² = 0.0139 /cm, σ = E·κ·t/2 = 16.6 MPa: fine.
    expect(bendStressRatio(standard, bendProfileFor(standard, ok))).toBeLessThan(0.5);
    // 5 mm the other way over the same span: ≈ 1.4× the modulus of rupture.
    const tight = ok.map((p, i) => ({ ...p, offset: i === 1 ? -0.4 : 0.4 }));
    expect(bendStressRatio(standard, bendProfileFor(standard, tight))).toBeGreaterThan(1);
    expect(bendErrors(standard, tight)[0]).toMatch(/snap/);
  });

  it('rejects a bend steeper than 30°', () => {
    // A thin, soft stick could take this curvature, but not this slope.
    const soft = { ...standard, thicknessMm: 0.5, youngsModulusGPa: 2 };
    const steep = [
      { at: -HALF, offset: 0 },
      { at: 0, offset: 3 },
      { at: HALF, offset: 0 },
    ];
    expect(bendErrors(soft, steep)[0]).toMatch(/steep/);
  });
});

describe('fewer than three points', () => {
  it('leave the stick straight on its pose, however far they are offset', () => {
    // Two points 5 mm apart with a 50 mm rise would be an 84° line: not a bend, and no move.
    const steep = [
      { at: 0, offset: 0 },
      { at: 0.5, offset: 5 },
    ];
    expect(bendErrors(standard, steep)).toEqual([]);
    expect(minimumHeight(standard, 0.2, steep)).toBe(minimumHeight(standard, 0.2));
  });
});

describe('bentMinimumHeight', () => {
  it('matches the box corner for a straight stick', () => {
    for (const tilt of [0, 0.3, -0.7]) {
      expect(bentMinimumHeight(standard, tilt, [])).toBeCloseTo(minimumHeight(standard, tilt), 9);
    }
  });

  it('follows the bend: an arch lowers its ends, a sag lowers its middle', () => {
    const t2 = 0.1; // half the standard thickness, cm
    const arch = [
      { at: -HALF, offset: -0.3 },
      { at: 0, offset: 0 },
      { at: HALF, offset: -0.3 },
    ];
    expect(minimumHeight(standard, 0, arch)).toBeCloseTo(0.3 + t2, 3);
    const sag = arch.map((p) => ({ ...p, offset: -p.offset }));
    expect(minimumHeight(standard, 0, sag)).toBeCloseTo(t2, 3);
  });
});
