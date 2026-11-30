// `SegmentedStick.readSegmentPoses` (#36): the packed, allocation-free pose read the render loop
// uses must hold exactly what `segmentPoses()` returns. Its allocation test is in
// `src/render/stick-frame.test.ts` (it needs Node's heap APIs, which `src/sim` is checked without).
import { afterEach, describe, expect, it } from 'vitest';
import { quatFromAxisAngle, vec3 } from './math';
import { SEGMENT_POSE_STRIDE } from './pose-buffer';
import { createStick, type SegmentedStick } from './stick-body';
import { DEFAULT_STICK } from './stick-definition';
import { stepFor } from './testing/helpers';
import { PhysicsWorld } from './world';

const worlds: PhysicsWorld[] = [];
afterEach(() => {
  for (const world of worlds.splice(0)) world.dispose();
});

/** A stick tilted off every axis and bending towards a rest shape, so every pose differs. */
function movingStick(torsion = false): SegmentedStick {
  const world = new PhysicsWorld({ gravity: vec3(0, -981, 0) });
  worlds.push(world);
  const stick = createStick(world, DEFAULT_STICK, {
    position: vec3(1, 20, -2),
    rotation: quatFromAxisAngle(vec3(0.3, 1, 0.2), 0.7),
    sim: { torsion },
  });
  stick.setRestAngles(stick.joints.map((_, i) => 0.03 * (i + 1)));
  return stick;
}

function expectBufferMatches(stick: SegmentedStick, buffer: Float64Array): void {
  stick.segmentPoses().forEach(({ position: p, rotation: q }, i) => {
    const o = i * SEGMENT_POSE_STRIDE;
    // Exact: both read the same Jolt getters, and a double holds a Jolt float exactly.
    expect(Array.from(buffer.subarray(o, o + SEGMENT_POSE_STRIDE))).toEqual([
      p.x,
      p.y,
      p.z,
      q.x,
      q.y,
      q.z,
      q.w,
    ]);
  });
}

describe('SegmentedStick.readSegmentPoses', () => {
  it.each([
    ['hinge joints', false],
    ['twisting joints', true],
  ])('writes exactly the poses segmentPoses() returns (%s)', (_name, torsion) => {
    const stick = movingStick(torsion);
    const buffer = new Float64Array(stick.segmentCount * SEGMENT_POSE_STRIDE);
    for (const seconds of [0, 0.01, 0.05]) {
      stepFor(stick.world, seconds);
      expect(stick.readSegmentPoses(buffer)).toBe(stick.segmentCount);
      expectBufferMatches(stick, buffer);
    }
  });

  it('reports the segment count and leaves the rest of a larger buffer alone', () => {
    const stick = movingStick();
    expect(stick.segmentCount).toBe(stick.segments.length);
    const used = stick.segmentCount * SEGMENT_POSE_STRIDE;
    const buffer = new Float64Array(used + 3).fill(-7);
    stick.readSegmentPoses(buffer);
    expect(Array.from(buffer.subarray(used))).toEqual([-7, -7, -7]);
    expectBufferMatches(stick, buffer);
  });

  it('rejects a buffer that is too short, and a removed stick', () => {
    const stick = movingStick();
    const short = new Float64Array(stick.segmentCount * SEGMENT_POSE_STRIDE - 1);
    expect(() => stick.readSegmentPoses(short)).toThrow(RangeError);
    stick.remove();
    expect(() =>
      stick.readSegmentPoses(new Float64Array(stick.segmentCount * SEGMENT_POSE_STRIDE)),
    ).toThrow(/removed/);
  });
});
