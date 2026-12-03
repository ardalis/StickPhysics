/**
 * Settle (#12, story #3): releases every stick of a built scene into a damped run, so the
 * structure can come to rest before normal play.
 *
 * Phases: `building` (sticks held as the description says, play damping: each definition's ζ)
 * → `settling` (all released, joints at `STICK_SIM_TUNING.settlingDampingRatio`) → `settled`
 * (at rest; play damping again) or `unsettled` (still moving when time ran out; play damping
 * again, sticks left released, nothing for the caller to save).
 *
 * **When it ends (#67).** Every scene settles the same way: until #13's
 * {@link EquilibriumDetector} reports every stick segment at rest, no sooner than
 * {@link SettleOptions.minSeconds} after Settle started, giving up after
 * {@link SettleOptions.maxSeconds}. Rest only counts once the scene is fully loaded (below), so a
 * structure is never judged settled while it is still being tensioned. The detector samples after
 * every fixed frame (`PhysicsWorld.onAfterStep`) and the phase changes on that frame, so the
 * outcome does not depend on how often the caller polls {@link SceneSettler.update}.
 *
 * **Loading.** Sticks held bent at build (#47) are loaded gently, as `weave.ts` loads a weave:
 * when settling starts, their rest angles are set to the built bend and ramp to straight over
 * {@link BEND_RAMP_SECONDS} (smoothstep), so they press on their neighbours as they try to
 * straighten instead of springing at once. Outside the ramp every rest angle is straight, so a
 * bent stick stores its bending energy throughout. A woven scene (#14) is loaded through its weave
 * instead: `Weave.tension` ramps the rest shapes from the built (stress-free) bend to straight
 * over `WEAVE_TENSION_SECONDS`, every substep; a save records how far the ramp had got and a
 * Reset resumes it there, as `WeaveLoader` does for the woven bomb scene (#15).
 *
 * **Play damping afterwards.** A woven bomb at rest holds at play damping (#61, fixed by #74), but
 * one switched while still moving keeps a cm/s flap, which is why Settle waits for rest rather
 * than a fixed time. #15's woven bomb (`WeaveLoader`) loads through this settler too. Until #84
 * how long a weave took was chaotic (1.3–11 s or never under small changes to its layout, as Jolt's
 * position correction kept it rocking); with ADR 001's Baumgarte amendment the basket weave comes
 * to rest within 1.2–4.1 s under every perturbation measured. {@link MAX_SETTLE_SECONDS} still
 * catches a scene that does not as `unsettled`.
 *
 * Jolt snapshots (`PhysicsWorld.saveState`) hold neither motion types nor spring settings, so a
 * restored snapshot keeps whatever the bodies had before the restore. {@link SceneSettler.bind}
 * records the settler's state with each save and re-applies the matching one after each reset.
 *
 * Headless: {@link settleUntilEquilibrium} runs a whole Settle synchronously.
 */
import { EquilibriumDetector, type EquilibriumOptions } from './equilibrium';
import type { ResetTarget, SimController } from './sim-controller';
import type { SegmentedStick } from './stick-body';
import { STICK_SIM_TUNING } from './stick-mapping';
import { WEAVE_TENSION_SECONDS, type Weave } from './weave';
import type { PhysicsWorld, SimBody } from './world';

/**
 * Default shortest settle, s of sim time: a released stick is at rest for an instant before it
 * starts to fall, and that must not count.
 */
export const MIN_SETTLE_SECONDS = 0.5;
/**
 * Default longest settle, s of sim time: past this the structure is reported as not settling.
 * Five times the slowest perturbed basket weave since #84 (4.1 s), and nearly twice the slowest
 * before it (11 s); plain and bent-stick scenes settle in about a second.
 */
export const MAX_SETTLE_SECONDS = 20;
/** How long a held bent stick's rest shape takes to straighten once settling starts, s (#47). */
export const BEND_RAMP_SECONDS = 0.5;
/** A built joint bent less than this is straight, rad. */
const BENT_ANGLE = 1e-6;

/** What the settler needs of a woven scene's weave (`Weave`). */
export type SettlerWeave = Pick<Weave, 'tension' | 'tensionElapsed' | 'tensioned' | 'setTension'>;

export type BuildPhase = 'building' | 'settling' | 'settled' | 'unsettled';

export interface SettleOptions {
  /** Settling never ends sooner than this, s of sim time. Default {@link MIN_SETTLE_SECONDS}. */
  readonly minSeconds?: number;
  /**
   * Settling gives up after this, s of sim time. Default {@link MAX_SETTLE_SECONDS}. It must
   * leave room to load the scene and then rest for the detector's settle time.
   */
  readonly maxSeconds?: number;
  /** Rest speed and hold time for the detector (defaults as `EquilibriumDetector`'s). */
  readonly equilibrium?: EquilibriumOptions;
  /**
   * The scene's weave, if it is woven (#14): Settle loads it (see the module comment) instead of
   * ramping held bent sticks (#47) itself.
   */
  readonly weave?: SettlerWeave | undefined;
}

/** How a Settle ended. Plain data. */
export interface SettleOutcome {
  /**
   * The structure came to rest; false when {@link SettleOptions.maxSeconds} ran out first. A
   * woven bomb's loader (`WeaveLoader`) also reports false for a weave that came to rest relaxed.
   */
  readonly settled: boolean;
  /**
   * Set by `WeaveLoader` only (#143): the weave came to rest but stores almost nothing (under
   * `RELAXED_ENERGY`), because its sticks slipped apart while loading. It is not armed.
   */
  readonly relaxed?: boolean;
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
  /** How far a weave's loading ramp had got, s (settling a woven scene only). */
  readonly tensionElapsed?: number;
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
  private readonly weave: SettlerWeave | undefined;
  private readonly detector: EquilibriumDetector;
  private readonly stickOf = new Map<SimBody, number>();
  /** The outcome reached on a frame, until {@link update} hands it over. */
  private pending: SettleOutcome | undefined;
  /** Sim time before which settling may not give up (a restored state gets a fair hold). */
  private giveUpFrom = 0;
  private stopRamp: (() => void) | undefined;
  private stopSampling: (() => void) | undefined;
  private readonly finishListeners = new Set<(outcome: SettleOutcome) => void>();

  constructor(
    readonly world: PhysicsWorld,
    private readonly sticks: readonly SegmentedStick[],
    options: SettleOptions = {},
  ) {
    this.weave = options.weave;
    this.buildHolds = sticks.map((s) => s.held);
    this.playRatios = sticks.map((s) => s.dampingRatio);
    // A weave loads all its sticks through `weave` (they are built bent and stress-free).
    this.bentAngles = sticks.map((s) => {
      if (this.weave || !s.held) return undefined; // a free stick is already straightening
      const angles = s.jointAngles();
      return angles.some((a) => Math.abs(a) > BENT_ANGLE) ? angles : undefined;
    });
    sticks.forEach((s, i) => s.segments.forEach((b) => this.stickOf.set(b, i)));
    this.detector = new EquilibriumDetector(
      sticks.flatMap((s) => s.segments),
      options.equilibrium,
    );

    this.minSeconds = options.minSeconds ?? MIN_SETTLE_SECONDS;
    this.maxSeconds = options.maxSeconds ?? MAX_SETTLE_SECONDS;
    if (!(this.minSeconds > 0) || !Number.isFinite(this.minSeconds)) {
      throw new RangeError(`minSeconds must be a positive number, got ${this.minSeconds}`);
    }
    const loading = this.weave
      ? WEAVE_TENSION_SECONDS
      : this.bentAngles.some((a) => a)
        ? BEND_RAMP_SECONDS
        : 0;
    const shortest = Math.max(this.minSeconds, loading + this.detector.settleTime);
    if (!(this.maxSeconds >= shortest) || !Number.isFinite(this.maxSeconds)) {
      throw new RangeError(
        `maxSeconds must be a finite number ≥ ${shortest} s (the shortest this scene can settle in), got ${this.maxSeconds}`,
      );
    }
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
   * Call after stepping. Returns the outcome once, the first call after settling ended (at rest
   * after {@link minSeconds}, or {@link maxSeconds} ran out), so the caller can save a settled
   * state; otherwise undefined. The phase and damping change on the frame settling ends, whether
   * or not this is called.
   */
  update(): SettleOutcome | undefined {
    const outcome = this.pending;
    this.pending = undefined;
    return outcome;
  }

  /**
   * Calls `listener` on the frame settling ends (after the phase and damping have changed), with
   * how it ended; again each time a restored settling state ends. Returns an unsubscribe.
   */
  onFinish(listener: (outcome: SettleOutcome) => void): () => void {
    this.finishListeners.add(listener);
    return () => this.finishListeners.delete(listener);
  }

  capture(): SettlerState {
    return this.weave && this.state.phase === 'settling'
      ? { ...this.state, tensionElapsed: this.weave.tensionElapsed }
      : this.state;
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
    this.finishListeners.clear();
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
    this.pending = undefined;
    if (this.weave) {
      // Built (stress-free) while building, straight after settling; while settling,
      // `Weave.tension` ramps them every substep, resumed where a restored snapshot left it.
      const { phase } = state;
      if (phase === 'settling') {
        this.weave.tension(WEAVE_TENSION_SECONDS, state.tensionElapsed ?? 0);
      } else {
        this.weave.setTension(phase === 'building' ? 0 : 1);
      }
    }
    this.applyRamp();
    this.applySampling();
  }

  /** Whether the scene is fully loaded at sim time `time` while settling. */
  private loaded(time: number): boolean {
    if (this.weave) return this.weave.tensioned;
    if (!this.bentAngles.some((a) => a)) return true;
    return time - (this.state.settleStart ?? 0) >= BEND_RAMP_SECONDS;
  }

  /**
   * While settling, samples the detector after every frame and ends settling on the frame it is
   * at rest (or out of time). Rest during loading does not count, and a restored settling state
   * starts counting rest afresh, so it is given at least the detector's settle time before it can
   * give up.
   */
  private applySampling(): void {
    this.stopSampling?.();
    this.stopSampling = undefined;
    this.detector.reset();
    const { phase, settleStart = 0 } = this.state;
    if (phase !== 'settling') return;
    // Rest is first sampled a frame from now; one more frame covers float rounding.
    this.giveUpFrom = this.world.time + this.detector.settleTime + 2 * this.world.frameDt;
    const stop = this.world.onAfterStep(() => {
      if (this.sticks.some((s) => s.isRemoved)) {
        stop();
        return;
      }
      const time = this.world.time;
      if (this.loaded(time)) this.detector.update(time);
      else this.detector.reset();
      const seconds = time - settleStart;
      const atRest = seconds >= this.minSeconds && this.detector.settled;
      if (atRest || (seconds >= this.maxSeconds && time >= this.giveUpFrom)) this.finish(atRest);
    });
    this.stopSampling = stop;
  }

  private finish(settled: boolean): void {
    const { maxSpeed, fastest } = this.detector.state;
    const outcome: SettleOutcome = {
      settled,
      seconds: this.world.time - (this.state.settleStart ?? 0),
      maxSpeed,
      fastestStick: fastest && this.stickOf.get(fastest),
    };
    this.apply({ phase: settled ? 'settled' : 'unsettled', outcome });
    this.pending = outcome;
    for (const listener of this.finishListeners) listener(outcome);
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
 * one fixed frame at a time until it is at rest or gives up (at most its `maxSeconds` of sim
 * time, plus the detector's settle time after a restore), and returns how it ended. For scenes
 * that should start settled (e.g. a preset built at load) and for tests; the builder UI steps
 * through `SimController` instead, so the user sees it happen.
 *
 * It steps the world directly, so nothing is saved: a caller that wants Reset to return to the
 * settled state saves it itself (`SimController.saveState`, or make the controller afterwards so
 * its initial state is the settled one) and only when `settled` is true.
 *
 * Throws if `settler` has already finished settling.
 */
export function settleUntilEquilibrium(settler: SceneSettler): SettleOutcome {
  if (settler.phase === 'building') settler.startSettle();
  if (settler.phase !== 'settling') {
    throw new Error(`settleUntilEquilibrium: already ${settler.phase}; rebuild to settle again`);
  }
  // The settler gives up by then; the margin only guards against a scene whose sticks were
  // removed mid-settle (it then stops sampling and would never end).
  const world = settler.world;
  const maxFrames = Math.ceil((settler.maxSeconds + MAX_SETTLE_MARGIN) / world.frameDt);
  for (let i = 0; i < maxFrames; i++) {
    world.step();
    const outcome = settler.update();
    if (outcome) return outcome;
  }
  throw new Error('settleUntilEquilibrium: the settler stopped sampling (sticks removed?)');
}

/** Extra sim time {@link settleUntilEquilibrium} allows past `maxSeconds`, s (a restore's hold). */
const MAX_SETTLE_MARGIN = 5;
