// The replay recorder (#29): the ring buffer, the memory plan, and recording a real world.
import { afterEach, describe, expect, it } from 'vitest';
import { DemoScene } from './demo-scene';
import { quatFromAxisAngle, vec3 } from './math';
import { SEGMENT_POSE_STRIDE } from './pose-buffer';
import {
  DEFAULT_REPLAY_SECONDS,
  MAX_SAMPLE_INTERVAL,
  PRESS_POINT_STRIDE,
  PoseRecorder,
  PoseRingBuffer,
  planRecording,
  type ReplayedPressPointState,
  type SampleSpan,
} from './pose-recorder';
import { createStick } from './stick-body';
import { DEFAULT_STICK } from './stick-definition';
import { stepFor } from './testing/helpers';
import { FRAME_DT, PhysicsWorld } from './world';

/** Float32 storage of cm-scale positions: ≈ 1e-6 relative. */
const FLOAT32_TOLERANCE = 1e-4;

const span = (): SampleSpan => ({ lower: 0, upper: 0, alpha: 0 });

describe('PoseRingBuffer', () => {
  function filled(capacity: number, times: number[]): PoseRingBuffer {
    const buffer = new PoseRingBuffer(2, capacity);
    for (const t of times) {
      const o = buffer.push(t);
      buffer.data[o] = t * 10;
      buffer.data[o + 1] = -t;
    }
    return buffer;
  }
  const values = (b: PoseRingBuffer) =>
    Array.from({ length: b.length }, (_, k) => [b.timeAt(k), b.data[b.offsetOf(k)]]);

  it('keeps samples oldest first until full', () => {
    const b = filled(4, [1, 2, 3]);
    expect(b.length).toBe(3);
    expect(values(b)).toEqual([
      [1, 10],
      [2, 20],
      [3, 30],
    ]);
    expect(b.oldestTime).toBe(1);
    expect(b.newestTime).toBe(3);
  });

  it('overwrites the oldest sample once full, keeping order across the wrap', () => {
    const b = filled(3, [1, 2, 3, 4, 5]);
    expect(b.length).toBe(3);
    expect(values(b)).toEqual([
      [3, 30],
      [4, 40],
      [5, 50],
    ]);
  });

  it('preallocates: data and times never grow', () => {
    const b = new PoseRingBuffer(7, 100);
    const data = b.data;
    for (let i = 0; i < 1000; i++) b.push(i);
    expect(b.data).toBe(data);
    expect(b.byteLength).toBe(7 * 100 * 4 + 100 * 8);
  });

  it('locates a time between its neighbours, across the wrap', () => {
    const b = filled(4, [0, 1, 2, 3, 4, 5]); // holds 2..5
    expect(b.locate(3.25, span())).toEqual({ lower: 1, upper: 2, alpha: 0.25 });
    expect(b.timeAt(1)).toBe(3);
    expect(b.locate(4, span())).toEqual({ lower: 2, upper: 3, alpha: 0 });
  });

  it('clamps to the ends and returns undefined when empty', () => {
    const b = filled(4, [1, 2]);
    expect(b.locate(-5, span())).toEqual({ lower: 0, upper: 0, alpha: 0 });
    expect(b.locate(99, span())).toEqual({ lower: 1, upper: 1, alpha: 0 });
    b.clear();
    expect(b.length).toBe(0);
    expect(b.locate(1, span())).toBeUndefined();
    expect(b.oldestTime).toBeNaN();
  });

  it('rejects times that do not increase and bad sizes', () => {
    const b = filled(4, [1]);
    expect(() => b.push(1)).toThrow(RangeError);
    expect(() => b.push(0.5)).toThrow(RangeError);
    expect(() => new PoseRingBuffer(3, 1)).toThrow(RangeError);
    expect(() => new PoseRingBuffer(1.5, 4)).toThrow(RangeError);
    expect(() => b.timeAt(1)).toThrow(RangeError);
  });
});

describe('planRecording', () => {
  it('samples every frame for the whole duration when it fits', () => {
    const plan = planRecording(100, FRAME_DT, { seconds: 10, maxBytes: 1e9 });
    expect(plan.sampleInterval).toBe(1);
    expect(plan.capacity).toBe(2401);
    expect(plan.seconds).toBeCloseTo(10, 9);
    expect(plan.bytes).toBe(2401 * (100 * 4 + 8));
  });

  it('samples less often, then shortens the window, to stay under the memory cap', () => {
    const perSample = 1000 * 4 + 8;
    const sparse = planRecording(1000, FRAME_DT, { seconds: 10, maxBytes: 1300 * perSample });
    expect(sparse.sampleInterval).toBe(2);
    expect(sparse.seconds).toBeCloseTo(10, 9);
    const short = planRecording(1000, FRAME_DT, { seconds: 10, maxBytes: 101 * perSample });
    expect(short.sampleInterval).toBe(MAX_SAMPLE_INTERVAL);
    expect(short.capacity).toBe(101);
    expect(short.seconds).toBeCloseTo((100 * MAX_SAMPLE_INTERVAL) / 240, 9);
    expect(short.bytes).toBeLessThanOrEqual(101 * perSample);
  });

  it('rejects limits it cannot meet', () => {
    expect(() => planRecording(10, FRAME_DT, { seconds: 0 })).toThrow(RangeError);
    expect(() => planRecording(10, FRAME_DT, { maxBytes: 10 })).toThrow(RangeError);
  });
});

describe('PoseRecorder', () => {
  const worlds: PhysicsWorld[] = [];
  afterEach(() => {
    for (const w of worlds.splice(0)) w.dispose();
  });

  function fallingStick() {
    const world = new PhysicsWorld({ gravity: vec3(0, -981, 0) });
    worlds.push(world);
    const stick = createStick(world, DEFAULT_STICK, {
      position: vec3(0, 30, 0),
      rotation: quatFromAxisAngle(vec3(0.3, 1, 0.2), 0.7),
    });
    stick.setRestAngles(stick.joints.map((_, i) => 0.03 * (i + 1)));
    return { world, stick };
  }

  it('records every frame and reads back exactly the poses of a recorded frame', () => {
    const { world, stick } = fallingStick();
    const recorder = new PoseRecorder(world, { sticks: [stick] });
    const live = new Float64Array(stick.segmentCount * SEGMENT_POSE_STRIDE);
    const replayed = new Float64Array(live.length);
    stepFor(world, 0.05);
    const t = world.time;
    stick.readSegmentPoses(live);
    stepFor(world, 0.05);
    expect(recorder.sampleCount).toBe(24);
    expect(recorder.startTime).toBeCloseTo(FRAME_DT, 12);
    expect(recorder.endTime).toBeCloseTo(world.time, 12);
    expect(recorder.readStick(0, t, replayed)).toBe(stick.segmentCount);
    live.forEach((v, i) => expect(replayed[i]).toBeCloseTo(v, 4));
    recorder.dispose();
  });

  it('interpolates between frames: positions linearly, rotations as unit quaternions', () => {
    const { world, stick } = fallingStick();
    const recorder = new PoseRecorder(world, { sticks: [stick] });
    const a = new Float64Array(stick.segmentCount * SEGMENT_POSE_STRIDE);
    const b = new Float64Array(a.length);
    const mid = new Float64Array(a.length);
    stepFor(world, 0.1);
    const t0 = world.time;
    stick.readSegmentPoses(a);
    world.step();
    stick.readSegmentPoses(b);
    recorder.readStick(0, t0 + 0.25 * FRAME_DT, mid);
    for (let s = 0; s < stick.segmentCount; s++) {
      const o = s * SEGMENT_POSE_STRIDE;
      for (let k = 0; k < 3; k++) {
        const expected = a[o + k]! + 0.25 * (b[o + k]! - a[o + k]!);
        expect(Math.abs(mid[o + k]! - expected)).toBeLessThan(FLOAT32_TOLERANCE * 30);
      }
      const norm = Math.hypot(mid[o + 3]!, mid[o + 4]!, mid[o + 5]!, mid[o + 6]!);
      expect(norm).toBeCloseTo(1, 9);
    }
    recorder.dispose();
  });

  it('keeps only the last N seconds', () => {
    const { world, stick } = fallingStick();
    const recorder = new PoseRecorder(world, { sticks: [stick], seconds: 0.1 });
    stepFor(world, 0.5);
    expect(recorder.duration).toBeCloseTo(0.1, 9);
    expect(recorder.endTime).toBeCloseTo(world.time, 12);
    recorder.dispose();
  });

  it('starts over after a restore (time going back) and after a topology change', () => {
    const { world, stick } = fallingStick();
    const recorder = new PoseRecorder(world, { sticks: [stick] });
    stepFor(world, 0.05);
    const snapshot = world.saveState();
    stepFor(world, 0.05);
    const version = recorder.version;
    world.restoreState(snapshot);
    world.step();
    expect(recorder.version).toBeGreaterThan(version);
    expect(recorder.sampleCount).toBe(1);
    snapshot.dispose();

    stepFor(world, 0.05);
    world.addBox({ halfExtents: vec3(1, 1, 1), position: vec3(50, 5, 0), motion: 'static' });
    // Read without a step: the cleared recording shows at once.
    expect(recorder.sampleCount).toBe(0);
    recorder.dispose();
  });

  it('allocates on the first sample and stops listening once disposed', () => {
    const { world, stick } = fallingStick();
    const recorder = new PoseRecorder(world, { sticks: [stick], enabled: false });
    stepFor(world, 0.05);
    expect(recorder.sampleCount).toBe(0);
    expect(recorder.byteLength).toBe(0);
    recorder.enabled = true;
    stepFor(world, 0.05);
    expect(recorder.sampleCount).toBe(12);
    expect(recorder.byteLength).toBe(recorder.plan.bytes);
    recorder.dispose();
    stepFor(world, 0.05);
    expect(recorder.sampleCount).toBe(0);
    expect(recorder.byteLength).toBe(0);
  });

  it('keeps a recording while off and paused, but drops it once the world steps unrecorded', () => {
    const { world, stick } = fallingStick();
    const recorder = new PoseRecorder(world, { sticks: [stick] });
    stepFor(world, 0.05);
    recorder.enabled = false;
    expect(recorder.sampleCount).toBe(12);
    const version = recorder.version;
    world.step();
    expect(recorder.sampleCount).toBe(0);
    expect(recorder.version).toBeGreaterThan(version);
    // Back on: a fresh recording, with no gap in it.
    recorder.enabled = true;
    stepFor(world, 0.05);
    expect(recorder.sampleCount).toBe(12);
    expect(recorder.duration).toBeCloseTo(11 * FRAME_DT, 12);
    recorder.dispose();
  });

  it('samples every k-th frame when planned so, and reads across the ring wrap', () => {
    const { world, stick } = fallingStick();
    const floats = stick.segmentCount * SEGMENT_POSE_STRIDE;
    // 0.1 s needs 25 samples at every frame; 13 fit, so every 2nd frame.
    const recorder = new PoseRecorder(world, {
      sticks: [stick],
      seconds: 0.1,
      maxBytes: 13 * (floats * 4 + 8),
    });
    expect(recorder.plan.sampleInterval).toBe(2);
    expect(recorder.plan.capacity).toBe(13);
    stepFor(world, 0.3); // 36 samples through 13 slots: wrapped
    expect(recorder.sampleCount).toBe(13);
    expect(recorder.duration).toBeCloseTo(12 * 2 * FRAME_DT, 12);
    expect(recorder.endTime).toBeCloseTo(world.time, 12);
    const live = new Float64Array(floats);
    const replayed = new Float64Array(floats);
    stick.readSegmentPoses(live);
    recorder.readStick(0, world.time, replayed);
    live.forEach((v, i) => expect(replayed[i]).toBeCloseTo(v, 4));
    // The unsampled frame between two samples: halfway, still unit rotations, and higher up
    // than the newest sample (the stick is falling).
    recorder.readStick(0, world.time - FRAME_DT, replayed);
    expect(replayed[1]!).toBeGreaterThan(live[1]!);
    expect(Math.hypot(replayed[3]!, replayed[4]!, replayed[5]!, replayed[6]!)).toBeCloseTo(1, 9);
    recorder.dispose();
  });

  it('records press points, discrete flags from the nearer frame', () => {
    const { world, stick } = fallingStick();
    let removed = false;
    const pressPoints = {
      list: () => [
        {
          position: vec3(world.time, 1, 2),
          rotation: { x: 0, y: 0, z: 0, w: 1 },
          direction: vec3(0, -1, 0),
          forceN: 10 * world.time,
          touching: !removed,
          removed,
        },
      ],
    };
    const recorder = new PoseRecorder(world, { sticks: [stick], pressPoints });
    world.step();
    const t0 = world.time;
    removed = true;
    world.step();
    const out: ReplayedPressPointState = {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
      direction: { x: 0, y: 0, z: 0 },
      forceN: 0,
      touching: false,
      removed: false,
    };
    expect(recorder.readPressPoint(0, t0 + 0.25 * FRAME_DT, out)).toBe(true);
    expect(out.position.x).toBeCloseTo(t0 + 0.25 * FRAME_DT, 6);
    expect(out.forceN).toBeCloseTo(10 * (t0 + 0.25 * FRAME_DT), 5);
    expect(out.removed).toBe(false);
    recorder.readPressPoint(0, t0 + 0.75 * FRAME_DT, out);
    expect(out.removed).toBe(true);
    expect(out.touching).toBe(false);
    recorder.dispose();
  });
});

describe('memory budget (#29)', () => {
  it('keeps 10 s of the woven bomb at 240 Hz in a few MB', () => {
    const scene = new DemoScene({ preset: 'basket-weave' });
    try {
      const sticks = scene.sticks.map((s) => s.stick);
      const segments = sticks.reduce((n, s) => n + s.segmentCount, 0);
      const pressCount = scene.pressPoints?.list().length ?? 0;
      const recorder = new PoseRecorder(scene.world, {
        sticks,
        pressPoints: scene.pressPoints,
        seconds: DEFAULT_REPLAY_SECONDS,
      });
      const floats = segments * SEGMENT_POSE_STRIDE + pressCount * PRESS_POINT_STRIDE;
      const { plan } = recorder;
      // Every frame, all 10 s: (10 × 240 + 1) samples × (floats × 4 B + 8 B of time).
      expect(plan.sampleInterval).toBe(1);
      expect(plan.seconds).toBeCloseTo(10, 9);
      expect(recorder.byteLength).toBe(0); // nothing until the first sample
      scene.world.step();
      expect(recorder.byteLength).toBe(plan.bytes);
      expect(plan.bytes).toBe(2401 * (floats * 4 + 8));
      // Measured: 6 sticks, 54 segments, no press points → 1520 B/sample, 3.48 MiB for 10 s.
      expect(plan.bytes).toBeLessThan(16 * 2 ** 20);
      recorder.dispose();
    } finally {
      scene.dispose();
    }
  });
});
