/**
 * Loads a woven bomb in the running app (#15): tensions a {@link Weave} under the settling damping
 * ratio, waits until it has come to rest, then arms it, switching the joints to play damping so
 * that an explosion runs at the play ratio (#61 showed the weave holds there).
 *
 * It is #67's {@link SceneSettler} with the weave (the builder's woven Settle runs the same
 * code), started at once. Phases: `loading` (the tension ramp, then settling, at
 * `STICK_SIM_TUNING.settlingDampingRatio`) → `armed` (at rest; play damping: each stick's
 * definition ζ) or `unsettled` (still moving after {@link WEAVE_LOAD_MAX_SECONDS}; play damping,
 * nothing saved) or `relaxed` (at rest, but storing less than {@link RELAXED_ENERGY}: the sticks
 * slipped apart while loading, #143; play damping, nothing saved). Arming is therefore bounded,
 * and a bomb that does not come to rest, or holds nothing, is reported rather than armed. Since #84's fix (ADR 001's Baumgarte amendment), the
 * standard basket weave arms within 1.2–4.1 s under every layout perturbation measured, and
 * since #99's layout rule (`wovenSegmentCount`) the jumbo one does too. A custom stick's bomb
 * that does not come to rest is reported by the Explosion panel.
 *
 * Jolt snapshots hold neither the tension ramp (a JS substep listener) nor spring settings.
 * {@link WeaveLoader.bind} therefore records the loader's state with every save and re-applies
 * the matching one after every reset. Once armed it asks the controller to save, so Reset returns
 * to the armed bomb rather than loading it again.
 *
 * Headless; sim units.
 */
import type { EquilibriumOptions } from './equilibrium';
import { RELAXED_ENERGY } from './relaxed-energy';
import {
  SceneSettler,
  type BuildPhase,
  type SettleOutcome,
  type SettlerState,
} from './scene-settler';
import type { ResetTarget, SimController } from './sim-controller';
import type { Weave } from './weave';
import type { PhysicsWorld } from './world';

export { WEAVE_TENSION_SECONDS } from './weave';

export type WeavePhase = 'loading' | 'armed' | 'unsettled' | 'relaxed';

export { RELAXED_ENERGY };

/**
 * How long a woven bomb may take to load before it is reported as not coming to rest, s of sim
 * time: 2.5× the slowest standard or mini basket weave measured since #84 (4.1 s, under layout
 * perturbations, other ground sizes, surfaces and gravities). Shorter than the builder's
 * `MAX_SETTLE_SECONDS` (20 s), which allows for any layout a user builds.
 */
export const WEAVE_LOAD_MAX_SECONDS = 10;

/**
 * What {@link WeaveLoader.capture} records: the settler's state, plus whether the loader judged
 * it relaxed, plain data, to pass back to {@link WeaveLoader.restore} only. Its `phase` is the
 * settler's (`settling` while the loader is `loading`, `settled` once `armed` or `relaxed`,
 * `unsettled`). The verdict is recorded rather than measured again on restore: a state saved at
 * rest after the bomb went off stores nothing too, but it is the armed bomb's, not a relaxed one.
 */
export interface WeaveLoaderState extends SettlerState {
  /** Loading ended at rest storing nothing (#143). Absent: it did not (every shipped state). */
  readonly relaxed?: boolean;
}

export interface WeaveLoaderOptions {
  /** The joints' damping ratio once loading ends. Default: each stick's ratio when the loader is made. */
  readonly playDampingRatio?: number;
  readonly equilibrium?: EquilibriumOptions;
  /** Loading gives up after this, s of sim time. Default {@link WEAVE_LOAD_MAX_SECONDS}. */
  readonly maxSeconds?: number;
}

const PHASES: Readonly<Record<BuildPhase, WeavePhase>> = {
  building: 'loading', // not reached: the loader starts settling at once and never goes back
  settling: 'loading',
  settled: 'armed', // or `relaxed`, when it stores nothing
  unsettled: 'unsettled',
};

export class WeaveLoader {
  private readonly settler: SceneSettler;
  /** The state loading started from: what a Reset to the initial snapshot re-applies. */
  private readonly initial: WeaveLoaderState;
  /** Whether the settler's `settled` state stores nothing (#143): the loader is `relaxed`. */
  private relaxed = false;
  private readonly finishListeners = new Set<(outcome: SettleOutcome) => void>();

  /** Starts loading at once. */
  constructor(
    world: PhysicsWorld,
    readonly weave: Weave,
    options: WeaveLoaderOptions = {},
  ) {
    // The settler takes each stick's ratio when it is made as the play ratio.
    if (options.playDampingRatio !== undefined) weave.setDampingRatio(options.playDampingRatio);
    this.settler = new SceneSettler(world, weave.sticks, {
      weave,
      ...(options.equilibrium && { equilibrium: options.equilibrium }),
      maxSeconds: options.maxSeconds ?? WEAVE_LOAD_MAX_SECONDS,
    });
    // Registered first, so the loader has judged the weave before anyone else hears of it.
    this.settler.onFinish((outcome) => {
      this.relaxed = outcome.settled && this.storesNothing();
      const reported = this.outcome ?? outcome;
      for (const listener of this.finishListeners) listener(reported);
    });
    this.settler.startSettle();
    this.initial = this.settler.capture();
  }

  get phase(): WeavePhase {
    return this.relaxed ? 'relaxed' : PHASES[this.settler.phase];
  }

  get armed(): boolean {
    return this.phase === 'armed';
  }

  /** Loading gives up after this long, s of sim time. */
  get maxSeconds(): number {
    return this.settler.maxSeconds;
  }

  /**
   * How loading ended (`armed`, `unsettled` and `relaxed` only). A relaxed weave came to rest,
   * but its outcome says `settled: false` (it is not armed) and `relaxed: true`.
   */
  get outcome(): SettleOutcome | undefined {
    const outcome = this.settler.outcome;
    return outcome && this.relaxed ? { ...outcome, settled: false, relaxed: true } : outcome;
  }

  /** Calls `listener` when the weave arms (after a reset, again each time). Returns an unsubscribe. */
  onArmed(listener: () => void): () => void {
    return this.onFinish((outcome) => {
      if (outcome.settled) listener();
    });
  }

  /**
   * Calls `listener` on the frame loading ends, armed (`outcome.settled`) or not (still moving,
   * or `outcome.relaxed`), after the damping has switched; after a reset, again each time.
   * Returns an unsubscribe.
   */
  onFinish(listener: (outcome: SettleOutcome) => void): () => void {
    this.finishListeners.add(listener);
    return () => this.finishListeners.delete(listener);
  }

  capture(): WeaveLoaderState {
    const state = this.settler.capture();
    return this.relaxed ? { ...state, relaxed: true } : state;
  }

  /**
   * Re-applies a captured state (after a snapshot restore): the ramp, the damping, and whether
   * loading ended relaxed.
   */
  restore(state: WeaveLoaderState): void {
    const { relaxed = false, ...settler } = state;
    this.settler.restore(settler);
    this.relaxed = relaxed && settler.phase === 'settled';
  }

  /**
   * Keeps the loader in step with `controller`: arming saves the state (so Reset returns to the
   * armed bomb), each save records the loader's state, and each reset re-applies the state of
   * what it restored (the initial state is loading from the start). Returns an unbind function.
   */
  bind(controller: Pick<SimController, 'onSave' | 'onReset' | 'saveState'>): () => void {
    let saved: WeaveLoaderState | undefined;
    const offArmed = this.onArmed(() => controller.saveState());
    const offSave = controller.onSave(() => {
      saved = this.capture();
    });
    const offReset = controller.onReset((target: ResetTarget) => {
      this.restore(target === 'saved' && saved ? saved : this.initial);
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
    this.finishListeners.clear();
    this.settler.dispose();
  }

  /** Whether the weave stores less than {@link RELAXED_ENERGY}. */
  private storesNothing(): boolean {
    return this.weave.elasticEnergy() < RELAXED_ENERGY;
  }
}
