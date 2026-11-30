/**
 * Playback controls for a running simulation (#11): play/pause, single-step, slow motion, and
 * reset to the last saved or initial state, plus the numbers the debug overlay shows.
 *
 * Headless: the browser calls {@link SimController.advance} once per display frame with the
 * elapsed wall time, exactly as it would call `FixedStepLoop.advance`; tests call it (or
 * {@link SimController.stepOnce}) directly.
 *
 * Reset restores a Jolt snapshot (`PhysicsWorld.saveState`) rather than rebuilding the scene, so
 * the bodies (and everything holding them, like the renderer) stay the same objects. See
 * `WorldSnapshot` for what a snapshot does and does not include, and
 * `docs/plans/2026-11-29-issue-011-sim-controls.md` for why.
 */
import { ContactCounter } from './contacts';
import { totalKineticEnergy, type ElasticEnergySource } from './energy';
import { FixedStepLoop, type FixedStepLoopOptions } from './loop';
import type { PhysicsWorld, WorldSnapshot } from './world';

/** Slow-motion range for {@link SimController.timeScale} (simulated s per real s). */
export const MIN_TIME_SCALE = 0.05;
export const MAX_TIME_SCALE = 1;

export type ResetTarget = 'saved' | 'initial';

export interface SimControllerOptions {
  /** Loop settings other than the step function and frame length, which come from the world. */
  readonly loop?: Omit<FixedStepLoopOptions, 'step' | 'frameDt'>;
  /** Start paused. Default false. */
  readonly paused?: boolean;
  /**
   * Count contacts for {@link SimController.stats} (adds a Jolt contact listener, which costs a
   * WASM→JS call per contact pair per substep). Default true; can change later.
   */
  readonly countContacts?: boolean;
  readonly elasticEnergySource?: ElasticEnergySource;
}

/** What the debug overlay shows. Energies are in sim units (see `energyFromSim`). */
export interface SimStats {
  /** Simulated time, s. */
  readonly time: number;
  readonly frameCount: number;
  readonly playing: boolean;
  /** Requested slow-motion factor. */
  readonly timeScale: number;
  /** Measured simulated s per wall s (0 while paused). */
  readonly simSpeed: number;
  /** The last advance had to drop simulated time (the machine could not keep up). */
  readonly isBehind: boolean;
  /** All bodies, static ground included. */
  readonly bodyCount: number;
  /** Contact pairs; undefined when contact counting is off or right after a reset. */
  readonly contactCount: number | undefined;
  readonly kineticEnergy: number;
  /** Undefined until an {@link ElasticEnergySource} is set (#9). */
  readonly elasticEnergy: number | undefined;
}

export class SimController {
  readonly loop: FixedStepLoop;
  /** Supplies elastic energy for {@link stats}; set by the stick model (#9). */
  elasticEnergySource: ElasticEnergySource | undefined;

  private running: boolean;
  private initial: WorldSnapshot;
  private saved: WorldSnapshot | undefined;
  private contacts: ContactCounter | undefined;
  private readonly resetListeners = new Set<(target: ResetTarget) => void>();
  private readonly saveListeners = new Set<() => void>();
  private disposed = false;

  constructor(
    readonly world: PhysicsWorld,
    options: SimControllerOptions = {},
  ) {
    const { timeScale = MAX_TIME_SCALE, ...loopOptions } = options.loop ?? {};
    this.loop = new FixedStepLoop({
      ...loopOptions,
      timeScale: clampTimeScale(timeScale),
      step: () => world.step(),
      frameDt: world.frameDt,
    });
    this.running = !options.paused;
    this.elasticEnergySource = options.elasticEnergySource;
    if (options.countContacts !== false) this.contacts = new ContactCounter(world);
    this.initial = world.saveState();
  }

  get playing(): boolean {
    return this.running;
  }

  /** Whether {@link stats} counts contacts. Turn off while nobody looks: it slows stepping. */
  get countContacts(): boolean {
    return this.contacts !== undefined;
  }

  set countContacts(on: boolean) {
    if (on === this.countContacts) return;
    if (on) {
      this.contacts = new ContactCounter(this.world);
      this.contacts.markStale(); // nothing counted until the next step
    } else {
      this.contacts?.dispose();
      this.contacts = undefined;
    }
  }

  /** Measured simulated s per wall s; 0 while paused. */
  get simSpeed(): number {
    return this.running ? this.loop.simSpeed : 0;
  }

  /** Simulated time, s (the world's). */
  get time(): number {
    return this.world.time;
  }

  play(): void {
    if (this.running) return;
    this.running = true;
    // Accumulate time and measure speed afresh, not from before the pause.
    this.loop.reset();
  }

  pause(): void {
    this.running = false;
  }

  /** Plays if paused, pauses if playing. Returns whether it is now playing. */
  togglePlaying(): boolean {
    if (this.running) this.pause();
    else this.play();
    return this.running;
  }

  /** Simulated s per real s, kept within [{@link MIN_TIME_SCALE}, {@link MAX_TIME_SCALE}]. */
  get timeScale(): number {
    return this.loop.timeScale;
  }

  set timeScale(value: number) {
    this.loop.timeScale = clampTimeScale(value);
  }

  /**
   * Accounts for `realDtSeconds` of wall time: steps the world while playing, does nothing while
   * paused (paused time is not owed later).
   */
  advance(realDtSeconds: number): void {
    this.assertAlive();
    if (this.running) this.loop.advance(realDtSeconds);
  }

  /** Advances exactly one fixed frame. Only while paused; returns whether it stepped. */
  stepOnce(): boolean {
    this.assertAlive();
    if (this.running) return false;
    this.world.step();
    return true;
  }

  /** Remembers the current state as the target for {@link reset}, replacing any earlier save. */
  saveState(): void {
    this.assertAlive();
    const snapshot = this.world.saveState();
    this.saved?.dispose();
    this.saved = snapshot;
    for (const listener of this.saveListeners) listener();
  }

  /**
   * Calls `listener` after every {@link saveState}, so code that keeps state Jolt snapshots do
   * not hold (e.g. #12's held sticks and settling damping) can record its own alongside. Returns
   * a function that removes it.
   */
  onSave(listener: () => void): () => void {
    this.saveListeners.add(listener);
    return () => this.saveListeners.delete(listener);
  }

  /** Whether {@link reset} would restore a saved state (rather than the initial one). */
  get hasSavedState(): boolean {
    return this.saved?.isCompatible(this.world) ?? false;
  }

  /** Sim time of the saved state, s, if there is a usable one. */
  get savedTime(): number | undefined {
    return this.saved?.isCompatible(this.world) ? this.saved.time : undefined;
  }

  /** Forgets the saved state, so {@link reset} goes back to the initial one. */
  clearSavedState(): void {
    this.saved?.dispose();
    this.saved = undefined;
  }

  /**
   * Restores the last saved state, or the initial state if nothing usable was saved. Snapshots
   * taken before a body or constraint was added or removed no longer fit and are dropped; if even the initial
   * one no longer fits, the current state becomes the new initial state (nothing moves).
   * Keeps the play/pause state and time scale. Returns what was restored.
   */
  reset(): ResetTarget {
    this.assertAlive();
    let target: ResetTarget;
    if (this.saved?.isCompatible(this.world)) {
      target = 'saved';
      this.world.restoreState(this.saved);
    } else {
      this.clearSavedState();
      target = 'initial';
      if (this.initial.isCompatible(this.world)) {
        this.world.restoreState(this.initial);
      } else {
        this.initial.dispose();
        this.initial = this.world.saveState();
      }
    }
    this.loop.reset();
    this.contacts?.markStale();
    for (const listener of this.resetListeners) listener(target);
    return target;
  }

  /**
   * Calls `listener` after every {@link reset}, so code that keeps simulation state outside Jolt
   * (e.g. #10's press-point forces) can restore its own. Returns a function that removes it.
   */
  onReset(listener: (target: ResetTarget) => void): () => void {
    this.resetListeners.add(listener);
    return () => this.resetListeners.delete(listener);
  }

  stats(): SimStats {
    this.assertAlive();
    const world = this.world;
    return {
      time: world.time,
      frameCount: world.frameCount,
      playing: this.running,
      timeScale: this.loop.timeScale,
      simSpeed: this.simSpeed,
      isBehind: this.running && this.loop.isBehind,
      bodyCount: world.bodyCount,
      contactCount: this.contacts?.count,
      kineticEnergy: totalKineticEnergy(world.allBodies()),
      elasticEnergy: this.elasticEnergySource?.(),
    };
  }

  /** Frees the snapshots and the contact listener; the world itself stays the caller's. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearSavedState();
    this.initial.dispose();
    this.contacts?.dispose();
    this.resetListeners.clear();
    this.saveListeners.clear();
  }

  private assertAlive(): void {
    if (this.disposed) throw new Error('SimController: used after dispose().');
  }
}

/** Clamps to [{@link MIN_TIME_SCALE}, {@link MAX_TIME_SCALE}]; rejects non-finite values. */
export function clampTimeScale(value: number): number {
  if (!Number.isFinite(value)) throw new RangeError(`timeScale must be finite, got ${value}`);
  return Math.min(Math.max(value, MIN_TIME_SCALE), MAX_TIME_SCALE);
}
