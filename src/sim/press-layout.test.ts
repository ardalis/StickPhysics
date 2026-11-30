// Press point layouts (#35): validation and editing helpers. Pure, no Jolt.
import { describe, expect, it } from 'vitest';
import {
  BEND_MAX_DEPTH_FRACTION,
  MAX_PRESS_POINTS,
  THREE_POINT_BEND,
  addPressPoint,
  defaultPressLayout,
  mainPressIndex,
  maxPressDepth,
  minPressSpacing,
  pressLayoutErrors,
  pressLayoutSpecs,
  pressReach,
  samePressLayout,
  threePointBendFor,
  type PressLayout,
  type PressLayoutPoint,
} from './press-layout';
import { STICK_LIMITS, STICK_PRESETS, createStickDefinition } from './stick-definition';
import { stickSimulationErrors } from './stick-mapping';

const STANDARD = STICK_PRESETS.standard;
const point = (name: string, x: number, side: 'above' | 'below', depth = 0): PressLayoutPoint => ({
  name,
  x,
  side,
  depth,
});
/** The standard default: supports at ±5 cm below, 5 mm press above at the centre. */
const DEFAULT = defaultPressLayout(STANDARD);

describe('defaultPressLayout', () => {
  it('is THREE_POINT_BEND for the standard stick, and threePointBendFor guides its centre press', () => {
    expect(DEFAULT).toEqual(
      THREE_POINT_BEND.pressPoints.map(({ name, x, side, depth }) => ({ name, x, side, depth })),
    );
    expect(threePointBendFor(STANDARD)).toEqual(THREE_POINT_BEND.pressPoints);
  });

  it('is valid for every preset and the stick limits’ extremes', () => {
    const L = STICK_LIMITS.lengthMm;
    const T = STICK_LIMITS.thicknessMm;
    const sticks = [
      ...Object.values(STICK_PRESETS),
      createStickDefinition({ lengthMm: L.max, thicknessMm: T.min }),
      createStickDefinition({ lengthMm: L.min }),
      createStickDefinition({ lengthMm: L.min, thicknessMm: 3, widthMm: 10 }),
      createStickDefinition({ youngsModulusGPa: STICK_LIMITS.youngsModulusGPa.max }),
    ];
    for (const def of sticks) {
      expect(stickSimulationErrors(def)).toEqual([]);
      expect(pressLayoutErrors(defaultPressLayout(def), def), def.name).toEqual([]);
    }
  });
});

describe('maxPressDepth', () => {
  it('is #50’s 0.1·span for a centred press', () => {
    expect(maxPressDepth(DEFAULT, 2)).toBeCloseTo(BEND_MAX_DEPTH_FRACTION * 10, 12);
  });

  it('keeps each chord from a press to its supports under 0.2 rad off centre', () => {
    // 20 mm from the left support: δ ≤ 0.2 · 2 cm = 4 mm (vs 10 mm centred).
    const layout = [DEFAULT[0]!, DEFAULT[1]!, point('Press', -3, 'above', 0.1)];
    expect(maxPressDepth(layout, 2)).toBeCloseTo(0.4, 12);
  });

  it('uses the nearest points on the other side, and is undefined outside them', () => {
    const layout = [
      point('A', -5, 'below'),
      point('B', -1, 'below'),
      point('C', 5, 'below'),
      point('P', 1, 'above', 0.1),
      point('Q', -5, 'above', 0.1), // not enclosed: nothing below to its left
    ];
    // P sits between B (−1) and C (5): 2 cm to the nearer.
    expect(maxPressDepth(layout, 3)).toBeCloseTo(0.4, 12);
    expect(maxPressDepth(layout, 4)).toBeUndefined();
  });

  it('counts how far the neighbours press the other way, so a zig-zag cannot chain caps', () => {
    // Below −50, above −25, below 0, above +25, below +50 mm. Alone, each press could go 5 mm;
    // chained, the chord between −25 and 0 would rise 10 mm in 25 mm (0.4 rad).
    const zigzag = [
      point('A', -5, 'below'),
      point('B', -2.5, 'above', 0.5),
      point('C', 0, 'below', 0.5),
      point('D', 2.5, 'above', 0.5),
      point('E', 5, 'below'),
    ];
    expect(maxPressDepth(zigzag, 1)).toBeCloseTo(0, 12);
    expect(pressLayoutErrors(zigzag, STANDARD)).toEqual([
      'B is too deep here: at most 0 mm',
      'C is too deep here: at most 0 mm',
      'D is too deep here: at most 0 mm',
    ]);
    // Shared between them, the same chords allow 2.5 mm each.
    const shared = zigzag.map((p) => (p.depth ? { ...p, depth: 0.25 } : p));
    expect(pressLayoutErrors(shared, STANDARD)).toEqual([]);
  });
});

describe('pressLayoutErrors', () => {
  const errorsOf = (layout: PressLayout) => pressLayoutErrors(layout, STANDARD);

  it('accepts an asymmetric layout and a four-point bend', () => {
    expect(
      errorsOf([point('L', -4.5, 'below'), point('R', 5, 'below'), point('P', 1.5, 'above', 0.35)]),
    ).toEqual([]);
    expect(
      errorsOf([
        point('L', -5, 'below'),
        point('R', 5, 'below'),
        point('P1', -2, 'above', 0.3),
        point('P2', 2, 'above', 0.3),
      ]),
    ).toEqual([]);
  });

  it('needs 3 to 9 points', () => {
    expect(errorsOf(DEFAULT.slice(0, 2))[0]).toMatch(/3 to 9 press points \(it has 2\)/);
    const many = Array.from({ length: MAX_PRESS_POINTS + 1 }, (_, i) =>
      point(`P${i}`, -5 + i, i % 2 ? 'above' : 'below'),
    );
    expect(errorsOf(many)).toEqual([expect.stringMatching(/it has 10/)]);
  });

  it('refuses duplicate or empty names, bad numbers and sides', () => {
    expect(errorsOf([DEFAULT[0]!, DEFAULT[0]!, DEFAULT[2]!])[0]).toMatch(/unique/);
    expect(errorsOf([{ ...DEFAULT[0]!, name: '' }, DEFAULT[1]!, DEFAULT[2]!])[0]).toMatch(/unique/);
    expect(errorsOf([DEFAULT[0]!, DEFAULT[1]!, { ...DEFAULT[2]!, depth: -0.1 }])[0]).toMatch(
      /depth at least 0/,
    );
    expect(errorsOf([DEFAULT[0]!, DEFAULT[1]!, { ...DEFAULT[2]!, x: Number.NaN }])[0]).toMatch(
      /must be numbers/,
    );
    const sideways = { ...DEFAULT[2]!, side: 'left' } as unknown as PressLayoutPoint;
    expect(errorsOf([DEFAULT[0]!, DEFAULT[1]!, sideways])[0]).toMatch(/above or below/);
  });

  it('keeps points within the default supports’ reach', () => {
    expect(pressReach(STANDARD)).toBe(5);
    expect(errorsOf([point('L', -5.2, 'below'), DEFAULT[1]!, DEFAULT[2]!])).toEqual([
      'L is too near the end: keep it within 50 mm of the centre',
    ]);
  });

  it('keeps neighbours a segment apart, either side', () => {
    const spacing = minPressSpacing(STANDARD);
    expect(spacing).toBeCloseTo(11.4 / 9, 12); // one of the nine segments, > the 6 mm capsules
    expect(errorsOf([...DEFAULT, point('Stop', 0.8, 'above')])).toEqual([
      'Centre press and Stop must be at least 12.67 mm apart',
    ]);
    expect(errorsOf([...DEFAULT, point('Stop', spacing, 'above')])).toEqual([]);
    // A point on the other side counts too (and here also shortens the press's span).
    expect(errorsOf([...DEFAULT, point('Stop', 0.8, 'below')])[0]).toBe(
      'Centre press and Stop must be at least 12.67 mm apart',
    );
  });

  it('needs a point on each side and something pressing', () => {
    const allBelow = DEFAULT.map((p) => ({ ...p, side: 'below' as const }));
    expect(errorsOf(allBelow)).toEqual([
      'A bend needs at least one press point above the stick and one below',
    ]);
    expect(errorsOf(DEFAULT.map((p) => ({ ...p, depth: 0 })))).toEqual([
      'No press point has a depth, so nothing bends the stick',
    ]);
  });

  it('needs a pressing point between two points on the other side', () => {
    const lever = [point('L', -5, 'below'), point('R', 0, 'below'), point('P', 4, 'above', 0.2)];
    expect(errorsOf(lever)).toEqual([
      'P presses, so it needs a point below the stick on each side of it (or set its depth to 0)',
    ]);
  });

  it('caps each press at its depth limit, naming the limit in mm, rounded down', () => {
    // 13 mm from the right support: cap 2.6 mm.
    const deep = [DEFAULT[0]!, DEFAULT[1]!, point('P', 3.7, 'above', 0.3)];
    expect(errorsOf(deep)).toEqual(['P is too deep here: at most 2.6 mm']);
    expect(errorsOf([DEFAULT[0]!, DEFAULT[1]!, point('P', 3.7, 'above', 0.26)])).toEqual([]);
    // A cap with more decimals is shown rounded down, so the number shown is accepted.
    const odd = [DEFAULT[0]!, DEFAULT[1]!, point('P', 3.66667, 'above', 0.3)];
    expect(errorsOf(odd)).toEqual(['P is too deep here: at most 2.66 mm']);
    expect(errorsOf([DEFAULT[0]!, DEFAULT[1]!, point('P', 3.66667, 'above', 0.266)])).toEqual([]);
  });
});

describe('mainPressIndex and pressLayoutSpecs', () => {
  it('guides only the deepest point, then the one nearest the centre', () => {
    const layout = [
      point('L', -5, 'below'),
      point('R', 5, 'below'),
      point('P1', -2, 'above', 0.3),
      point('P2', 1, 'above', 0.3),
      point('P3', 3, 'above', 0.2),
    ];
    expect(mainPressIndex(layout)).toBe(3);
    const specs = pressLayoutSpecs(layout);
    expect(specs.filter((s) => s.guide).map((s) => s.name)).toEqual(['P2']);
    expect(mainPressIndex(DEFAULT.map((p) => ({ ...p, depth: 0 })))).toBe(-1);
  });
});

describe('addPressPoint', () => {
  it('adds a depth-0 point above in the widest gap, keeping the layout valid', () => {
    const added = addPressPoint(DEFAULT, STANDARD)!;
    expect(added).toHaveLength(4);
    // The gaps either side of the centre are 5 cm wide; their middles (±2.5 cm) tie, and the
    // nearer-the-centre rule keeps the first found.
    expect(added[3]).toEqual({ name: 'Point 4', x: -2.5, side: 'above', depth: 0 });
    expect(pressLayoutErrors(added, STANDARD)).toEqual([]);
    expect(samePressLayout(added.slice(0, 3), DEFAULT)).toBe(true);
  });

  it('picks an unused name, and stops when the layout is full', () => {
    const renamed = [DEFAULT[0]!, DEFAULT[1]!, { ...DEFAULT[2]!, name: 'Point 4' }];
    expect(addPressPoint(renamed, STANDARD)!.at(-1)!.name).toBe('Point 5');
    let layout: PressLayout = DEFAULT;
    for (let n = DEFAULT.length + 1; n <= MAX_PRESS_POINTS; n++) {
      layout = addPressPoint(layout, STANDARD)!;
      expect(layout).toHaveLength(n);
    }
    expect(addPressPoint(layout, STANDARD)).toBeUndefined();
  });

  it('puts a point in the widest gap even when it is too close, and the errors say so', () => {
    // Points 2.5 cm apart leave 1.25 cm gaps, under the standard stick's 1.27 cm segment.
    const crowded = [-5, -2.5, 0, 2.5, 5].map((x, i) =>
      point(`P${i}`, x, i % 2 ? 'above' : 'below', i % 2 ? 0.1 : 0),
    );
    expect(pressLayoutErrors(crowded, STANDARD)).toEqual([]);
    const added = addPressPoint(crowded, STANDARD)!;
    expect(added.at(-1)!.x).toBe(-1.25);
    expect(pressLayoutErrors(added, STANDARD).join(' ')).toMatch(/at least 12.67 mm apart/);
  });
});
