/**
 * Fixed-timestep accumulator that turns elapsed wall-clock time into whole physics frames.
 *
 * The browser calls {@link FixedStepLoop.advance} once per rendered frame with the real time
 * since the last call; the loop calls `step()` (normally `PhysicsWorld.step`, one fixed
 * 1/240 s frame of 16 substeps) as many times as that time covers. Simulation results depend
 * only on the number of steps, never on the frame rate.
 *
 * Multi-stick scenes cannot run in real time (ADR 001: a 5-stick bomb runs at ≈ 0.3×). So each
 * call is capped, by step count and optionally by a wall-clock budget, and any whole frames left
 * over are **dropped**: simulated time falls behind real time instead of piling up a backlog
 * that would make every later call slower ("spiral of death"). {@link FixedStepLoop.simSpeed}
 * reports the resulting ratio for the debug overlay (#11).
 *
 * Headless: no `requestAnimationFrame` and no `performance` here. The caller supplies elapsed
 * time and, for a budget, a clock.
 */

export interface FixedStepLoopOptions {
  /** Advances the simulation by exactly one fixed frame. */
  readonly step: () => void;
  /** Length of one fixed frame, s (e.g. `world.frameDt`). */
  readonly frameDt: number;
  /** Most frames one {@link FixedStepLoop.advance} call may run. Default 24. */
  readonly maxStepsPerTick?: number;
  /**
   * Wall-clock time one call may spend stepping, s. Checked after each step, so at least one step
   * always runs when a frame is due. Requires {@link now}. Default: no budget.
   */
  readonly budgetSeconds?: number;
  /** Monotonic clock in seconds, used only for {@link budgetSeconds}. */
  readonly now?: () => number;
  /** Longest real-time gap one call accounts for, s; longer gaps (tab switches) are clamped. Default 0.25. */
  readonly maxTickSeconds?: number;
  /** Simulated seconds per real second; < 1 is slow motion. Default 1. */
  readonly timeScale?: number;
  /** Wall-clock window over which {@link FixedStepLoop.simSpeed} is measured, s. Default 0.5. */
  readonly speedWindowSeconds?: number;
}

/** What one {@link FixedStepLoop.advance} call did. */
export interface TickResult {
  /** Frames stepped. */
  readonly steps: number;
  /** Simulated time dropped because the cap or budget was hit, s. */
  readonly droppedSeconds: number;
}

/** 24 frames of 1/240 s: 0.1 s of sim time, so a 10 fps display can still run in real time. */
export const DEFAULT_MAX_STEPS_PER_TICK = 24;
export const DEFAULT_MAX_TICK_SECONDS = 0.25;

/** Relative tolerance for float rounding when counting whole frames. */
const FRAME_EPSILON = 1e-9;
/** {@link FixedStepLoop.alpha}'s upper bound: the largest double below 1. */
const MAX_ALPHA = 1 - Number.EPSILON / 2;

export class FixedStepLoop {
  readonly frameDt: number;
  readonly maxStepsPerTick: number;
  readonly maxTickSeconds: number;

  private readonly stepFn: () => void;
  private readonly budgetSeconds: number;
  private readonly now: (() => number) | undefined;
  private readonly speedWindowSeconds: number;
  private scale: number;
  private accumulator = 0;
  private windowReal = 0;
  private windowSim = 0;
  private measuredSpeed: number | undefined;
  private lastBehind = false;
  private totalDropped = 0;

  constructor(options: FixedStepLoopOptions) {
    const {
      step,
      frameDt,
      maxStepsPerTick = DEFAULT_MAX_STEPS_PER_TICK,
      budgetSeconds = Infinity,
      now,
      maxTickSeconds = DEFAULT_MAX_TICK_SECONDS,
      timeScale = 1,
      speedWindowSeconds = 0.5,
    } = options;
    requirePositive('frameDt', frameDt);
    if (!Number.isInteger(maxStepsPerTick) || maxStepsPerTick < 1) {
      throw new RangeError(`maxStepsPerTick must be a positive integer, got ${maxStepsPerTick}`);
    }
    if (!(budgetSeconds > 0)) {
      throw new RangeError(`budgetSeconds must be positive, got ${budgetSeconds}`);
    }
    if (Number.isFinite(budgetSeconds) && !now) {
      throw new Error('FixedStepLoop: budgetSeconds needs a now() clock.');
    }
    requirePositive('maxTickSeconds', maxTickSeconds);
    requirePositive('speedWindowSeconds', speedWindowSeconds);
    this.stepFn = step;
    this.frameDt = frameDt;
    this.maxStepsPerTick = maxStepsPerTick;
    this.budgetSeconds = budgetSeconds;
    this.now = now;
    this.maxTickSeconds = maxTickSeconds;
    this.speedWindowSeconds = speedWindowSeconds;
    this.scale = validTimeScale(timeScale);
  }

  /** Simulated seconds per real second requested (slow motion < 1). */
  get timeScale(): number {
    return this.scale;
  }

  set timeScale(value: number) {
    this.scale = validTimeScale(value);
  }

  /**
   * Effective simulated seconds per wall-clock second, measured over the last completed window
   * (or the time so far, before the first window completes). Equals {@link timeScale} when the
   * machine keeps up and is lower when it cannot. 0 before any time has passed.
   */
  get simSpeed(): number {
    if (this.measuredSpeed !== undefined) return this.measuredSpeed;
    return this.windowReal > 0 ? this.windowSim / this.windowReal : 0;
  }

  /** True if the last {@link advance} call had to drop simulated time. */
  get isBehind(): boolean {
    return this.lastBehind;
  }

  /**
   * How far the simulation is into the next fixed frame, as a fraction in [0, 1): the accumulated
   * time not yet stepped over {@link frameDt}. The renderer draws between the previous and the
   * latest frame by this much (#30), so slow motion moves on every display frame. 0 right after
   * {@link reset}.
   */
  get alpha(): number {
    return Math.min(Math.max(this.accumulator / this.frameDt, 0), MAX_ALPHA);
  }

  /** Total simulated time dropped so far, s. */
  get droppedSeconds(): number {
    return this.totalDropped;
  }

  /**
   * Accounts for `realDtSeconds` of wall-clock time and runs the frames it covers, up to the cap
   * and budget. Non-finite or negative values count as 0. Time beyond `maxTickSeconds` is not
   * simulated: it counts as dropped and as elapsed for {@link simSpeed}.
   */
  advance(realDtSeconds: number): TickResult {
    const elapsed = Number.isFinite(realDtSeconds) ? Math.max(realDtSeconds, 0) : 0;
    const realDt = Math.min(elapsed, this.maxTickSeconds);
    const clampedAway = (elapsed - realDt) * this.scale;
    this.accumulator += realDt * this.scale;

    const start = this.now?.() ?? 0;
    let steps = 0;
    while (this.hasWholeFrame() && steps < this.maxStepsPerTick) {
      this.stepFn();
      this.accumulator = Math.max(this.accumulator - this.frameDt, 0);
      steps++;
      if (this.now && this.now() - start >= this.budgetSeconds) break;
    }

    let dropped = clampedAway;
    if (this.hasWholeFrame()) {
      // Behind: drop the whole frames we could not run, keep the fraction.
      const frames = Math.floor(this.accumulator / this.frameDt + FRAME_EPSILON);
      const backlog = frames * this.frameDt;
      this.accumulator = Math.max(this.accumulator - backlog, 0);
      dropped += backlog;
    }
    this.lastBehind = dropped > 0;
    this.totalDropped += dropped;
    this.measure(elapsed, steps * this.frameDt);
    return { steps, droppedSeconds: dropped };
  }

  /** Forgets accumulated time and speed measurements (e.g. after a scene reset). */
  reset(): void {
    this.accumulator = 0;
    this.windowReal = 0;
    this.windowSim = 0;
    this.measuredSpeed = undefined;
    this.lastBehind = false;
    this.totalDropped = 0;
  }

  /**
   * Whether a whole frame is accumulated. The tolerance absorbs float rounding, so that e.g. a
   * 1/60 s tick runs exactly four 1/240 s frames rather than alternating three and five.
   */
  private hasWholeFrame(): boolean {
    return this.accumulator >= this.frameDt * (1 - FRAME_EPSILON);
  }

  private measure(realDt: number, simDt: number): void {
    this.windowReal += realDt;
    this.windowSim += simDt;
    if (this.windowReal >= this.speedWindowSeconds) {
      this.measuredSpeed = this.windowSim / this.windowReal;
      this.windowReal = 0;
      this.windowSim = 0;
    }
  }
}

function requirePositive(name: string, value: number): void {
  if (!(value > 0) || !Number.isFinite(value)) {
    throw new RangeError(`${name} must be a positive number, got ${value}`);
  }
}

function validTimeScale(value: number): number {
  if (!(value >= 0) || !Number.isFinite(value)) {
    throw new RangeError(`timeScale must be a finite number ≥ 0, got ${value}`);
  }
  return value;
}
