// #99: a woven stick's crossings must fit on one of its segments. `wovenSegmentCount` picks the
// segment count, `buildWeave` uses it for every woven stick, and the woven bomb's spacing
// (`wovenBombSpacing`) is three of those segments. Standard and mini sticks keep their counts and
// spacings, so every weave measured before #99 is unchanged; the jumbo stick (18 mm wide, 16.7 mm
// segments at its default 9) is woven on 7. The bomb's arming and holding are in
// `woven-bomb-jumbo-*.test.ts`.
import { afterEach, describe, expect, it } from 'vitest';
import { DemoScene } from './demo-scene';
import { STICK_PRESETS, type StickDefinition } from './stick-definition';
import { mapStickToSim, MIN_TWIST_SEGMENT_COUNT, wovenSegmentCount } from './stick-mapping';
import { lengthToSim } from './units';
import {
  BASKET_WEAVE,
  WOVEN_BOMB_CROSSING_SEGMENTS,
  basketWeave,
  buildWeave,
  wovenBombDesign,
  wovenBombSegmentCount,
  wovenBombSpacing,
  type WeaveDesign,
} from './weave';
import { basketWeaveDescription } from './woven-scenes';
import { PhysicsWorld } from './world';

const { standard, mini, jumbo } = STICK_PRESETS;
/** Plan-view width, cm. */
const width = (def: StickDefinition) => lengthToSim(def.widthMm / 1000);
const length = (def: StickDefinition) => lengthToSim(def.lengthMm / 1000);

describe('wovenSegmentCount', () => {
  it('keeps the default count for the standard and mini sticks, whose crossings fit a segment', () => {
    expect(wovenSegmentCount(standard, width(standard))).toBe(mapStickToSim(standard).segmentCount);
    expect(wovenSegmentCount(standard, width(standard))).toBe(9); // 10 mm on 12.7 mm
    expect(wovenSegmentCount(mini, width(mini))).toBe(7); // 6 mm on 9.3 mm
  });

  it('weaves the jumbo stick on 7 segments: 18 mm does not fit on 16.7 mm, it does on 21.4 mm', () => {
    expect(mapStickToSim(jumbo).segmentCount).toBe(9);
    expect(length(jumbo) / 9).toBeLessThan(width(jumbo));
    expect(wovenSegmentCount(jumbo, width(jumbo))).toBe(7);
    expect(length(jumbo) / 7).toBeGreaterThan(width(jumbo));
  });

  it('keeps the default for a stick crossed by nothing, and lowers it for a wider crossing stick', () => {
    expect(wovenSegmentCount(jumbo, 0)).toBe(9);
    // A jumbo stick across a standard one: 18 mm fits neither 12.7 mm (9) nor 16.3 mm (7).
    expect(wovenSegmentCount(standard, width(jumbo))).toBe(5);
  });

  it('steps down in twos, so a centred crossing stays on a segment centre', () => {
    for (const w of [0.5, 1, 1.5, 2, 2.5]) {
      expect(wovenSegmentCount(jumbo, w) % 2).toBe(mapStickToSim(jumbo).segmentCount % 2);
    }
  });

  it('keeps the default when no count down to the twisting-joint minimum fits', () => {
    // 3 cm across 15 cm: even 5 segments are exactly 3 cm, so nothing fits.
    expect(length(jumbo) / MIN_TWIST_SEGMENT_COUNT).toBeLessThanOrEqual(3);
    expect(wovenSegmentCount(jumbo, 3)).toBe(9);
  });

  it('rejects a crossing width that is not a finite number ≥ 0', () => {
    for (const w of [-0.1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => wovenSegmentCount(jumbo, w)).toThrow(RangeError);
    }
  });
});

describe("the woven bomb's segment count", () => {
  it('is the woven count for the presets', () => {
    expect(wovenBombSegmentCount(standard)).toBe(9);
    expect(wovenBombSegmentCount(mini)).toBe(7);
    expect(wovenBombSegmentCount(jumbo)).toBe(7);
  });

  it('keeps the default where the woven count leaves no room for crossings 3 segments out', () => {
    // 114 × 20 mm: 20 mm fits only on 5 segments (22.8 mm), where 3 segments out (68 mm) is past
    // the 57 mm half-length. The bomb keeps 9 segments, as before #99.
    const wide = { ...standard, name: 'Wide', widthMm: 20 };
    expect(wovenSegmentCount(wide, width(wide))).toBe(5);
    expect(wovenBombSegmentCount(wide)).toBe(9);
    expect(wovenBombSpacing(wide)).toBeCloseTo((3 * length(wide)) / 9, 12);
  });

  it.each([
    { ...standard, name: '114 × 20 mm', widthMm: 20 },
    { ...jumbo, name: '150 × 25 mm', widthMm: 25 },
    { ...mini, name: '65 × 10 mm', widthMm: 10 },
  ])('builds the bomb for a $name stick, every stick on the same count', (stick) => {
    const scene = new DemoScene({ preset: 'basket-weave', stick });
    try {
      const counts = scene.sticks.map((s) => s.stick.params.segmentCount);
      expect(new Set(counts)).toEqual(new Set([wovenBombSegmentCount(stick)]));
    } finally {
      scene.dispose();
    }
  });
});

describe("the woven bomb's spacing", () => {
  it('is three segments of the stick as woven', () => {
    expect(WOVEN_BOMB_CROSSING_SEGMENTS).toBe(3);
    expect(wovenBombSpacing(standard)).toBeCloseTo((3 * length(standard)) / 9, 12); // 38.0 mm
    expect(wovenBombSpacing(mini)).toBeCloseTo((3 * length(mini)) / 7, 12); // 27.9 mm
    expect(wovenBombSpacing(jumbo)).toBeCloseTo((3 * length(jumbo)) / 7, 12); // 64.3 mm
  });

  it('is BASKET_WEAVE for the standard stick', () => {
    const design = wovenBombDesign(standard);
    expect(design.definition).toBe(standard);
    design.sticks.forEach((s, i) => {
      const t = BASKET_WEAVE.sticks[i]!;
      expect(s.name).toBe(t.name);
      expect(s.heading).toBe(t.heading);
      expect(s.center.x).toBeCloseTo(t.center.x, 12);
      expect(s.center.z).toBeCloseTo(t.center.z, 12);
    });
    expect(design.crossings).toEqual(BASKET_WEAVE.crossings);
  });

  it("is the builder's basket weave description's spacing", () => {
    const d = basketWeaveDescription(jumbo);
    const xs = d.sticks.map((s) => s.pose.x).filter((x) => x > 0);
    expect(xs).toHaveLength(1);
    expect(xs[0]).toBeCloseTo(wovenBombSpacing(jumbo), 12);
  });
});

describe('buildWeave segment counts', () => {
  let world: PhysicsWorld | undefined;
  afterEach(() => {
    world?.dispose();
    world = undefined;
  });

  const build = (design: WeaveDesign, sim = {}) => {
    world = new PhysicsWorld();
    return buildWeave(world, design, { sim });
  };

  it('weaves jumbo sticks on 7 segments and standard ones on 9', () => {
    for (const s of build(wovenBombDesign(jumbo)).sticks) expect(s.params.segmentCount).toBe(7);
    world!.dispose();
    for (const s of build(wovenBombDesign(standard)).sticks) expect(s.params.segmentCount).toBe(9);
  });

  it("follows the widest stick crossing each one, so a mixed weave's sticks may differ", () => {
    // Standard rows across jumbo columns: 18 mm columns need the rows on 5 segments (22.8 mm),
    // while the rows' 10 mm fit the columns' default 16.7 mm segments.
    const base = basketWeave('mixed', 3, 4);
    const design: WeaveDesign = {
      ...base,
      sticks: base.sticks.map((s, i) => ({ ...s, definition: i < 3 ? standard : jumbo })),
    };
    const counts = build(design).sticks.map((s) => s.params.segmentCount);
    expect(counts).toEqual([5, 5, 5, 9, 9, 9]);
  });

  it('uses a segment count the caller gives for every stick', () => {
    for (const s of build(wovenBombDesign(jumbo), { segmentCount: 9 }).sticks) {
      expect(s.params.segmentCount).toBe(9);
    }
  });
});

describe("DemoScene's woven bomb", () => {
  it('builds jumbo sticks on 7 segments at the jumbo spacing; plain jumbo scenes keep 9', () => {
    const bomb = new DemoScene({ preset: 'basket-weave', stick: jumbo });
    try {
      for (const { stick } of bomb.sticks) expect(stick.params.segmentCount).toBe(7);
      const columnX = bomb.sticks.map((s) => s.spawnPosition.x).filter((x) => x > 1);
      expect(columnX).toHaveLength(1);
      expect(columnX[0]).toBeCloseTo(wovenBombSpacing(jumbo), 6);
    } finally {
      bomb.dispose();
    }
    const drop = new DemoScene({ stick: jumbo });
    try {
      expect(drop.sticks[0]!.stick.params.segmentCount).toBe(9);
    } finally {
      drop.dispose();
    }
  });
});
