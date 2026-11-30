/**
 * Replay mode (#29): shows the last recorded seconds again, at the time-scale slider's speed,
 * with a scrubber, while the live simulation stays paused and untouched.
 *
 * Headless (no DOM, no Three.js): `main.ts` calls {@link ReplaySession.update} every display
 * frame and hands the renderer {@link ReplaySession.stickSource} / {@link
 * ReplaySession.pressPointState} wrappers, which read the live bodies until a replay starts and
 * the recording during it. Replay interpolates between recorded samples itself, so render-side
 * interpolation (#30) must pass the wrapped poses through untouched while {@link
 * ReplaySession.active}.
 */
import { SEGMENT_POSE_STRIDE } from '../sim/pose-buffer';
import type {
  PoseRecorder,
  RecordedPressPointState,
  ReplayedPressPointState,
} from '../sim/pose-recorder';

/** The playback controls replay drives (`SimController` fits). */
export interface ReplayPlayback {
  readonly playing: boolean;
  play(): void;
  pause(): void;
  /** Replay speed, simulated s per real s. */
  readonly timeScale: number;
}

/** What the renderer reads of a stick (`SegmentedStick` fits). */
export interface LiveStick {
  readonly segmentCount: number;
  readSegmentPoses(out: Float64Array): number;
  segmentPoses(): readonly {
    readonly position: { x: number; y: number; z: number };
    readonly rotation: { x: number; y: number; z: number; w: number };
  }[];
}

/** A {@link ReplaySession.stickSource} wrapper; `live` is the stick it wraps. */
export interface ReplayStickSource<S extends LiveStick> extends LiveStick {
  readonly live: S;
}

export type ReplayExitReason = 'user' | 'live-moved' | 'recording-cleared' | 'scene-changed';

export interface ReplayState {
  readonly active: boolean;
  /** Replay is advancing (false while paused or held at the end). */
  readonly playing: boolean;
  /** Shown time, simulated s. */
  readonly time: number;
  readonly startTime: number;
  readonly endTime: number;
}

export interface ReplaySessionOptions {
  readonly recorder: PoseRecorder;
  readonly playback: ReplayPlayback;
  /**
   * A key that changes whenever the live simulation moves on (a step, a reset, a press point
   * removed). Replay ends as soon as it changes: the recording no longer leads to the live state
   * shown afterwards.
   */
  readonly liveKey: () => string;
}

/** Replays need at least this much recorded, s (a few frames). */
export const MIN_REPLAY_SECONDS = 0.05;

export class ReplaySession {
  private replaying = false;
  private advancing = false;
  private cursor = 0;
  private resumeLive = false;
  private enteredKey = '';
  private enteredVersion = 0;
  private readonly listeners = new Set<(state: ReplayState, reason?: ReplayExitReason) => void>();
  private disposed = false;

  constructor(private readonly options: ReplaySessionOptions) {}

  get recorder(): PoseRecorder {
    return this.options.recorder;
  }

  get active(): boolean {
    return this.replaying;
  }

  /** Whether there is enough recorded to replay. */
  get canReplay(): boolean {
    return !this.disposed && this.recorder.duration >= MIN_REPLAY_SECONDS;
  }

  get state(): ReplayState {
    const r = this.recorder;
    return {
      active: this.replaying,
      playing: this.replaying && this.advancing,
      time: this.replaying ? this.cursor : r.endTime,
      startTime: r.startTime,
      endTime: r.endTime,
    };
  }

  /** Changes whenever the shown replay frame does; empty while live. For the render gate. */
  get renderKey(): string {
    return this.replaying ? `replay:${this.cursor}` : '';
  }

  /**
   * Starts replaying from the start of the recording, pausing the live simulation (its play
   * state comes back on {@link exit}). Returns false if there is not enough recorded.
   */
  enter(): boolean {
    if (this.replaying) return true;
    if (!this.canReplay) return false;
    this.resumeLive = this.options.playback.playing;
    this.options.playback.pause();
    this.replaying = true;
    this.advancing = true;
    this.cursor = this.recorder.startTime;
    this.enteredKey = this.options.liveKey();
    this.enteredVersion = this.recorder.version;
    this.notify();
    return true;
  }

  /**
   * Back to the live scene. With `reason` `'user'` (the default) the live simulation resumes if
   * it was playing before the replay; any other reason means something else already took over.
   */
  exit(reason: ReplayExitReason = 'user'): void {
    if (!this.replaying) return;
    this.replaying = false;
    this.advancing = false;
    if (reason === 'user' && this.resumeLive && !this.disposed) this.options.playback.play();
    this.notify(reason);
  }

  /** Plays the replay if paused (from the start if it had reached the end), else pauses it. */
  togglePlaying(): boolean {
    if (!this.replaying) return false;
    if (this.advancing) {
      this.advancing = false;
    } else {
      if (this.cursor >= this.recorder.endTime) this.cursor = this.recorder.startTime;
      this.advancing = true;
    }
    this.notify();
    return this.advancing;
  }

  /** Shows simulated time `time` (clamped to the recording) and pauses the replay there. */
  seek(time: number): void {
    if (!this.replaying || !Number.isFinite(time)) return;
    this.cursor = Math.min(Math.max(time, this.recorder.startTime), this.recorder.endTime);
    this.advancing = false;
    this.notify();
  }

  /**
   * Once per display frame: advances the replay by `realDtSeconds × timeScale`, holding at the
   * end, and ends the replay if the live simulation moved on or the recording was cleared.
   */
  update(realDtSeconds: number): void {
    if (!this.replaying) return;
    if (this.recorder.version !== this.enteredVersion || this.recorder.sampleCount === 0) {
      this.exit('recording-cleared');
      return;
    }
    if (this.options.playback.playing || this.options.liveKey() !== this.enteredKey) {
      this.exit('live-moved');
      return;
    }
    if (!this.advancing) return;
    const end = this.recorder.endTime;
    this.cursor = Math.min(this.cursor + realDtSeconds * this.options.playback.timeScale, end);
    if (this.cursor >= end) this.advancing = false;
    this.notify();
  }

  /** Calls `listener` after every change (a frame advanced, a seek, enter, exit with a reason). */
  onChange(listener: (state: ReplayState, reason?: ReplayExitReason) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * The pose source the renderer draws stick `index` from: `live` normally, the recording
   * during a replay. Reading allocates nothing.
   */
  stickSource<S extends LiveStick>(live: S, index: number): ReplayStickSource<S> {
    let scratch: Float64Array | undefined;
    const read = (out: Float64Array): number => {
      if (!this.replaying) return live.readSegmentPoses(out);
      const n = this.recorder.readStick(index, this.cursor, out);
      return n > 0 ? n : live.readSegmentPoses(out);
    };
    return {
      live,
      get segmentCount() {
        return live.segmentCount;
      },
      readSegmentPoses: read,
      segmentPoses: () => {
        if (!this.replaying) return live.segmentPoses();
        const s = (scratch ??= new Float64Array(live.segmentCount * SEGMENT_POSE_STRIDE));
        const n = read(s);
        return Array.from({ length: n }, (_, i) => {
          const o = i * SEGMENT_POSE_STRIDE;
          return {
            position: { x: s[o]!, y: s[o + 1]!, z: s[o + 2]! },
            rotation: { x: s[o + 3]!, y: s[o + 4]!, z: s[o + 5]!, w: s[o + 6]! },
          };
        });
      },
    };
  }

  /**
   * Press point `index`'s drawn state: `live()` normally, the recording during a replay. The
   * replayed state is one object refreshed in place.
   */
  pressPointState<S extends RecordedPressPointState>(
    live: () => S,
    index: number,
  ): () => RecordedPressPointState {
    const replayed: ReplayedPressPointState = {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
      direction: { x: 0, y: 1, z: 0 },
      forceN: 0,
      touching: false,
      removed: false,
    };
    return () =>
      this.replaying && this.recorder.readPressPoint(index, this.cursor, replayed)
        ? replayed
        : live();
  }

  /**
   * Where the replay draws segment `segment` of stick `index` now, sim cm; undefined while live.
   * Allocates: for tests and occasional reads only.
   */
  replayedPosition(
    index: number,
    segment: number,
  ): { x: number; y: number; z: number } | undefined {
    if (!this.replaying) return undefined;
    const out = new Float64Array(this.recorder.segmentCount(index) * SEGMENT_POSE_STRIDE);
    const n = this.recorder.readStick(index, this.cursor, out);
    if (!(segment >= 0 && segment < n)) return undefined;
    const o = segment * SEGMENT_POSE_STRIDE;
    return { x: out[o]!, y: out[o + 1]!, z: out[o + 2]! };
  }

  /** Ends any replay (the scene is going away) and drops the listeners. */
  dispose(): void {
    if (this.disposed) return;
    this.exit('scene-changed');
    this.disposed = true;
    this.listeners.clear();
  }

  private notify(reason?: ReplayExitReason): void {
    const state = this.state;
    for (const listener of this.listeners) listener(state, reason);
  }
}
