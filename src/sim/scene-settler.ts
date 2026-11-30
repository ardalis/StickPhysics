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
 * from the built (stress-free) bend to straight over `STICK_SIM_TUNING.weaveTensionSeconds`, as a
 * function of the sim time since Settle started, so a restored snapshot gets exactly the rest
 * shapes it was saved with. It settles until the weave is loaded and at rest (at most
 * {@link WEAVE_SETTLE_SECONDS}), then returns to play damping like any scene (the weave holds
 * there since #61). A tensioned weave switched to play damping before it is at rest can keep
 * moving.
 */
import { EquilibriumDetector } from './equilibrium';
import type { ResetTarget, SimController } from './sim-controller';
import type { SegmentedStick } from './stick-body';
import { STICK_SIM_TUNING } from './stick-mapping';
import type { PhysicsWorld } from './world';

/** How long Settle runs the damped simulation, s of sim time. */
export const SETTLE_SECONDS = 1;
/**
 * Longest Settle runs for a woven scene, s. A weave settles until it is loaded and at rest
 * (`EquilibriumDetector` defaults); if it has not by then, it switches to play damping anyway.
 * How long a weave takes to come to rest is chaotic (#84): the 3 × 3 basket weaves take 1.5 s
 * in most runs and more than 8 s in some.
 */
export const WEAVE_SETTLE_SECONDS = 4;

/** What the settler needs of a woven scene's weave (`Weave`). */
export interface SettlerWeave {
  /** 0 = the built, stress-free shape; 1 = straight (`Weave.setTension`). */
  setTension(fraction: number): void;
}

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
  /** Whether the weave's rest shapes were last set straight (skips re-setting them). */
  private weaveTensioned = false;
  /** A weave's Settle ends once this says every segment is at rest. */
  private readonly detector: EquilibriumDetector | undefined;

  /**
   * `weave`: the scene's weave, if it is woven; Settle then loads it (see the module comment),
   * instead of ramping the held bent sticks (#47) itself. `settleSeconds` defaults to
   * {@link WEAVE_SETTLE_SECONDS} for a weave, else {@link SETTLE_SECONDS} (at least
   * {@link BENT_SETTLE_SECONDS} when a stick is held bent).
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
    if (weave) {
      // The ramp advances every substep, as `Weave.tension` does: stepping it once a frame (sim
      // time only advances per frame) left the basket weave's tips in a flutter that never died
      // down. The substep's time is the frame's start plus the substeps done, so a restored
      // snapshot gets the same ramp. The listener lives as long as the world (the builder builds
      // a new world, and a new settler, for every edit).
      let frame = -1;
      let substep = 0;
      world.onBeforeSubstep((h) => {
        if (world.frameCount !== frame) {
          frame = world.frameCount;
          substep = 0;
        }
        substep++;
        if (this.state.phase !== 'settling') return;
        const fraction = this.tensionFraction(world.time + substep * h);
        if (fraction < 1 || !this.weaveTensioned) weave.setTension(fraction);
        this.weaveTensioned = fraction >= 1;
      });
    }
  }

  /** How far the weave's loading ramp has got at sim time `time` while settling, 0–1. */
  private tensionFraction(time = this.world.time): number {
    const elapsed = time - (this.state.settleStart ?? 0);
    return Math.min(1, Math.max(0, elapsed / STICK_SIM_TUNING.weaveTensionSeconds));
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
    return Math.min(1, Math.max(0, (this.world.time - settleStart) / this.settleSeconds));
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
    const atRest =
      this.detector !== undefined &&
      this.detector.update(this.world.time).settled &&
      this.tensionFraction() >= 1;
    if (!atRest && this.progress < 1) return false;
    this.apply({ phase: 'settled' });
    return true;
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
      const { phase } = state;
      const fraction = phase === 'building' ? 0 : phase === 'settled' ? 1 : this.tensionFraction();
      this.weave.setTension(fraction);
      this.weaveTensioned = fraction >= 1;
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
