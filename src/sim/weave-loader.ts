/**
 * Loads a woven bomb in the running app (#15): tensions a {@link Weave} under the settling damping
 * ratio, waits until it has come to rest, then arms it, switching the joints to play damping so
 * that an explosion runs at the play ratio (#61 showed the weave holds there).
 *
 * Phases: `loading` (the tension ramp, then settling, at `STICK_SIM_TUNING.settlingDampingRatio`)
 * → `armed` (play damping: each stick's definition ζ). The check runs once per fixed frame, at the
 * start of the next one, from a substep listener, so the loader needs no per-frame call.
 *
 * Jolt snapshots hold neither the tension ramp (a JS substep listener) nor spring settings.
 * {@link WeaveLoader.bind} therefore records the loader's state with every save and re-applies
 * the matching one after every reset, as `SceneSettler` does for the builder. Once armed it asks
 * the controller to save, so Reset returns to the armed bomb rather than loading it again.
 *
 * Headless; sim units.
 */
import { EquilibriumDetector, type EquilibriumOptions } from './equilibrium';
import type { ResetTarget, SimController } from './sim-controller';
import { STICK_SIM_TUNING } from './stick-mapping';
import type { Weave } from './weave';
import type { PhysicsWorld } from './world';

/** How long the loading ramp takes, s of sim time (as in `weave.test.ts`). */
export const WEAVE_TENSION_SECONDS = 0.5;

export type WeavePhase = 'loading' | 'armed';

/** What {@link WeaveLoader.capture} records; plain data. */
export interface WeaveLoaderState {
  readonly phase: WeavePhase;
  /** How far the tension ramp had got, s (loading only). */
  readonly elapsed?: number;
}

export interface WeaveLoaderOptions {
  /** Default {@link WEAVE_TENSION_SECONDS}. */
  readonly tensionSeconds?: number;
  /** The joints' damping ratio once armed. Default: each stick's ratio when the loader is made. */
  readonly playDampingRatio?: number;
  readonly equilibrium?: EquilibriumOptions;
}

export class WeaveLoader {
  private state: WeaveLoaderState = { phase: 'loading', elapsed: 0 };
  private readonly detector: EquilibriumDetector;
  private readonly tensionSeconds: number;
  private readonly playRatios: readonly number[];
  private readonly armedListeners = new Set<() => void>();
  private lastCheckedFrame = -1;
  private readonly unlisten: () => void;

  /** Starts loading at once. */
  constructor(
    private readonly world: PhysicsWorld,
    readonly weave: Weave,
    options: WeaveLoaderOptions = {},
  ) {
    this.tensionSeconds = options.tensionSeconds ?? WEAVE_TENSION_SECONDS;
    if (!(this.tensionSeconds >= 0) || !Number.isFinite(this.tensionSeconds)) {
      throw new RangeError(
        `tensionSeconds must be a finite number ≥ 0, got ${this.tensionSeconds}`,
      );
    }
    this.playRatios = weave.sticks.map((s) => options.playDampingRatio ?? s.dampingRatio);
    this.detector = new EquilibriumDetector(
      weave.sticks.flatMap((s) => s.segments),
      options.equilibrium,
    );
    this.unlisten = world.onBeforeSubstep(() => this.check());
    this.apply(this.state);
  }

  get phase(): WeavePhase {
    return this.state.phase;
  }

  get armed(): boolean {
    return this.state.phase === 'armed';
  }

  /** Calls `listener` when the weave arms (after a reset, again each time). Returns an unsubscribe. */
  onArmed(listener: () => void): () => void {
    this.armedListeners.add(listener);
    return () => this.armedListeners.delete(listener);
  }

  capture(): WeaveLoaderState {
    return this.state.phase === 'loading'
      ? { phase: 'loading', elapsed: this.weave.tensionElapsed }
      : this.state;
  }

  /** Re-applies a captured state (after a snapshot restore): the ramp and the damping. */
  restore(state: WeaveLoaderState): void {
    this.apply(state);
  }

  /**
   * Keeps the loader in step with `controller`: arming saves the state (so Reset returns to the
   * armed bomb), each save records the loader's state, and each reset re-applies the state of
   * what it restored (the initial state is loading from the start). Returns an unbind function.
   */
  bind(controller: Pick<SimController, 'onSave' | 'onReset' | 'saveState'>): () => void {
    const initial: WeaveLoaderState = { phase: 'loading', elapsed: 0 };
    let saved: WeaveLoaderState | undefined;
    const offArmed = this.onArmed(() => controller.saveState());
    const offSave = controller.onSave(() => {
      saved = this.capture();
    });
    const offReset = controller.onReset((target: ResetTarget) => {
      this.restore(target === 'saved' && saved ? saved : initial);
      if (target === 'initial') saved = undefined;
    });
    return () => {
      offArmed();
      offSave();
      offReset();
    };
  }

  /** Stops listening to the world. */
  dispose(): void {
    this.unlisten();
    this.armedListeners.clear();
  }

  /** Once per frame (first substep of the next one): arms a tensioned weave that has settled. */
  private check(): void {
    const frame = this.world.frameCount;
    if (frame === this.lastCheckedFrame) return;
    this.lastCheckedFrame = frame;
    if (this.state.phase !== 'loading') return;
    const settled = this.detector.update(this.world.time).settled;
    if (!this.weave.tensioned || !settled) return;
    this.apply({ phase: 'armed' });
    for (const listener of this.armedListeners) listener();
  }

  private apply(state: WeaveLoaderState): void {
    const weave = this.weave;
    if (state.phase === 'loading') {
      weave.setDampingRatio(STICK_SIM_TUNING.settlingDampingRatio);
      weave.tension(this.tensionSeconds, state.elapsed ?? 0);
    } else {
      // Rest shapes straight (the ramp's end), then play damping.
      weave.tension(this.tensionSeconds, this.tensionSeconds);
      weave.sticks.forEach((stick, i) => stick.setDampingRatio(this.playRatios[i]!));
    }
    this.detector.reset();
    this.lastCheckedFrame = this.world.frameCount;
    this.state = state;
  }
}
