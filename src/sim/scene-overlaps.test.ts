// Sticks of a scene description that start inside each other (#49): crossing, touching and
// separated sticks, tilted and bent ones, woven scenes, and raising a stick clear. Pure data:
// no Jolt. Standard sticks: 11.4 cm × 1 cm × 0.2 cm, resting with their centre 0.1 cm up.
import { describe, expect, it } from 'vitest';
import {
  EMPTY_SCENE,
  MAX_SCENE_STICKS,
  addStick,
  duplicateStick,
  minimumHeight,
  updateStick,
  type SceneDescription,
  type StickPose,
} from './scene-description';
import {
  OVERLAP_TOLERANCE,
  RAISE_CLEARANCE,
  boxPenetration,
  raiseClear,
  sceneOverlaps,
  stickBoxes,
} from './scene-overlaps';
import { STICK_PRESETS } from './stick-definition';
import { syncCrossings } from './scene-crossings';
import { basketWeaveDescription } from './woven-scenes';

const STANDARD = STICK_PRESETS.standard;
const REST = minimumHeight(STANDARD, 0); // 0.1 cm
const THICKNESS = 2 * REST;
const HALF_PI = Math.PI / 2;

/** A plain scene of standard sticks at these poses (missing fields: lying flat at the origin). */
function scene(...poses: Partial<StickPose>[]): SceneDescription {
  let s = EMPTY_SCENE;
  for (const p of poses) {
    s = addStick(s, STANDARD, { x: 0, z: 0, height: REST, yaw: 0, tilt: 0, ...p }).scene;
  }
  return s;
}

describe('sceneOverlaps', () => {
  it('finds two sticks crossing at the same height, by a thickness', () => {
    const overlaps = sceneOverlaps(scene({}, { yaw: HALF_PI }));
    expect(overlaps).toHaveLength(1);
    expect(overlaps[0]).toMatchObject({ a: 'stick-1', b: 'stick-2', raise: 'stick-2' });
    expect(overlaps[0]!.depth).toBeCloseTo(THICKNESS, 9);
  });

  it('lets a stick rest on another: touching, or inside by less than the tolerance', () => {
    expect(sceneOverlaps(scene({}, { yaw: HALF_PI, height: REST + THICKNESS }))).toEqual([]);
    const shallow = REST + THICKNESS - OVERLAP_TOLERANCE / 2;
    expect(sceneOverlaps(scene({}, { yaw: HALF_PI, height: shallow }))).toEqual([]);
    const deeper = sceneOverlaps(scene({}, { yaw: HALF_PI, height: REST + THICKNESS - 0.02 }));
    expect(deeper).toHaveLength(1);
    expect(deeper[0]!.depth).toBeCloseTo(0.02, 9);
  });

  it('ignores separated sticks, and side by side ones that only touch', () => {
    expect(sceneOverlaps(scene({}, { z: 5 }))).toEqual([]);
    expect(sceneOverlaps(scene({}, { yaw: HALF_PI, x: 7 }))).toEqual([]);
    // 1 cm wide: centres 1 cm apart touch edge to edge, 0.9 cm apart overlap by 1 mm.
    expect(sceneOverlaps(scene({}, { z: 1 }))).toEqual([]);
    expect(sceneOverlaps(scene({}, { z: 0.9 }))[0]?.depth).toBeCloseTo(0.1, 9);
  });

  it('raises the higher stick of a pair, and the later one on a tie', () => {
    const low = scene({ height: REST + 0.05 }, { yaw: HALF_PI });
    expect(sceneOverlaps(low)[0]!.raise).toBe('stick-1');
    expect(sceneOverlaps(scene({}, { yaw: HALF_PI }))[0]!.raise).toBe('stick-2');
  });

  it('finds a tilted stick whose low end passes through another', () => {
    // Turned 90°, the stick's +x runs along −z; its tilted low (−x) end crosses z = 0 at
    // 5.4 cm from its centre, 0.24 cm up: its underside is below stick 1's top (0.2 cm).
    const tilt = Math.PI / 6;
    const height = minimumHeight(STANDARD, tilt);
    expect(sceneOverlaps(scene({}, { yaw: HALF_PI, tilt, height, z: -5.4 }))).toHaveLength(1);
    // Tilted the other way, that end is up in the air.
    expect(sceneOverlaps(scene({}, { yaw: HALF_PI, tilt: -tilt, height, z: -5.4 }))).toEqual([]);
  });

  it('follows a bent stick over its neighbour, or through it', () => {
    // An arch across stick 1: ends on the ground, centre raised by `offset`.
    const arch = (offset: number) => {
      const bend = [
        { at: 0, offset },
        { at: -5.7, offset: 0 },
        { at: 5.7, offset: 0 },
      ];
      const height = minimumHeight(STANDARD, 0, bend);
      return scene({}, { yaw: HALF_PI, height, bend });
    };
    // Raised 2.5 mm, the middle segment's underside clears stick 1's top by about 0.5 mm.
    expect(sceneOverlaps(arch(0.25))).toEqual([]);
    const through = sceneOverlaps(arch(0.1));
    expect(through).toHaveLength(1);
    expect(through[0]!.depth).toBeGreaterThan(0.05);
    // Bent sticks are their segments, laid on the bend.
    const stick = arch(0.25).sticks[1]!;
    expect(stickBoxes(stick).length).toBeGreaterThan(1);
  });

  it('finds the copy Duplicate makes of a turned stick (#12 offsets it along its length)', () => {
    const turned = updateStick(scene({}), 'stick-1', { pose: { yaw: HALF_PI } });
    const { scene: copied } = duplicateStick(turned, 'stick-1');
    expect(sceneOverlaps(copied).map((o) => [o.a, o.b])).toEqual([['stick-1', 'stick-2']]);
  });

  it('leaves out a woven scene’s crossings, but finds woven sticks placed on top of each other', () => {
    const basket = basketWeaveDescription(STANDARD);
    expect(sceneOverlaps(basket)).toEqual([]);
    // Stick 1 again, in the same place: the weave ignores the lift, so raising it is no help.
    const first = basket.sticks[0]!;
    const stacked = addStick(basket, STANDARD, { ...first.pose, height: first.pose.height + 3 });
    // As the builder does: the copy's crossings with the columns are listed (#78).
    const overlaps = sceneOverlaps(syncCrossings(stacked.scene));
    expect(overlaps).toHaveLength(1);
    expect(overlaps[0]).toMatchObject({ a: first.id, b: stacked.id });
    expect(overlaps[0]!.raise).toBeUndefined();
  });

  it('checks every pair of a full scene', () => {
    const poses = Array.from({ length: MAX_SCENE_STICKS }, (_, i) => ({
      yaw: (i * Math.PI) / MAX_SCENE_STICKS,
    }));
    const n = MAX_SCENE_STICKS;
    expect(sceneOverlaps(scene(...poses))).toHaveLength((n * (n - 1)) / 2);
  });
});

describe('boxPenetration', () => {
  it('is the overlap along the shallowest axis, and ≤ 0 when apart', () => {
    const [a] = stickBoxes(scene({}).sticks[0]!);
    // Side by side, 0.95 cm apart: 0.5 mm across their width, less than their thickness.
    const [b] = stickBoxes(scene({ z: 0.95 }).sticks[0]!);
    expect(boxPenetration(a!, b!)).toBeCloseTo(0.05, 9);
    const [far] = stickBoxes(scene({ z: 3 }).sticks[0]!);
    expect(boxPenetration(a!, far!)).toBeLessThanOrEqual(0);
  });
});

describe('raiseClear', () => {
  it('lifts a crossing stick to rest just on the other', () => {
    const crossed = scene({}, { yaw: HALF_PI });
    const height = raiseClear(crossed, 'stick-2')!;
    expect(height).toBeGreaterThan(REST + THICKNESS);
    expect(height).toBeLessThan(REST + THICKNESS + 3 * RAISE_CLEARANCE);
    const raised = updateStick(crossed, 'stick-2', { pose: { height } });
    expect(sceneOverlaps(raised)).toEqual([]);
  });

  it('keeps a stick that is already clear where it is', () => {
    const apart = scene({}, { z: 5 });
    expect(raiseClear(apart, 'stick-2')).toBe(REST);
  });

  it('clears every stick it would meet on the way up', () => {
    // Stick 3 crosses stick 1 on the ground and stick 2 resting on it.
    const stack = scene({}, { yaw: HALF_PI, height: REST + THICKNESS }, { yaw: Math.PI / 4 });
    const height = raiseClear(stack, 'stick-3')!;
    expect(height).toBeGreaterThan(REST + 2 * THICKNESS);
    expect(height).toBeLessThan(REST + 2 * THICKNESS + 5 * RAISE_CLEARANCE);
    expect(sceneOverlaps(updateStick(stack, 'stick-3', { pose: { height } }))).toEqual([]);
  });

  it('clears a tilted stick, no higher than lifting its lowest point over the other', () => {
    const tilt = Math.PI / 6;
    const tilted = scene(
      {},
      { yaw: HALF_PI, tilt, height: minimumHeight(STANDARD, tilt), z: -5.4 },
    );
    const before = tilted.sticks[1]!.pose.height;
    const height = raiseClear(tilted, 'stick-2')!;
    expect(height).toBeGreaterThan(before);
    // Bound: the whole stick above stick 1's top.
    expect(height).toBeLessThan(before + THICKNESS + 3 * RAISE_CLEARANCE);
    expect(sceneOverlaps(updateStick(tilted, 'stick-2', { pose: { height } }))).toEqual([]);
  });

  it('does not raise in a woven scene, and refuses unknown sticks', () => {
    const basket = basketWeaveDescription(STANDARD);
    expect(raiseClear(basket, 'stick-1')).toBeUndefined();
    expect(() => raiseClear(basket, 'stick-99')).toThrow(RangeError);
  });
});
