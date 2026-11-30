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
  findCrossing,
  flipCrossing,
  sceneCrossingPairs,
  syncCrossings,
  unweaveScene,
  weaveScene,
} from './scene-crossings';
import { STICK_PRESETS } from './stick-definition';
import { mapStickToSim } from './stick-mapping';
import { planWeave, weaveDesignFromDescription } from './weave';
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
