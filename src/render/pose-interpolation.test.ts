// Pose interpolation (#30): the blend math, the display-time weight, and the snap rules, on a
// scripted pose source whose poses are a known function of the frame number.
import { describe, expect, it } from 'vitest';
import { FixedStepLoop } from '../sim/loop';
import { normalizeVec3, quatFromAxisAngle, vec3, type Quat } from '../sim/math';
import { SEGMENT_POSE_STRIDE } from '../sim/pose-buffer';
import { FRAME_DT } from '../sim/world';
import {
  MAX_INTERPOLATED_FRAMES,
  SegmentPoseInterpolator,
  blendPoses,
  type SegmentPoseReader,
} from './pose-interpolation';

const AXIS = normalizeVec3(vec3(0.3, 1, 0.2));
/** Radians per frame the scripted stick turns. */
const SPIN = 0.01;

function packed(...poses: { x: number; q: Quat }[]): Float64Array {
  const out = new Float64Array(poses.length * SEGMENT_POSE_STRIDE);
  poses.forEach(({ x, q }, i) => {
    out.set([x, 2 * x, -x, q.x, q.y, q.z, q.w], i * SEGMENT_POSE_STRIDE);
  });
  return out;
}

/** Two segments that move 1 cm and turn {@link SPIN} per frame: the pose at any (fractional) frame. */
function poseAt(frame: number): Float64Array {
  return packed(
    { x: frame, q: quatFromAxisAngle(AXIS, SPIN * frame) },
    { x: 10 + frame, q: quatFromAxisAngle(AXIS, 0.5 + SPIN * frame) },
  );
}

/** A source standing at `frame` (set by the test), counting its reads. */
function scripted() {
  const state = { frame: 0, reads: 0 };
  const source: SegmentPoseReader = {
    readSegmentPoses(out) {
      state.reads++;
      out.set(poseAt(state.frame));
      return 2;
    },
  };
  return { state, source };
}

function expectPoses(actual: Float64Array, expected: Float64Array, digits = 9): void {
  expect(actual.length).toBe(expected.length);
  actual.forEach((value, i) => expect(value).toBeCloseTo(expected[i]!, digits));
}

describe('blendPoses (#30)', () => {
  it('lerps positions and nlerps rotations, keeping them unit length', () => {
    const a = poseAt(0);
    const b = poseAt(10);
    const out = new Float64Array(a.length);
    blendPoses(a, b, 0.5, 2, out);
    // At t = ½ nlerp is exactly slerp's midpoint.
    expectPoses(out, poseAt(5));
    blendPoses(a, b, 0.3, 2, out);
    for (let o = 0; o < out.length; o += SEGMENT_POSE_STRIDE) {
      expect(out[o]).toBeCloseTo(0.3 * b[o]! + 0.7 * a[o]!, 12);
      expect(Math.hypot(out[o + 3]!, out[o + 4]!, out[o + 5]!, out[o + 6]!)).toBeCloseTo(1, 12);
    }
    // 0.3 of the way round, to within nlerp's error over 0.1 rad (far below a visible angle).
    expectPoses(out, poseAt(3), 5);
  });

  it('takes the shorter arc when the quaternions are on opposite hemispheres', () => {
    const a = poseAt(0);
    const b = poseAt(10);
    const flipped = b.slice();
    for (let o = 0; o < flipped.length; o += SEGMENT_POSE_STRIDE) {
      for (let k = 3; k < 7; k++) flipped[o + k] = -flipped[o + k]!;
    }
    const out = new Float64Array(a.length);
    blendPoses(a, flipped, 0.5, 2, out);
    expectPoses(out, poseAt(5));
  });

  it('returns the end poses at t = 0 and t = 1', () => {
    const a = poseAt(2);
    const b = poseAt(7);
    const out = new Float64Array(a.length);
    blendPoses(a, b, 0, 2, out);
    expectPoses(out, a, 12);
    blendPoses(a, b, 1, 2, out);
    expectPoses(out, b, 12);
  });
});

describe('SegmentPoseInterpolator (#30)', () => {
  it('snaps on the first update', () => {
    const { state, source } = scripted();
    state.frame = 40;
    const interpolator = new SegmentPoseInterpolator(2);
    expect(interpolator.update(source, 40, 0.5)).toBe(2);
    expectPoses(interpolator.output, poseAt(40));
  });

  it('draws one frame behind the latest, α of the way from the previous frame', () => {
    const { state, source } = scripted();
    const interpolator = new SegmentPoseInterpolator(2);
    interpolator.update(source, 0, 0);
    state.frame = 1;
    interpolator.update(source, 1, 0);
    expectPoses(interpolator.output, poseAt(0));
    interpolator.update(source, 1, 0.6);
    expectPoses(interpolator.output, poseAt(0.6), 6);
    expect(state.reads).toBe(2); // no new frame, no new read
  });

  it('keeps the same one-frame lag when several frames arrive at once', () => {
    const { state, source } = scripted();
    const interpolator = new SegmentPoseInterpolator(2);
    interpolator.update(source, 0, 0);
    state.frame = 4; // a 60 Hz display frame at 1×
    interpolator.update(source, 4, 0.5);
    // Display time 4 − 1 + 0.5 = 3.5, between the buffered frames 0 and 4.
    expectPoses(interpolator.output, poseAt(3.5), 5);
  });

  it('snaps while paused (no α), rereading poses even on the same frame', () => {
    const { state, source } = scripted();
    const interpolator = new SegmentPoseInterpolator(2);
    interpolator.update(source, 0, 0);
    state.frame = 1; // a Step
    interpolator.update(source, 1, undefined);
    expectPoses(interpolator.output, poseAt(1));
    // The same frame number with different poses (e.g. an edit while paused) still shows.
    state.frame = 3;
    interpolator.update(source, 1, undefined);
    expectPoses(interpolator.output, poseAt(3));
  });

  it('snaps after snap() (Reset, restore), then interpolates from there', () => {
    const { state, source } = scripted();
    const interpolator = new SegmentPoseInterpolator(2);
    interpolator.update(source, 0, 0);
    state.frame = 1;
    interpolator.update(source, 1, 0.5);
    // A restore to the frame number already drawn, with other poses.
    state.frame = 20;
    interpolator.snap();
    interpolator.update(source, 1, 0.5);
    expectPoses(interpolator.output, poseAt(20));
    state.frame = 21;
    interpolator.update(source, 2, 0.5);
    expectPoses(interpolator.output, poseAt(20.5), 6);
  });

  it('snaps when the frame number goes backwards', () => {
    const { state, source } = scripted();
    const interpolator = new SegmentPoseInterpolator(2);
    state.frame = 50;
    interpolator.update(source, 50, 0);
    state.frame = 10;
    interpolator.update(source, 10, 0.5);
    expectPoses(interpolator.output, poseAt(10));
  });

  it('snaps when more frames arrive than one display frame runs', () => {
    const { state, source } = scripted();
    const interpolator = new SegmentPoseInterpolator(2);
    interpolator.update(source, 0, 0);
    state.frame = MAX_INTERPOLATED_FRAMES;
    interpolator.update(source, MAX_INTERPOLATED_FRAMES, 0);
    expectPoses(interpolator.output, poseAt(MAX_INTERPOLATED_FRAMES - 1), 4);
    state.frame = 2 * MAX_INTERPOLATED_FRAMES + 1;
    interpolator.update(source, 2 * MAX_INTERPOLATED_FRAMES + 1, 0);
    expectPoses(interpolator.output, poseAt(2 * MAX_INTERPOLATED_FRAMES + 1));
  });

  it('changes the drawn pose on every 60 Hz display frame at 0.05×, continuously', () => {
    const { state, source } = scripted();
    const loop = new FixedStepLoop({
      frameDt: FRAME_DT,
      step: () => state.frame++,
      timeScale: 0.05,
    });
    const interpolator = new SegmentPoseInterpolator(2);
    interpolator.update(source, state.frame, loop.alpha);
    // A snap has no earlier frame to blend from, so it holds until the next frame (5 display
    // frames at 0.05×), as drawing the latest frame always did; then the drawn time catches up.
    for (let display = 0; display < 5; display++) {
      loop.advance(1 / 60);
      interpolator.update(source, state.frame, loop.alpha);
    }
    expect(state.frame).toBe(1);
    let previous = interpolator.output[0]!;
    const changes: number[] = [];
    for (let display = 0; display < 120; display++) {
      loop.advance(1 / 60);
      interpolator.update(source, state.frame, loop.alpha);
      changes.push(interpolator.output[0]! - previous);
      previous = interpolator.output[0]!;
    }
    expect(state.frame).toBe(25); // 1 + 2 s at 0.05× of 1/240 s frames
    // Every display frame moves 0.2 of a frame's 1 cm: smooth, never a held frame or a jump.
    expect(Math.min(...changes)).toBeGreaterThan(0.19);
    expect(Math.max(...changes)).toBeLessThan(0.21);
  });
});
