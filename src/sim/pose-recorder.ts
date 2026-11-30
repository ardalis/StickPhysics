/**
 * Records what the renderer draws, every physics frame, so the last few seconds can be watched
 * again (#29): each stick's segment poses and each press point's drawn state go into a ring
 * buffer of preallocated `Float32Array`s. Replay reads them back interpolated at any time in the
 * window; physics is never touched (see `docs/plans/2026-11-30-issue-029-replay.md` for why poses
 * rather than Jolt snapshots plus re-simulation).
 *
 * Headless and Jolt-free (type imports only), so the UI can load it before the physics chunk.
 * Sim units throughout (cm, s).
 */
import { SEGMENT_POSE_STRIDE } from './pose-buffer';
import type { Quat, Vec3 } from './math';
import type { PhysicsWorld } from './world';

/** Simulated seconds kept by default (the "last N seconds" of #29). */
export const DEFAULT_REPLAY_SECONDS = 10;
/** Default memory cap for one recording, bytes. */
export const DEFAULT_REPLAY_MAX_BYTES = 64 * 1024 * 1024;
/** Never sample less often than every this many physics frames (60 Hz at 240 Hz frames). */
export const MAX_SAMPLE_INTERVAL = 4;
/** Floats per press point sample: position 3, rotation 4, direction 3, force, touching, removed. */
export const PRESS_POINT_STRIDE = 13;

/**
 * A fixed-capacity ring of samples, each `stride` floats plus a time. Times must increase; the
 * oldest sample is overwritten once full. Preallocated: pushing never allocates.
 */
export class PoseRingBuffer {
  /** Sample k (0 = oldest) lives at `data[offsetOf(k) … + stride)`. */
  readonly data: Float32Array;
  private readonly times: Float64Array;
  private head = 0;
  private count = 0;

  constructor(
    readonly stride: number,
    readonly capacity: number,
  ) {
    if (!Number.isInteger(stride) || stride < 0) {
      throw new RangeError(`PoseRingBuffer: stride must be a whole number ≥ 0, got ${stride}`);
    }
    if (!Number.isInteger(capacity) || capacity < 2) {
      throw new RangeError(`PoseRingBuffer: capacity must be a whole number ≥ 2, got ${capacity}`);
    }
    this.data = new Float32Array(stride * capacity);
    this.times = new Float64Array(capacity);
  }

  /** Samples held. */
  get length(): number {
    return this.count;
  }

  /** Bytes allocated (data and times). */
  get byteLength(): number {
    return this.data.byteLength + this.times.byteLength;
  }

  /**
   * Starts a sample at `time` and returns the offset in {@link data} to write its `stride`
   * floats at. Overwrites the oldest sample when full. `time` must be after the newest one.
   */
  push(time: number): number {
    if (this.count > 0 && !(time > this.newestTime)) {
      throw new RangeError(`PoseRingBuffer: time ${time} is not after ${this.newestTime}`);
    }
    const slot = this.head;
    this.times[slot] = time;
    this.head = (slot + 1) % this.capacity;
    if (this.count < this.capacity) this.count++;
    return slot * this.stride;
  }

  clear(): void {
    this.head = 0;
    this.count = 0;
  }

  /** Time of sample k (0 = oldest). */
  timeAt(k: number): number {
    return this.times[this.slotOf(k)]!;
  }

  /** Offset in {@link data} of sample k (0 = oldest). */
  offsetOf(k: number): number {
    return this.slotOf(k) * this.stride;
  }

  /** Time of the oldest sample (NaN if empty). */
  get oldestTime(): number {
    return this.count === 0 ? Number.NaN : this.timeAt(0);
  }

  /** Time of the newest sample (NaN if empty). */
  get newestTime(): number {
    return this.count === 0 ? Number.NaN : this.timeAt(this.count - 1);
  }

  /**
   * The samples either side of `time` and how far between them it is: `time` ≈
   * lerp(timeAt(lower), timeAt(upper), alpha). Clamps to the ends. Writes into `out` and
   * returns it (no allocation); undefined if empty.
   */
  locate(time: number, out: SampleSpan): SampleSpan | undefined {
    const n = this.count;
    if (n === 0) return undefined;
    if (!(time > this.timeAt(0))) return setSpan(out, 0, 0, 0);
    if (time >= this.timeAt(n - 1)) return setSpan(out, n - 1, n - 1, 0);
    // Largest k with timeAt(k) ≤ time; timeAt(0) < time < timeAt(n − 1).
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.timeAt(mid) <= time) lo = mid;
      else hi = mid;
    }
    const t0 = this.timeAt(lo);
    return setSpan(out, lo, hi, (time - t0) / (this.timeAt(hi) - t0));
  }

  private slotOf(k: number): number {
    if (!(k >= 0 && k < this.count)) throw new RangeError(`PoseRingBuffer: no sample ${k}`);
    return (this.head - this.count + k + this.capacity) % this.capacity;
  }
}

/** Two neighbouring samples and the fraction between them, from {@link PoseRingBuffer.locate}. */
export interface SampleSpan {
  lower: number;
  upper: number;
  alpha: number;
}

function setSpan(out: SampleSpan, lower: number, upper: number, alpha: number): SampleSpan {
  out.lower = lower;
  out.upper = upper;
  out.alpha = alpha;
  return out;
}

export interface RecordingLimits {
  /** Simulated seconds to keep. Default {@link DEFAULT_REPLAY_SECONDS}. */
  readonly seconds?: number;
  /** Memory cap, bytes. Default {@link DEFAULT_REPLAY_MAX_BYTES}. */
  readonly maxBytes?: number;
}

export interface RecordingPlan {
  /** Record every this many physics frames. */
  readonly sampleInterval: number;
  /** Samples kept. */
  readonly capacity: number;
  /** Simulated seconds that covers (≤ the requested duration when memory ran short). */
  readonly seconds: number;
  /** Bytes the buffer allocates. */
  readonly bytes: number;
}

/**
 * How often to sample and how many samples to keep for `floatsPerSample` floats a sample:
 * every frame for the whole duration if it fits under the memory cap; otherwise sample less
 * often (down to every {@link MAX_SAMPLE_INTERVAL} frames), then keep fewer seconds.
 */
export function planRecording(
  floatsPerSample: number,
  frameDt: number,
  limits: RecordingLimits = {},
): RecordingPlan {
  const seconds = limits.seconds ?? DEFAULT_REPLAY_SECONDS;
  const maxBytes = limits.maxBytes ?? DEFAULT_REPLAY_MAX_BYTES;
  if (!(seconds > 0) || !Number.isFinite(seconds)) {
    throw new RangeError(`planRecording: seconds must be positive, got ${seconds}`);
  }
  if (!(frameDt > 0)) throw new RangeError(`planRecording: frameDt must be positive`);
  const bytesPerSample = floatsPerSample * 4 + 8;
  const maxSamples = Math.floor(maxBytes / bytesPerSample);
  let sampleInterval = 1;
  let capacity = Math.ceil(seconds / frameDt) + 1;
  while (capacity > maxSamples && sampleInterval < MAX_SAMPLE_INTERVAL) {
    sampleInterval++;
    capacity = Math.ceil(seconds / (frameDt * sampleInterval)) + 1;
  }
  capacity = Math.min(capacity, maxSamples);
  if (capacity < 2) {
    throw new RangeError(`planRecording: ${maxBytes} B cannot hold two samples`);
  }
  return {
    sampleInterval,
    capacity,
    seconds: Math.min(seconds, (capacity - 1) * frameDt * sampleInterval),
    bytes: capacity * bytesPerSample,
  };
}

/** A stick the recorder samples (a `SegmentedStick` fits). */
export interface RecordedStick {
  readonly segmentCount: number;
  readSegmentPoses(out: Float64Array): number;
}

/** What is recorded of a press point (a `PressPointState` fits). */
export interface RecordedPressPointState {
  readonly position: Vec3;
  readonly rotation: Quat;
  readonly direction: Vec3;
  readonly forceN: number;
  readonly touching: boolean;
  readonly removed: boolean;
}

/** The press points the recorder samples (`PressPoints` fits). The count must not change. */
export interface RecordedPressPoints {
  list(): readonly RecordedPressPointState[];
}

/** A press point state as replayed, refreshed in place by {@link PoseRecorder.readPressPoint}. */
export interface ReplayedPressPointState extends RecordedPressPointState {
  readonly position: { x: number; y: number; z: number };
  readonly rotation: { x: number; y: number; z: number; w: number };
  readonly direction: { x: number; y: number; z: number };
  forceN: number;
  touching: boolean;
  removed: boolean;
}

export interface PoseRecorderOptions extends RecordingLimits {
  readonly sticks: readonly RecordedStick[];
  readonly pressPoints?: RecordedPressPoints | undefined;
  /** Start recording at once. Default true. */
  readonly enabled?: boolean;
}

type RecordedWorld = Pick<
  PhysicsWorld,
  'frameCount' | 'time' | 'frameDt' | 'topologyVersion' | 'onAfterStep'
>;

/**
 * Samples `sticks` and `pressPoints` after every `sampleInterval`-th physics frame of `world`,
 * keeping the last {@link RecordingPlan.seconds}. The recording starts over (is cleared) when
 * the world's time goes backwards (a reset or snapshot restore), its topology changes (bodies
 * or constraints added or removed), or the world steps while recording is off: what came before
 * no longer leads to the live state. The buffer is allocated on the first sample, so a scene
 * that never steps with recording on (a paused builder being edited) allocates nothing.
 *
 * Press points are read through `list()` every sample, which also estimates their forces: a few
 * µs against a physics frame of ≈ 1.5 ms (measured on the three-point bend; see #29's plan).
 */
export class PoseRecorder {
  readonly plan: RecordingPlan;
  /** Floats of one sample that belong to stick i start at `stickOffsets[i]`. */
  private readonly stickOffsets: number[];
  private readonly pressOffset: number;
  private readonly pressCount: number;
  private buffer: PoseRingBuffer | undefined;
  private readonly floatsPerSample: number;
  private readonly scratch: Float64Array;
  private readonly span: SampleSpan = { lower: 0, upper: 0, alpha: 0 };
  private readonly stopListening: () => void;
  private topology: number;
  private lastTime = Number.NEGATIVE_INFINITY;
  private isEnabled: boolean;
  private changes = 0;
  private disposed = false;

  constructor(
    private readonly world: RecordedWorld,
    private readonly options: PoseRecorderOptions,
  ) {
    let floats = 0;
    let maxSegments = 0;
    this.stickOffsets = options.sticks.map((s) => {
      const offset = floats;
      floats += s.segmentCount * SEGMENT_POSE_STRIDE;
      maxSegments = Math.max(maxSegments, s.segmentCount);
      return offset;
    });
    this.pressOffset = floats;
    this.pressCount = options.pressPoints?.list().length ?? 0;
    floats += this.pressCount * PRESS_POINT_STRIDE;
    this.plan = planRecording(floats, world.frameDt, options);
    this.floatsPerSample = floats;
    this.scratch = new Float64Array(maxSegments * SEGMENT_POSE_STRIDE);
    this.topology = world.topologyVersion;
    this.isEnabled = options.enabled ?? true;
    this.stopListening = world.onAfterStep(() => this.onStep());
  }

  /**
   * Whether frames are being recorded. Turning it off keeps what was recorded until the world
   * next steps (then it no longer leads to the live state, and is cleared).
   */
  get enabled(): boolean {
    return this.isEnabled;
  }

  set enabled(on: boolean) {
    this.isEnabled = on;
  }

  /** Samples held. */
  get sampleCount(): number {
    this.checkTopology();
    return this.buffer?.length ?? 0;
  }

  /** Recorded window, simulated s: [startTime, endTime]. NaN when empty. */
  get startTime(): number {
    this.checkTopology();
    return this.buffer?.oldestTime ?? Number.NaN;
  }

  get endTime(): number {
    this.checkTopology();
    return this.buffer?.newestTime ?? Number.NaN;
  }

  /** Length of the recorded window, s (0 with fewer than two samples). */
  get duration(): number {
    return this.sampleCount < 2 ? 0 : this.endTime - this.startTime;
  }

  /** Bytes the recording allocated: 0 until the first sample, then {@link RecordingPlan.bytes}. */
  get byteLength(): number {
    return this.buffer?.byteLength ?? 0;
  }

  /** Changes whenever the recording is cleared, so a replay of it can tell it is gone. */
  get version(): number {
    this.checkTopology();
    return this.changes;
  }

  /** Segments of recorded stick `index`. */
  segmentCount(index: number): number {
    const stick = this.options.sticks[index];
    if (!stick) throw new RangeError(`PoseRecorder: no stick ${index}`);
    return stick.segmentCount;
  }

  clear(): void {
    if (this.buffer && this.buffer.length > 0) this.changes++;
    this.buffer?.clear();
    this.lastTime = Number.NEGATIVE_INFINITY;
  }

  /**
   * Writes stick `index`'s segment poses at `time` (clamped to the window) into `out`, in the
   * `readSegmentPoses` layout: positions interpolated linearly, rotations by normalized lerp
   * along the shorter arc. Returns the segment count, or 0 if nothing is recorded.
   */
  readStick(index: number, time: number, out: Float64Array): number {
    const offset = this.stickOffsets[index];
    const stick = this.options.sticks[index];
    if (offset === undefined || !stick) throw new RangeError(`PoseRecorder: no stick ${index}`);
    this.checkTopology();
    const buffer = this.buffer;
    const span = buffer?.locate(time, this.span);
    if (!buffer || !span) return 0;
    const { data } = buffer;
    const a = buffer.offsetOf(span.lower) + offset;
    const b = buffer.offsetOf(span.upper) + offset;
    const n = stick.segmentCount;
    for (let i = 0; i < n; i++) {
      const o = i * SEGMENT_POSE_STRIDE;
      lerpPose(data, a + o, b + o, span.alpha, out, o);
    }
    return n;
  }

  /** Press point `index`'s state at `time`, written into `out` (which is returned). */
  readPressPoint(index: number, time: number, out: ReplayedPressPointState): boolean {
    if (!(index >= 0 && index < this.pressCount)) {
      throw new RangeError(`PoseRecorder: no press point ${index}`);
    }
    this.checkTopology();
    const buffer = this.buffer;
    const span = buffer?.locate(time, this.span);
    if (!buffer || !span) return false;
    const { data } = buffer;
    const s = this.pressOffset + index * PRESS_POINT_STRIDE;
    const a = buffer.offsetOf(span.lower) + s;
    const b = buffer.offsetOf(span.upper) + s;
    const t = span.alpha;
    const lerp = (k: number) => data[a + k]! + (data[b + k]! - data[a + k]!) * t;
    const p = out.position;
    p.x = lerp(0);
    p.y = lerp(1);
    p.z = lerp(2);
    nlerpQuat(data, a + 3, b + 3, t, out.rotation);
    const d = out.direction;
    d.x = lerp(7);
    d.y = lerp(8);
    d.z = lerp(9);
    out.forceN = lerp(10);
    // Discrete flags come from the nearer sample.
    const near = t < 0.5 ? a : b;
    out.touching = data[near + 11]! !== 0;
    out.removed = data[near + 12]! !== 0;
    return true;
  }

  /** Stops recording and lets go of the world. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopListening();
    this.clear();
    this.buffer = undefined; // frees the memory even if something still holds the recorder
  }

  /** Clears a recording that no longer leads to the live state, without waiting for a step. */
  private checkTopology(): void {
    if (this.topology !== this.world.topologyVersion) {
      this.topology = this.world.topologyVersion;
      this.clear();
    } else if (this.world.time < this.lastTime) {
      this.clear(); // a reset or restore went back in time
    }
  }

  private onStep(): void {
    this.checkTopology();
    const time = this.world.time;
    if (!(time > this.lastTime)) this.clear(); // a restore to the same time, then a step
    this.lastTime = time;
    if (!this.isEnabled) {
      this.clear(); // the live state moved on without being recorded
      return;
    }
    if (this.world.frameCount % this.plan.sampleInterval !== 0) return;
    const buffer = (this.buffer ??= new PoseRingBuffer(this.floatsPerSample, this.plan.capacity));
    const offset = buffer.push(time);
    const { data } = buffer;
    const scratch = this.scratch;
    const { sticks } = this.options;
    for (let i = 0; i < sticks.length; i++) {
      const n = sticks[i]!.readSegmentPoses(scratch) * SEGMENT_POSE_STRIDE;
      const o = offset + this.stickOffsets[i]!;
      for (let k = 0; k < n; k++) data[o + k] = scratch[k]!;
    }
    if (this.pressCount > 0) {
      const states = this.options.pressPoints!.list();
      for (let i = 0; i < this.pressCount; i++) {
        const p = states[i]!;
        const o = offset + this.pressOffset + i * PRESS_POINT_STRIDE;
        data[o] = p.position.x;
        data[o + 1] = p.position.y;
        data[o + 2] = p.position.z;
        data[o + 3] = p.rotation.x;
        data[o + 4] = p.rotation.y;
        data[o + 5] = p.rotation.z;
        data[o + 6] = p.rotation.w;
        data[o + 7] = p.direction.x;
        data[o + 8] = p.direction.y;
        data[o + 9] = p.direction.z;
        data[o + 10] = p.forceN;
        data[o + 11] = p.touching ? 1 : 0;
        data[o + 12] = p.removed ? 1 : 0;
      }
    }
  }
}

/** One segment pose (position, then quaternion) between samples at `a` and `b` of `data`. */
function lerpPose(
  data: Float32Array,
  a: number,
  b: number,
  t: number,
  out: Float64Array,
  o: number,
): void {
  out[o] = data[a]! + (data[b]! - data[a]!) * t;
  out[o + 1] = data[a + 1]! + (data[b + 1]! - data[a + 1]!) * t;
  out[o + 2] = data[a + 2]! + (data[b + 2]! - data[a + 2]!) * t;
  const ax = data[a + 3]!;
  const ay = data[a + 4]!;
  const az = data[a + 5]!;
  const aw = data[a + 6]!;
  // q and −q are the same rotation: blend towards whichever is nearer.
  const sign =
    ax * data[b + 3]! + ay * data[b + 4]! + az * data[b + 5]! + aw * data[b + 6]! < 0 ? -1 : 1;
  const x = ax + (sign * data[b + 3]! - ax) * t;
  const y = ay + (sign * data[b + 4]! - ay) * t;
  const z = az + (sign * data[b + 5]! - az) * t;
  const w = aw + (sign * data[b + 6]! - aw) * t;
  const len = Math.hypot(x, y, z, w) || 1;
  out[o + 3] = x / len;
  out[o + 4] = y / len;
  out[o + 5] = z / len;
  out[o + 6] = w / len;
}

const quatScratch = new Float64Array(SEGMENT_POSE_STRIDE);

function nlerpQuat(
  data: Float32Array,
  a: number,
  b: number,
  t: number,
  out: { x: number; y: number; z: number; w: number },
): void {
  // Reuse lerpPose on a fake pose whose position slots are ignored.
  lerpPose(data, a - 3, b - 3, t, quatScratch, 0);
  out.x = quatScratch[3]!;
  out.y = quatScratch[4]!;
  out.z = quatScratch[5]!;
  out.w = quatScratch[6]!;
}
