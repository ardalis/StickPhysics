/**
 * Settle (#12, story #3): releases every stick of a built scene into a damped run, so the
 * structure can come to rest before normal play.
 *
 * Phases: `building` (sticks held as the description says, play damping: each definition's ζ)
 * → `settling` (all released, joints at `STICK_SIM_TUNING.settlingDampingRatio`) → `settled`
 * (at rest; play damping again) or `unsettled` (still moving when time ran out; play damping
 * again, sticks left released).
 *
 * Settling ends when #13's {@link EquilibriumDetector} reports every stick segment at rest (#67),
 * no sooner than {@link SettleOptions.minSeconds} after it started, or gives up after
 * {@link SettleOptions.maxSeconds}. The detector samples every fixed frame
 * (`PhysicsWorld.onAfterStep`), whatever the display rate. After settling, play damping is safe:
 * #61's play-damping flutter was Jolt skipping slow rotations, fixed in #74, and the woven bomb
 * holds at ζ = 0.05 (#77, ADR 004).
 *
 * Sticks held bent at build (#47) are loaded gently, as `weave.ts` loads a weave: when settling
 * starts, their rest angles are set to the built bend and ramp to straight over
 * {@link BEND_RAMP_SECONDS} (smoothstep), so they press on their neighbours as they try to
 * straighten instead of springing at once. Rest is only counted once that ramp is over, so a
 * bent structure cannot be judged settled while it is still being loaded. Outside the ramp every
 * rest angle is straight, so a bent stick stores its bending energy throughout.
 *
 * Jolt snapshots (`PhysicsWorld.saveState`) hold neither motion types nor spring settings, so a
 * restored snapshot keeps whatever the bodies had before the restore. {@link SceneSettler.bind}
 * records the settler's state with each save and re-applies the matching one after each reset.
 *
 * Headless: {@link settleUntilEquilibrium} runs a whole Settle synchronously (presets that load
 * already settled, #14; tests).
 */
import { EquilibriumDetector, type EquilibriumOptions } from './equilibrium';
import type { ResetTarget, SimController } from './sim-controller';
import type { SegmentedStick } from './stick-body';
import { STICK_SIM_TUNING } from './stick-mapping';
import type { PhysicsWorld, SimBody } from './world';

/**
 * Default shortest settle, s of sim time: a released stick is at rest for an instant before it
 * starts to fall, and that must not count.
 */
export const MIN_SETTLE_SECONDS = 0.5;
/**
 * Default longest settle, s of sim time: past this the structure is reported as not settling.
 * ~5× the builder's basket weave (settled ≈ 1.9 s after Settle starts, `prebent-sticks.test.ts`).
 */
export const MAX_SETTLE_SECONDS = 10;
/** How long a held bent stick's rest shape takes to straighten once settling starts, s (#47). */
export const BEND_RAMP_SECONDS = 0.5;
/** A built joint bent less than this is straight, rad. */
const BENT_ANGLE = 1e-6;

export type BuildPhase = 'building' | 'settling' | 'settled' | 'unsettled';

export interface SettleOptions {
  /** Settling never ends sooner than this, s of sim time. Default {@link MIN_SETTLE_SECONDS}. */
  readonly minSeconds?: number;
  /** Settling gives up after this, s of sim time. Default {@link MAX_SETTLE_SECONDS}. */
  readonly maxSeconds?: number;
  /** Rest speed and hold time for the detector (defaults as `EquilibriumDetector`'s). */
  readonly equilibrium?: EquilibriumOptions;
}

/** How a Settle ended. Plain data. */
export interface SettleOutcome {
  /** The structure came to rest; false when {@link SettleOptions.maxSeconds} ran out first. */
  readonly settled: boolean;
  /** How long settling ran, s of sim time. */
  readonly seconds: number;
  /** The fastest segment's peak point speed in the last frame, cm/s. */
  readonly maxSpeed: number;
  /** Index (into the settler's sticks) of the stick moving fastest in the last frame. */
  readonly fastestStick: number | undefined;
}

/** What {@link SceneSettler.capture} records; plain data. */
export interface SettlerState {
  readonly phase: BuildPhase;
  /** Sim time settling started, s (settling only). */
  readonly settleStart?: number;
  /** How settling ended (settled and unsettled only). */
  readonly outcome?: SettleOutcome;
}

export class SceneSettler {
  readonly minSeconds: number;
  readonly maxSeconds: number;
  private state: SettlerState = { phase: 'building' };
  /** Each stick's held flag as built: what `building` restores. */
  private readonly buildHolds: readonly boolean[];
  /** Each stick's damping ratio as built (its definition's ζ): the play damping. */
  private readonly playRatios: readonly number[];
  /** The built joint angles of each stick held bent at build, else undefined (#47). */
  private readonly bentAngles: readonly (readonly number[] | undefined)[];
  /** Rest only counts this long after settling starts, s: the bend ramp, if any. */
  private readonly rampSeconds: number;
  private readonly detector: EquilibriumDetector;
  private readonly stickOf = new Map<SimBody, number>();
  private stopRamp: (() => void) | undefined;
  private stopSampling: (() => void) | undefined;

  constructor(
    readonly world: PhysicsWorld,
    private readonly sticks: readonly SegmentedStick[],
    options: SettleOptions = {},
  ) {
    this.minSeconds = options.minSeconds ?? MIN_SETTLE_SECONDS;
    this.maxSeconds = options.maxSeconds ?? MAX_SETTLE_SECONDS;
    if (!(this.minSeconds > 0) || !Number.isFinite(this.minSeconds)) {
      throw new RangeError(`minSeconds must be a positive number, got ${this.minSeconds}`);
    }
    if (!(this.maxSeconds >= this.minSeconds) || !Number.isFinite(this.maxSeconds)) {
      throw new RangeError(
        `maxSeconds must be a finite number ≥ minSeconds (${this.minSeconds}), got ${this.maxSeconds}`,
      );
    }
    this.buildHolds = sticks.map((s) => s.held);
    this.playRatios = sticks.map((s) => s.dampingRatio);
    this.bentAngles = sticks.map((s) => {
      if (!s.held) return undefined; // a free stick is already straightening
      const angles = s.jointAngles();
      return angles.some((a) => Math.abs(a) > BENT_ANGLE) ? angles : undefined;
    });
    this.rampSeconds = this.bentAngles.some((a) => a) ? BEND_RAMP_SECONDS : 0;
    sticks.forEach((s, i) => s.segments.forEach((b) => this.stickOf.set(b, i)));
    const segments = sticks.flatMap((s) => s.segments);
    this.detector = new EquilibriumDetector(segments, options.equilibrium);
  }

  get phase(): BuildPhase {
    return this.state.phase;
  }

  /** How long settling has run (or ran), s of sim time; 0 while building. */
  get elapsed(): number {
    const { phase, settleStart = 0, outcome } = this.state;
    if (phase === 'building') return 0;
    if (outcome) return outcome.seconds;
    return Math.max(0, this.world.time - settleStart);
  }

  /** How the last Settle ended (settled and unsettled only). */
  get outcome(): SettleOutcome | undefined {
    return this.state.outcome;
  }

  /** Releases every stick under settling damping. Only from `building`; returns whether it started. */
  startSettle(): boolean {
    if (this.state.phase !== 'building') return false;
    this.apply({ phase: 'settling', settleStart: this.world.time });
    return true;
  }

  /**
   * Call after stepping. Ends settling once the structure is at rest (after
   * {@link minSeconds}) or {@link maxSeconds} has run out, restores play damping, and returns
   * the outcome that one time (so the caller can save a settled state); otherwise undefined.
   */
  update(): SettleOutcome | undefined {
    if (this.state.phase !== 'settling') return undefined;
    const seconds = this.elapsed;
    const atRest = seconds >= this.minSeconds && this.detector.settled;
    if (!atRest && seconds < this.maxSeconds) return undefined;
    const { maxSpeed, fastest } = this.detector.state;
    const outcome: SettleOutcome = {
      settled: atRest,
      seconds,
      maxSpeed,
      fastestStick: fastest && this.stickOf.get(fastest),
    };
    this.apply({ phase: atRest ? 'settled' : 'unsettled', outcome });
    return outcome;
  }

  capture(): SettlerState {
    return this.state;
  }

  /** Re-applies a captured state: motion types and damping (after a snapshot restore). */
  restore(state: SettlerState): void {
    this.apply(state);
  }

  /**
   * Keeps the settler in step with `controller`'s Save state and Reset: each save records the
   * current state, and each reset re-applies the state of what it restored (the initial state
   * is `building`). Returns a function that unbinds it (and stops any ramp or sampling).
   */
  bind(controller: Pick<SimController, 'onSave' | 'onReset'>): () => void {
    const initial = this.capture();
    let saved: SettlerState | undefined;
    const offSave = controller.onSave(() => {
      saved = this.capture();
    });
    const offReset = controller.onReset((target: ResetTarget) => {
      this.restore(target === 'saved' && saved ? saved : initial);
      if (target === 'initial') saved = undefined;
    });
    return () => {
      offSave();
      offReset();
      this.dispose();
    };
  }

  /** Stops the bend ramp and the per-frame sampling; the sticks keep their current settings. */
  dispose(): void {
    this.stopRamp?.();
    this.stopRamp = undefined;
    this.stopSampling?.();
    this.stopSampling = undefined;
  }

  private apply(state: SettlerState): void {
    this.sticks.forEach((stick, i) => {
      const held = state.phase === 'building' && this.buildHolds[i]!;
      const zeta =
        state.phase === 'settling' ? STICK_SIM_TUNING.settlingDampingRatio : this.playRatios[i]!;
      if (stick.held !== held) stick.setHeld(held);
      if (stick.dampingRatio !== zeta) stick.setDampingRatio(zeta);
    });
    this.state = state;
    this.applyRamp();
    this.applySampling();
  }

  /**
   * While settling, samples the detector after every frame; rest during the bend ramp does not
   * count. A restored settling state starts counting rest afresh.
   */
  private applySampling(): void {
    this.stopSampling?.();
    this.stopSampling = undefined;
    this.detector.reset();
    const { phase, settleStart = 0 } = this.state;
    if (phase !== 'settling') return;
    const stop = this.world.onAfterStep(() => {
      if (this.sticks.some((s) => s.isRemoved)) {
        stop();
        return;
      }
      const time = this.world.time;
      if (time - settleStart < this.rampSeconds) this.detector.reset();
      else this.detector.update(time);
    });
    this.stopSampling = stop;
  }

  /**
   * Sets the bent sticks' rest angles for the current state (straight unless settling) and, while
   * settling, keeps ramping them before every substep.
   */
  private applyRamp(): void {
    this.stopRamp?.();
    this.stopRamp = undefined;
    if (!this.bentAngles.some((a) => a)) return;
    const { phase, settleStart = 0 } = this.state;
    if (phase !== 'settling') {
      this.setRest(1);
      return;
    }
    let frameTime = Number.NaN;
    let substep = 0;
    const stop = this.world.onBeforeSubstep((h) => {
      if (this.sticks.some((s) => s.isRemoved)) {
        stop();
        return;
      }
      if (this.world.time !== frameTime) {
        frameTime = this.world.time;
        substep = 0;
      }
      substep++;
      const f = Math.min(
        1,
        Math.max(0, (frameTime + substep * h - settleStart) / BEND_RAMP_SECONDS),
      );
      this.setRest(f);
      if (f >= 1) stop();
    });
    this.stopRamp = stop;
    this.setRest(Math.min(1, Math.max(0, (this.world.time - settleStart) / BEND_RAMP_SECONDS)));
  }

  /** Rest angles `f` of the way from built (0) to straight (1), smoothstep as `Weave.tension`. */
  private setRest(f: number): void {
    const keep = 1 - f * f * (3 - 2 * f);
    this.sticks.forEach((stick, i) => {
      const built = this.bentAngles[i];
      if (built && !stick.isRemoved) stick.setRestAngles(built.map((a) => a * keep));
    });
  }
}

/**
 * Runs a whole Settle headless: starts `settler` if it is still building, then steps its world
 * one fixed frame at a time until it settles or gives up (at most `maxSeconds` of sim time), and
 * returns how it ended. For presets that load already settled (#14) and for tests; the builder
 * UI steps through `SimController` instead so the user sees it happen.
 *
 * Throws if `settler` has already finished settling.
 */
export function settleUntilEquilibrium(settler: SceneSettler): SettleOutcome {
  if (settler.phase === 'building') settler.startSettle();
  if (settler.phase !== 'settling') {
    throw new Error(`settleUntilEquilibrium: already ${settler.phase}; rebuild to settle again`);
  }
  for (;;) {
    settler.world.step();
    const outcome = settler.update();
    if (outcome) return outcome;
  }
}
