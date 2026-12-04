// The crossings of a woven scene description (#78): which pairs cross, keeping the list in step
// with the builder's edits, default orders, flipping, and plain ↔ woven. Pure data: no Jolt.
import { describe, expect, it } from 'vitest';
import {
  addStick,
  duplicateStick,
  isWoven,
  removeStick,
  restingPose,
  updateStick,
  type SceneDescription,
} from './scene-description';
import {
  crossingChanges,
  findCrossing,
  flipCrossing,
  planOverlap,
  sceneLap,
  sceneCrossingPairs,
  syncCrossings,
  unweaveScene,
  weaveScene,
} from './scene-crossings';
import { STICK_PRESETS } from './stick-definition';
import { mapStickToSim } from './stick-mapping';
import { planWeave, weaveDesignFromDescription } from './weave';
import { T_BAND_STICK, crowdedWeave, tBandWeave } from './testing/crowded-weave';
import { basketWeaveDescription } from './woven-scenes';

const STANDARD = STICK_PRESETS.standard;
const BASKET = basketWeaveDescription(STANDARD);

/** `planWeave` on `scene` (no Jolt): throws if its crossings do not match its geometry. */
function plan(scene: SceneDescription) {
  return planWeave(
    weaveDesignFromDescription(scene),
    scene.sticks.map((s) => {
      const p = mapStickToSim(s.definition);
      return {
        length: p.length,
        thickness: 2 * p.segmentHalfExtents.y,
        width: 2 * p.segmentHalfExtents.z,
      };
    }),
  );
}

const overOf = (scene: SceneDescription, a: string, b: string) => findCrossing(scene, a, b)?.over;

describe('sceneCrossingPairs', () => {
  it('finds the basket weave’s nine crossings, where planWeave does', () => {
    const pairs = sceneCrossingPairs(BASKET);
    expect(pairs).toHaveLength(9);
    const planned = plan(BASKET).crossings;
    for (const p of pairs) {
      const a = Number(p.a.slice(6)) - 1;
      const b = Number(p.b.slice(6)) - 1;
      const c = planned.find((x) => x.a === a && x.b === b)!;
      expect(c.sA).toBe(p.sA);
      expect(c.sB).toBe(p.sB);
    }
  });

  it('ignores sticks whose lines cross beyond an end, and parallel sticks', () => {
    const one = addStick({ ...BASKET, sticks: [], crossings: [] }, STANDARD, restingPose(STANDARD));
    // Parallel, 2 cm apart.
    const parallel = addStick(one.scene, STANDARD, restingPose(STANDARD, 0, 2));
    expect(sceneCrossingPairs(parallel.scene)).toEqual([]);
    // Across, but its centre 20 cm past stick-1's end (a standard stick is 11.4 cm long).
    const far = addStick(one.scene, STANDARD, restingPose(STANDARD, 26, 0, Math.PI / 2));
    expect(sceneCrossingPairs(far.scene)).toEqual([]);
  });
});

describe('syncCrossings', () => {
  it('leaves a plain scene, and a woven scene whose crossings already fit, unchanged', () => {
    const plain = addStick(unweaveScene(BASKET), STANDARD).scene;
    expect(syncCrossings(plain)).toBe(plain);
    expect(syncCrossings(BASKET)).toBe(BASKET);
  });

  it('lists an added stick’s crossings, continuing the checkerboard', () => {
    // "Add stick" in the basket weave: a row past the last stick (a column at z = 0), so between
    // rows 2 and 3, nearer row 3.
    const added = addStick(BASKET, STANDARD);
    const synced = syncCrossings(added.scene);
    expect(synced.crossings).toHaveLength(12);
    expect(synced.crossings!.slice(0, 9)).toEqual(BASKET.crossings); // kept as they were
    for (const column of ['stick-4', 'stick-5', 'stick-6']) {
      // Each column alternates: opposite of where it crosses row 3 (stick-3), its nearest.
      const atRow3 = overOf(BASKET, 'stick-3', column) === column;
      expect(overOf(synced, column, added.id) === column).toBe(!atRow3);
    }
    // ...and so the new row alternates along its own length too.
    const newOver = ['stick-4', 'stick-5', 'stick-6'].map(
      (c) => overOf(synced, c, added.id) === added.id,
    );
    expect(newOver).toEqual([false, true, false]);
    expect(() => plan(synced)).not.toThrow();
    expect(() => plan(added.scene)).toThrow(/cross, but the weave does not say which is over/);
  });

  it('lists a duplicated stick’s crossings', () => {
    const copy = duplicateStick(BASKET, 'stick-1');
    const synced = syncCrossings(copy.scene);
    expect(synced.crossings).toHaveLength(12);
    expect(() => plan(synced)).not.toThrow();
  });

  it('drops crossings a move ends and adds the ones it starts, keeping the rest', () => {
    // Column stick-4 moved off the rows' ends, then back across them further along.
    const off = syncCrossings(updateStick(BASKET, 'stick-4', { pose: { x: 80 } }));
    expect(off.crossings).toHaveLength(6);
    expect(off.crossings!.every((c) => c.a !== 'stick-4' && c.b !== 'stick-4')).toBe(true);
    expect(() => plan(off)).not.toThrow();
    const flipped = flipCrossing(BASKET, 'stick-1', 'stick-5');
    const moved = syncCrossings(updateStick(flipped, 'stick-4', { pose: { x: -5 } }));
    expect(moved.crossings).toHaveLength(9);
    expect(overOf(moved, 'stick-1', 'stick-5')).toBe(overOf(flipped, 'stick-1', 'stick-5'));
  });

  it('makes a woven scene plain when no sticks cross any more', () => {
    const two = removeStick(
      removeStick(removeStick(removeStick(BASKET, 'stick-2'), 'stick-3'), 'stick-5'),
      'stick-6',
    );
    expect(two.crossings).toHaveLength(1);
    const apart = syncCrossings(updateStick(two, 'stick-4', { pose: { x: 80 } }));
    expect(isWoven(apart)).toBe(false);
    expect(apart.crossings).toBeUndefined();
  });
});

describe('flipCrossing', () => {
  it('swaps which stick is over, and only there', () => {
    const before = overOf(BASKET, 'stick-2', 'stick-5');
    const flipped = flipCrossing(BASKET, 'stick-5', 'stick-2');
    expect(overOf(flipped, 'stick-2', 'stick-5')).toBe(
      before === 'stick-2' ? 'stick-5' : 'stick-2',
    );
    expect(flipped.crossings!.filter((c, i) => c !== BASKET.crossings![i])).toHaveLength(1);
    expect(flipCrossing(flipped, 'stick-2', 'stick-5').crossings).toEqual(BASKET.crossings);
    expect(() => plan(flipped)).not.toThrow();
    expect(() => flipCrossing(BASKET, 'stick-1', 'stick-2')).toThrow(/do not cross/);
  });
});

describe('weaveScene and unweaveScene', () => {
  it('weaves a plain scene of crossing sticks, alternating, and back', () => {
    const plain = unweaveScene(BASKET);
    expect(isWoven(plain)).toBe(false);
    const woven = weaveScene(plain);
    expect(woven.crossings).toHaveLength(9);
    expect(() => plan(woven)).not.toThrow();
    // Alternating along every stick: a checkerboard, as the basket weave is (or its mirror).
    const sameAsBasket = BASKET.crossings!.map((c) => overOf(woven, c.a, c.b) === c.over);
    expect(new Set(sameAsBasket).size).toBe(1);
    expect(unweaveScene(woven).crossings).toBeUndefined();
  });

  it('leaves a scene in which no sticks cross plain', () => {
    const one = addStick(unweaveScene(BASKET), STANDARD, restingPose(STANDARD, 50, 50));
    const apart = { ...one.scene, sticks: one.scene.sticks.slice(-1) };
    expect(weaveScene(apart)).toBe(apart);
  });
});

describe('a run of edits (the builder’s field typing)', () => {
  it('keeps the orders from before the run, through a step that parts the sticks', () => {
    const flipped = flipCrossing(BASKET, 'stick-1', 'stick-4');
    // Typing a column's x from −3.8 to 80 and back: part-way, it crosses nothing.
    const away = syncCrossings(
      updateStick(flipped, 'stick-4', { pose: { x: 80 } }),
      flipped.crossings,
    );
    expect(away.crossings).toHaveLength(6);
    const back = syncCrossings(
      updateStick(away, 'stick-4', { pose: { x: flipped.sticks[3]!.pose.x } }),
      flipped.crossings,
    );
    expect(back.crossings).toEqual(flipped.crossings);
    // Synced step by step instead, the flip would be lost to the default order.
    const stepwise = syncCrossings(
      updateStick(away, 'stick-4', { pose: { x: flipped.sticks[3]!.pose.x } }),
    );
    expect(overOf(stepwise, 'stick-1', 'stick-4')).not.toBe(overOf(flipped, 'stick-1', 'stick-4'));
  });

  it('re-weaves a scene a step made plain, with its old orders', () => {
    const pair = syncCrossings(weaveScene(twoSticks()));
    const flipped = flipCrossing(pair, 'stick-1', 'stick-2');
    const apart = syncCrossings(
      updateStick(flipped, 'stick-2', { pose: { x: 30 } }),
      flipped.crossings,
    );
    expect(isWoven(apart)).toBe(false);
    const back = syncCrossings(
      updateStick(apart, 'stick-2', { pose: { x: 0 } }),
      flipped.crossings,
    );
    expect(back.crossings).toEqual(flipped.crossings);
  });
});

describe('default orders', () => {
  it('puts the earlier stick over when nothing nearby decides', () => {
    expect(weaveScene(twoSticks()).crossings).toEqual([
      { a: 'stick-1', b: 'stick-2', over: 'stick-1' },
    ]);
  });

  it('alternates a new crossing against the nearest one along an existing stick', () => {
    // Stick 1 along x; sticks 2 and 3 across it at x = −3 and x = +3; then stick 4 across it at
    // x = 1, nearer stick 3's crossing.
    let scene = twoSticks(-3);
    scene = addStick(scene, STANDARD, restingPose(STANDARD, 3, 0, Math.PI / 2)).scene;
    scene = weaveScene(scene);
    // Over at x = −3 (the tie-break), so under at x = 3.
    expect(overOf(scene, 'stick-1', 'stick-2')).toBe('stick-1');
    expect(overOf(scene, 'stick-1', 'stick-3')).toBe('stick-3');
    const added = syncCrossings(
      addStick(scene, STANDARD, restingPose(STANDARD, 1, 0, Math.PI / 2)).scene,
    );
    // Stick 1 is under at x = 3, so over at x = 1; stick 4 has no other crossing.
    expect(overOf(added, 'stick-1', 'stick-4')).toBe('stick-1');
    expect(() => plan(added)).not.toThrow();
  });

  it('works for a diagonal (non-grid) layout', () => {
    // Three sticks at 0°, 60° and 120° through nearby centres: a triangle of crossings. Its sides
    // are about 2 cm: a third of that (centres ±0.5, 0.3 cm) planned heights of ~1e6 cm, which
    // `planWeave` now refuses (#119).
    const triangle = (spread: number) => {
      let scene = addStick(
        unweaveScene({ ...BASKET, sticks: [] }),
        STANDARD,
        restingPose(STANDARD),
      ).scene;
      scene = addStick(
        scene,
        STANDARD,
        restingPose(STANDARD, 0.5 * spread, 0.3 * spread, Math.PI / 3),
      ).scene;
      scene = addStick(
        scene,
        STANDARD,
        restingPose(STANDARD, -0.5 * spread, 0.3 * spread, (2 * Math.PI) / 3),
      ).scene;
      return weaveScene(scene);
    };
    const tight = triangle(1);
    expect(tight.crossings).toHaveLength(3);
    expect(() => plan(tight)).toThrow(/too steeply/);
    const woven = triangle(3);
    expect(woven.crossings).toHaveLength(3);
    expect(() => plan(woven)).not.toThrow();
    // Each stick goes over at one of its two crossings and under at the other, where it can.
    const overs = ['stick-1', 'stick-2', 'stick-3'].map(
      (id) => woven.crossings!.filter((c) => c.over === id).length,
    );
    expect(overs.reduce((a, b) => a + b, 0)).toBe(3);
  });
});

describe('crossingChanges', () => {
  it('counts the pairs added and dropped, ignoring order and which is over', () => {
    const flipped = flipCrossing(BASKET, 'stick-1', 'stick-4');
    expect(crossingChanges(BASKET, flipped)).toEqual({ added: 0, dropped: 0 });
    const added = syncCrossings(addStick(BASKET, STANDARD).scene);
    expect(crossingChanges(BASKET, added)).toEqual({ added: 3, dropped: 0 });
    expect(crossingChanges(added, removeStick(added, 'stick-4'))).toEqual({ added: 0, dropped: 4 });
  });
});

/** Two standard sticks crossing at right angles at the origin; stick 2 at x = `x2`. */
function twoSticks(x2 = 0): SceneDescription {
  const one = addStick(unweaveScene({ ...BASKET, sticks: [] }), STANDARD, restingPose(STANDARD));
  return addStick(one.scene, STANDARD, restingPose(STANDARD, x2, 0, Math.PI / 2)).scene;
}

describe('planOverlap (#149)', () => {
  const L = 11.4;
  const W = 1;
  const stick = (x: number, z: number, heading: number) => ({
    center: { x, z },
    heading,
    length: L,
    width: W,
  });
  const HALF_PI = Math.PI / 2;

  it('measures a lengthwise lap of collinear sticks', () => {
    // Centres 10 cm apart along x: the ends overlap by 1.4 cm; across, by the full width.
    expect(planOverlap(stick(0, 0, 0), stick(10, 0, 0))).toBeCloseTo(1, 12);
    expect(planOverlap(stick(0, 0, 0), stick(11, 0, 0))).toBeCloseTo(0.4, 12);
    // Turned end for end is the same stick in plan view.
    expect(planOverlap(stick(0, 0, 0), stick(11, 0, Math.PI))).toBeCloseTo(0.4, 12);
    // End to end, just touching, and apart.
    expect(planOverlap(stick(0, 0, 0), stick(L, 0, 0))).toBeCloseTo(0, 12);
    expect(planOverlap(stick(0, 0, 0), stick(L + 1, 0, 0))).toBeLessThan(0);
  });

  it('measures side-by-side parallel sticks across their width', () => {
    expect(planOverlap(stick(0, 0, 0), stick(0, 0.7, 0))).toBeCloseTo(0.3, 12);
    expect(planOverlap(stick(0, 0, 0), stick(0, W, 0))).toBeCloseTo(0, 12);
    expect(planOverlap(stick(0, 0, 0), stick(0, 3, 0))).toBeCloseTo(-2, 12);
  });

  it('finds a T, where one stick’s end reaches into another’s side', () => {
    // Stick b along z, its end 0.2 cm into a's 1 cm width, short of a's centreline.
    const b = stick(0, L / 2 + W / 2 - 0.2, HALF_PI);
    expect(planOverlap(stick(0, 0, 0), b)).toBeCloseTo(0.2, 12);
  });

  it('is symmetric, and turns with the pair', () => {
    const a = stick(1, 2, 0.3);
    const b = stick(4, 5, 1.1);
    expect(planOverlap(a, b)).toBeCloseTo(planOverlap(b, a), 12);
    // The collinear lap, turned 37° about the origin.
    const t = (37 * Math.PI) / 180;
    // A heading of t points along (cos t, −sin t) in (x, z) (`planDirection`).
    const turned = stick(11 * Math.cos(t), -11 * Math.sin(t), t);
    expect(planOverlap(stick(0, 0, t), turned)).toBeCloseTo(0.4, 12);
  });
});

describe('a woven scene with sticks lying on each other (#149)', () => {
  it('refuses a copy of a column laid along it, which laps the original along its length', () => {
    // A column of the basket weave runs along z; a copy 2 cm further along z (where Duplicate
    // put it before #160) lies along the column, overlapping it by most of a length.
    const column = BASKET.sticks[3]!;
    expect(column.pose.yaw).toBeCloseTo(Math.PI / 2, 12);
    const copied = syncCrossings(
      addStick(BASKET, column.definition, { ...column.pose, z: column.pose.z + 2 }).scene,
    );
    const copy = copied.sticks.at(-1)!.id;
    expect(() => plan(copied)).toThrow(/lie on each other without crossing/);
    // Moved off the weave's end, clear of the column and every row, it plans.
    const moved = syncCrossings(
      updateStick(copied, copy, { pose: { x: column.pose.x + 2, z: column.pose.z + 20 } }),
    );
    expect(() => plan(moved)).not.toThrow();
  });

  it('still plans a row’s Duplicate between the rows, beside the one it copies', () => {
    const copied = syncCrossings(duplicateStick(BASKET, BASKET.sticks[0]!.id).scene);
    expect(copied.crossings!.length).toBeGreaterThan(BASKET.crossings!.length);
    expect(() => plan(copied)).not.toThrow();
  });
});

describe('Duplicate and Add stick in a woven scene land clear of the other sticks (#160)', () => {
  const CROWDED = crowdedWeave();
  const layouts: readonly (readonly [string, SceneDescription])[] = [
    ...(['standard', 'jumbo', 'mini'] as const).flatMap((preset) =>
      [3, 2].map(
        (count) =>
          [
            `${count}×${count} basket, ${preset} sticks`,
            basketWeaveDescription(STICK_PRESETS[preset], count),
          ] as const,
      ),
    ),
    ['the crowded weave (#119)', CROWDED],
  ];

  describe.each(layouts)('%s', (_name, layout) => {
    it('plans as laid out', () => {
      expect(() => plan(layout)).not.toThrow();
    });

    it.each(layout.sticks.map((s) => s.id))('plans a Duplicate of %s', (id) => {
      const { scene, id: copy } = duplicateStick(layout, id);
      const synced = syncCrossings(scene);
      if (layout === CROWDED && id === 'stick-5') {
        // The crowded weave's one column: beside it, 2 cm either side, the copy no longer laps
        // anything, but crosses the four rows 2 cm from where the column does, too close for a
        // gentle bend. The builder places by the lap rule only (`planWeave` runs in the
        // physics worker), so this one is still refused, for the bend.
        expect(() => plan(synced)).toThrow(/bend too steeply/);
        return;
      }
      expect(() => plan(synced)).not.toThrow();
      expect(scene.sticks.find((s) => s.id === copy)!.pose.yaw).toBe(
        layout.sticks.find((s) => s.id === id)!.pose.yaw,
      );
    });

    it('plans an added stick', () => {
      const { scene } = addStick(layout, layout.sticks[0]!.definition);
      expect(() => plan(syncCrossings(scene))).not.toThrow();
    });
  });

  it('puts a column’s copy beside it, at right angles to its heading', () => {
    const column = BASKET.sticks[3]!;
    const { scene, id } = duplicateStick(BASKET, column.id);
    const copy = scene.sticks.find((s) => s.id === id)!.pose;
    // A column runs along z, so beside it is along x: same z, x one width plus 1 cm or more away.
    expect(copy.z).toBeCloseTo(column.pose.z, 9);
    expect(Math.abs(copy.x - column.pose.x)).toBeGreaterThanOrEqual(2 - 1e-9);
  });

  it('tries the other side of the original when the first is not clear', () => {
    // The basket's middle row (stick-2, along x) with a stick lying along it 2 cm towards +z:
    // its copy goes 2 cm towards −z instead.
    const row = BASKET.sticks[1]!;
    const blocked = addStick(BASKET, STANDARD, { ...row.pose, z: row.pose.z + 2 }).scene;
    const { scene, id } = duplicateStick(blocked, row.id);
    expect(scene.sticks.find((s) => s.id === id)!.pose).toMatchObject({
      x: row.pose.x,
      z: row.pose.z - 2,
    });
  });

  it('keeps a turned stick’s exact z (no rounding noise from cos 90°)', () => {
    const column = BASKET.sticks[3]!;
    const { scene, id } = duplicateStick(BASKET, column.id);
    expect(scene.sticks.find((s) => s.id === id)!.pose.z).toBe(column.pose.z);
  });

  it('skips spots past ±90 cm, and falls back to the first spot when none is clear', () => {
    // Row stick-1 along x at z = 85, woven with a column across it. Its copy goes along z, to
    // z = 87, 83, 89, 81, 91, 79, … Rows at every odd z from 5 to 83 block the −z side as far as
    // the search goes; blockers at 87 and 89 leave only 91 and beyond, past the ±90 cm limit.
    const row = restingPose(STANDARD, 0, 85);
    let scene = weaveScene(
      addStick(
        addStick({ ...BASKET, sticks: [], crossings: [] }, STANDARD, row).scene,
        STANDARD,
        restingPose(STANDARD, 0, 85, Math.PI / 2),
      ).scene,
    );
    for (let z = 5; z <= 83; z += 2) {
      scene = addStick(scene, STANDARD, restingPose(STANDARD, 0, z)).scene;
    }
    expect(isWoven(scene)).toBe(true);
    const copyZ = (s: SceneDescription) => {
      const { scene: copied, id } = duplicateStick(s, 'stick-1');
      return copied.sticks.find((c) => c.id === id)!.pose.z;
    };
    scene = addStick(scene, STANDARD, restingPose(STANDARD, 0, 87)).scene;
    expect(copyZ(scene)).toBe(89); // the first clear spot
    scene = addStick(scene, STANDARD, restingPose(STANDARD, 0, 89)).scene;
    // 91 is clear but out of bounds: the copy falls back to 87, which the builder refuses.
    expect(copyZ(scene)).toBe(87);
  });

  it('keeps Add stick where it was when that spot is clear (the basket continues)', () => {
    const last = BASKET.sticks.at(-1)!;
    const { scene } = addStick(BASKET, STANDARD);
    expect(scene.sticks.at(-1)!.pose).toMatchObject({ x: 0, z: last.pose.z + 2 });
  });
});

describe('sceneLap: sticks lying on each other in a woven scene (#166)', () => {
  const T_BAND = tBandWeave();
  /** {@link T_BAND} with the column at `x`, crossings kept in step as the builder keeps them. */
  const columnAt = (x: number) =>
    syncCrossings(updateStick(T_BAND, T_BAND_STICK, { pose: { x } }), T_BAND.crossings);

  it('finds none in a weave that plans', () => {
    expect(sceneLap(T_BAND)).toBeUndefined();
    expect(() => plan(T_BAND)).not.toThrow();
  });

  it('agrees with planWeave on every step across the band past a stick’s end', () => {
    let lapping = 0;
    for (let mm = 50; mm <= 66; mm++) {
      const scene = columnAt(mm / 10);
      expect(isWoven(scene)).toBe(true);
      const lap = sceneLap(scene);
      if (lap) {
        lapping++;
        expect(lap).toEqual({ a: 'stick-1', b: T_BAND_STICK });
        expect(() => plan(scene), `x = ${mm} mm`).toThrow(/lie on each other without crossing/);
      } else {
        expect(() => plan(scene), `x = ${mm} mm`).not.toThrow();
      }
    }
    // A band about 4 mm wide, from where the column passes the rows' ends.
    expect(lapping).toBeGreaterThanOrEqual(4);
    expect(lapping).toBeLessThanOrEqual(5);
    for (const x of [5.8, 6, 6.1]) expect(sceneLap(columnAt(x))).toBeDefined();
    for (const x of [5.6, 6.2]) expect(sceneLap(columnAt(x))).toBeUndefined();
  });

  it('looks only at pairs with the stick given', () => {
    const scene = columnAt(6);
    expect(sceneLap(scene, T_BAND_STICK)).toEqual({ a: 'stick-1', b: T_BAND_STICK });
    expect(sceneLap(scene, 'stick-1')).toBeDefined();
    expect(sceneLap(scene, 'stick-2')).toEqual({ a: 'stick-2', b: T_BAND_STICK });
    // Stick 4 still crosses the column, and laps nothing.
    expect(sceneLap(scene, 'stick-4')).toBeUndefined();
  });

  it('finds none in a plain scene, whatever lies on what', () => {
    expect(sceneLap(unweaveScene(columnAt(6)))).toBeUndefined();
  });
});
