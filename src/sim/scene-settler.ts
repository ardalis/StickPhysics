/**
 * Settle (#12, story #3): releases every stick of a built scene into a damped run, so the
 * structure can come to rest before normal play.
 *
 * Phases: `building` (sticks held as the description says, play damping: each definition's ζ)
 * → `settling` (all released, hinges at `STICK_SIM_TUNING.settlingDampingRatio`) → `settled`
 * (all released, play damping again). Settling lasts {@link SETTLE_SECONDS} of sim time: a fixed run until #13 adds
 * equilibrium detection and ends it when the structure is actually at rest.
 *
 * Sticks held bent at build (#47) are loaded gently, as `weave.ts` loads a weave: when settling
 * starts, their rest angles are set to the built bend and ramp to straight over
 * {@link BEND_RAMP_SECONDS} (smoothstep), so they press on their neighbours as they try to
 * straighten instead of springing at once; settling then lasts at least
 * {@link BENT_SETTLE_SECONDS} (ADR 004's weave settles 1.5 s after loading). Outside the ramp
 * every rest angle is straight, so a bent stick stores its bending energy throughout.
 *
 * Jolt snapshots (`PhysicsWorld.saveState`) hold neither motion types nor spring settings, so a
 * restored snapshot keeps whatever the bodies had before the restore. {@link SceneSettler.bind}
 * records the settler's state with each save and re-applies the matching one after each reset.
 *
 * A woven scene (#14) also needs loading: given its weave, Settle ramps the sticks' rest shapes
 * from the built (stress-free) bend to straight over `WEAVE_TENSION_SECONDS` (`Weave.tension`, every substep); a
 * save records how far the ramp had got and a Reset resumes it there, as `WeaveLoader` does for
 * the woven bomb scene (#15). Like that loader, it settles until the weave is loaded and at rest,
 * however long that takes, and only then returns to play damping: a woven bomb that is at rest
 * holds at play damping (#61), but one switched while still moving keeps a cm/s flap (#84).
 * How long it takes is chaotic (#84): 1.3–11 s for the basket weave under small changes to its
 * layout, and in about one run in twenty it does not come to rest at all; Back to building
 * leaves such a run.
 */
import { EquilibriumDetector } from './equilibrium';
import type { ResetTarget, SimController } from './sim-controller';
import type { SegmentedStick } from './stick-body';
import { STICK_SIM_TUNING } from './stick-mapping';
import type { Weave } from './weave';
import { WEAVE_TENSION_SECONDS } from './weave-loader';
import type { PhysicsWorld } from './world';

/** How long Settle runs the damped simulation, s of sim time. */
export const SETTLE_SECONDS = 1;
/**
 * The progress bar's time scale for a woven scene's Settle, s: progress approaches (but does not
 * reach) 1 over this long. A weave's Settle has no time limit; it ends when the weave is at rest.
 */
export const WEAVE_SETTLE_SECONDS = 4;

/** What the settler needs of a woven scene's weave (`Weave`). */
export type SettlerWeave = Pick<Weave, 'tension' | 'tensionElapsed' | 'tensioned' | 'setTension'>;

/** How long a held bent stick's rest shape takes to straighten once settling starts, s (#47). */
export const BEND_RAMP_SECONDS = 0.5;
/**
 * Shortest settle when any stick starts bent, s: the ramp plus the 1.5 s `weave.test.ts`'s basket
 * weave takes to come to rest after loading (ADR 004).
 */
export const BENT_SETTLE_SECONDS = BEND_RAMP_SECONDS + 1.5;
/** A built joint bent less than this is straight, rad. */
const BENT_ANGLE = 1e-6;

export type BuildPhase = 'building' | 'settling' | 'settled';

/** What {@link SceneSettler.capture} records; plain data. */
export interface SettlerState {
  readonly phase: BuildPhase;
  /** Sim time settling started, s (settling only). */
  readonly settleStart?: number;
  /** How far a weave's loading ramp had got, s (settling a woven scene only). */
  readonly tensionElapsed?: number;
}

export class SceneSettler {
  private state: SettlerState = { phase: 'building' };
  /** Each stick's held flag as built: what `building` restores. */
  private readonly buildHolds: readonly boolean[];
  /** Each stick's damping ratio as built (its definition's ζ): the play damping. */
  private readonly playRatios: readonly number[];
  /** The built joint angles of each stick held bent at build, else undefined (#47). */
  private readonly bentAngles: readonly (readonly number[] | undefined)[];
  private readonly settleSeconds: number;
  private stopRamp: (() => void) | undefined;
  /** A weave's Settle ends once this says every segment is at rest. */
  private readonly detector: EquilibriumDetector | undefined;

  /**
   * `weave`: the scene's weave, if it is woven; Settle then loads it and ends once it is at rest
   * (see the module comment), instead of ramping the held bent sticks (#47) itself.
   * `settleSeconds`: how long Settle lasts (default {@link SETTLE_SECONDS}, at least
   * {@link BENT_SETTLE_SECONDS} when a stick is held bent); for a weave, only the progress bar's
   * time scale (default {@link WEAVE_SETTLE_SECONDS}).
   */
  constructor(
    private readonly world: PhysicsWorld,
    private readonly sticks: readonly SegmentedStick[],
    settleSeconds?: number,
    private readonly weave?: SettlerWeave,
  ) {
    const requested = settleSeconds ?? (weave ? WEAVE_SETTLE_SECONDS : SETTLE_SECONDS);
    if (!(requested > 0) || !Number.isFinite(requested)) {
      throw new RangeError(`settleSeconds must be a positive number, got ${settleSeconds}`);
    }
    this.buildHolds = sticks.map((s) => s.held);
    this.playRatios = sticks.map((s) => s.dampingRatio);
    // A weave loads all its sticks through `weave` (they are built bent and stress-free).
    this.bentAngles = sticks.map((s) => {
      if (weave || !s.held) return undefined; // a free stick is already straightening
      const angles = s.jointAngles();
      return angles.some((a) => Math.abs(a) > BENT_ANGLE) ? angles : undefined;
    });
    this.settleSeconds = this.bentAngles.some((a) => a)
      ? Math.max(requested, BENT_SETTLE_SECONDS)
      : requested;
    this.detector = weave ? new EquilibriumDetector(sticks.flatMap((s) => s.segments)) : undefined;
  }

  /**
   * How long settling lasts at most, s: longer when sticks start bent
   * ({@link BENT_SETTLE_SECONDS}); a weave's ends sooner once it is at rest.
   */
  get settleDuration(): number {
    return this.settleSeconds;
  }

  get phase(): BuildPhase {
    return this.state.phase;
  }

  /** How far settling has got, 0–1 (0 while building, 1 once settled). */
  get progress(): number {
    const { phase, settleStart = 0 } = this.state;
    if (phase === 'building') return 0;
    if (phase === 'settled') return 1;
    const fraction = Math.max(0, (this.world.time - settleStart) / this.settleSeconds);
    // A weave settles until it is at rest, so its bar never claims to be done before then.
    return this.weave ? Math.min(0.99, fraction) : Math.min(1, fraction);
  }

  /** Releases every stick under settling damping. Only from `building`; returns whether it started. */
  startSettle(): boolean {
    if (this.state.phase !== 'building') return false;
    this.apply({ phase: 'settling', settleStart: this.world.time });
    return true;
  }

  /**
   * Call after stepping. Ends settling once its time is up, or for a weave once it is loaded and
   * at rest (play damping again), and returns true that one time, so the caller can save the
   * settled state.
   */
  update(): boolean {
    if (this.state.phase !== 'settling') return false;
    const done = this.detector
      ? this.detector.update(this.world.time).settled && this.weave!.tensioned
      : this.progress >= 1;
    if (!done) return false;
    this.apply({ phase: 'settled' });
    return true;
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
   * is `building`). Returns a function that unbinds it.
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
    };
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
    this.detector?.reset();
    if (this.weave) {
      // Built (stress-free) while building, straight once settled; while settling, `Weave.tension`
      // ramps them every substep, resumed where a restored snapshot left it (as `WeaveLoader`).
      const { phase } = state;
      if (phase === 'settling') {
        this.weave.tension(WEAVE_TENSION_SECONDS, state.tensionElapsed ?? 0);
      } else {
        this.weave.setTension(phase === 'settled' ? 1 : 0);
      }
    }
    this.applyRamp();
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
