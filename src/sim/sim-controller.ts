/**
 * Playback controls for a running simulation (#11): play/pause, single-step, slow motion, and
 * reset to the last saved or initial state, plus the numbers the debug overlay shows.
 *
 * Headless: the browser calls {@link SimController.advance} once per display frame with the
 * elapsed wall time, exactly as it would call `FixedStepLoop.advance`; tests call it (or
 * {@link SimController.stepOnce}) directly.
 *
 * **Freezing (#131).** A settled scene can be frozen: {@link SimController.freeze} stops all
 * stepping (not even a paused-style Step), so every body keeps its pose bit for bit and nothing
 * moves on screen. No step runs while frozen, so thawing needs no restore: the world is exactly
 * the state that froze. Step and Reset thaw it; the owner (the worker's `SimHost`) decides when
 * to freeze and which other changes thaw.
 *
 * Reset restores a Jolt snapshot (`PhysicsWorld.saveState`) rather than rebuilding the scene, so
 * the bodies (and everything holding them, like the renderer) stay the same objects. See
 * `WorldSnapshot` for what a snapshot does and does not include, and
 * `docs/plans/2026-11-29-issue-011-sim-controls.md` for why.
 */
import { readContacts, summarizeFriction, type FrictionSummary } from './contact-forces';
import { ContactCounter } from './contacts';
import { EquilibriumDetector, type EquilibriumOptions } from './equilibrium';
import { totalKineticEnergy, type ElasticEnergySource } from './energy';
import { isInWorld } from './ground';
import { FixedStepLoop, type FixedStepLoopOptions } from './loop';
import { PoseChangeTracker } from './pose-change';
import { MAX_TIME_SCALE, clampTimeScale } from './time-scale';
import type { PhysicsWorld, SimBody, WorldSnapshot } from './world';

/** Slow-motion range for {@link SimController.timeScale} (simulated s per real s). */
export { MIN_TIME_SCALE, MAX_TIME_SCALE, clampTimeScale } from './time-scale';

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
  /**
   * Track stability (#13): equilibrium after every frame, and contact friction on demand, for
   * {@link SimController.stability}. Reads every body each frame, so turn it on only while it is
   * shown. Default false; can change later.
   */
  readonly trackStability?: boolean;
  /** Thresholds for the equilibrium detector. */
  readonly equilibrium?: EquilibriumOptions;
}

/** Stability readout (#13), from {@link SimController.stability}. Sim units. */
export interface StabilityReport {
  /** Every dynamic body has stayed below the rest speed for the settle time. */
  readonly settled: boolean;
  /** How long everything has been below the rest speed, s. */
  readonly restingFor: number;
  /** The fastest body's peak point speed, cm/s. */
  readonly maxSpeed: number;
  /** The rest speed the detector uses, cm/s. */
  readonly restSpeed: number;
  /** Per-contact friction utilization, summarised. */
  readonly friction: FrictionSummary;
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
  /** Of the bodies still in the world: one that fell off the ground (#83) is left out. */
  readonly kineticEnergy: number;
  /** Undefined until an {@link ElasticEnergySource} is set (#9). */
  readonly elasticEnergy: number | undefined;
  /** Undefined unless stability tracking is on (#13). */
  readonly stability: StabilityReport | undefined;
}

export class SimController {
  readonly loop: FixedStepLoop;
  /** Supplies elastic energy for {@link stats}; set by the stick model (#9). */
  elasticEnergySource: ElasticEnergySource | undefined;

  private running: boolean;
  private isFrozen = false;
  private initial: WorldSnapshot;
  private saved: WorldSnapshot | undefined;
  private contacts: ContactCounter | undefined;
  private detector: EquilibriumDetector | undefined;
  private readonly equilibriumOptions: EquilibriumOptions | undefined;
  private cachedStability: { frame: number; report: StabilityReport } | undefined;
  private readonly resetListeners = new Set<(target: ResetTarget) => void>();
  private readonly saveListeners = new Set<() => void>();
  private readonly poses: PoseChangeTracker;
  /** The frame the pose tracker last looked at (NaN: look again), and whether it bumped there. */
  private posesFrame = Number.NaN;
  private posesBumped = false;
  private disposed = false;

  constructor(
    readonly world: PhysicsWorld,
    options: SimControllerOptions = {},
  ) {
    const { timeScale = MAX_TIME_SCALE, ...loopOptions } = options.loop ?? {};
    this.loop = new FixedStepLoop({
      ...loopOptions,
      timeScale: clampTimeScale(timeScale),
      step: () => this.stepWorld(),
      frameDt: world.frameDt,
    });
    this.running = !options.paused;
    this.elasticEnergySource = options.elasticEnergySource;
    if (options.countContacts !== false) this.contacts = new ContactCounter(world);
    this.equilibriumOptions = options.equilibrium;
    if (options.trackStability) this.trackStability = true;
    this.initial = world.saveState();
    this.poses = new PoseChangeTracker(world);
  }

  get playing(): boolean {
    return this.running;
  }

  /** Whether stepping is frozen (#131): see {@link freeze}. */
  get frozen(): boolean {
    return this.isFrozen;
  }

  /**
   * Stops stepping until {@link thaw}: {@link advance} runs no frame while frozen (playing or
   * not), so the world stays bit-identical. Play and pause still change {@link playing}, which
   * applies again once thawed. Call it on a scene at rest (#131).
   */
  freeze(): void {
    this.assertAlive();
    this.isFrozen = true;
    this.loop.reset();
  }

  /** Lets {@link advance} step again; time accumulates afresh. No-op unless frozen. */
  thaw(): void {
    this.assertAlive();
    if (!this.isFrozen) return;
    this.isFrozen = false;
    this.loop.reset();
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

  /** Whether {@link stability} is tracked. Turn off while nobody looks: it slows stepping. */
  get trackStability(): boolean {
    return this.detector !== undefined;
  }

  set trackStability(on: boolean) {
    if (on === this.trackStability) return;
    this.cachedStability = undefined;
    this.detector = on
      ? new EquilibriumDetector(() => this.world.allBodies(), this.equilibriumOptions)
      : undefined;
  }

  /**
   * The stability readout (#13), or undefined while tracking is off. Settling is judged on every
   * frame since tracking started (or the last reset); the friction readout is read now, from the
   * solver's last step (one Jolt state save), and cached until the next step. Call it a few times
   * a second (the overlay does), not every frame; {@link isUnstable} is the cheap per-frame check.
   */
  stability(): StabilityReport | undefined {
    this.assertAlive();
    const detector = this.detector;
    if (!detector) return undefined;
    const frame = this.world.frameCount;
    if (this.cachedStability?.frame === frame) return this.cachedStability.report;
    const state = detector.state;
    const report: StabilityReport = {
      settled: state.settled,
      restingFor: state.restingFor,
      maxSpeed: state.maxSpeed,
      restSpeed: detector.restSpeed,
      friction: summarizeFriction(readContacts(this.world)),
    };
    this.cachedStability = { frame, report };
    return report;
  }

  /**
   * Whether `body` was moving faster than the rest speed in the last tracked frame while the
   * structure had not settled: slipping or otherwise unstable (#13). Cheap (no contact read), for
   * highlighting every frame. False while tracking is off.
   */
  isUnstable(body: SimBody): boolean {
    const detector = this.detector;
    return detector !== undefined && !detector.settled && detector.isMoving(body);
  }

  /** Measured simulated s per wall s; 0 while paused. */
  get simSpeed(): number {
    return this.running && !this.isFrozen ? this.loop.simSpeed : 0;
  }

  /**
   * How far into the next fixed frame the loop is, in [0, 1), for drawing between frames (#30);
   * `undefined` while paused, when nothing should interpolate (a Step shows exactly its frame).
   */
  get interpolationAlpha(): number | undefined {
    return this.running && !this.isFrozen ? this.loop.alpha : undefined;
  }

  /**
   * Bumps only when some body moved visibly (more than `DEFAULT_POSE_TOLERANCE`) since the last
   * bump, so a scene at rest keeps the same version while it plays (#58): the renderer's "did
   * anything drawn move" key. Checked lazily, at most once per simulated frame (and again after a
   * {@link reset}), when read.
   */
  get poseVersion(): number {
    this.refreshPoses();
    return this.poses.version;
  }

  /**
   * Whether the latest simulated frame bumped {@link poseVersion}: something is moving visibly,
   * so drawing between frames (#30) is worth it. False once the scene is at rest.
   */
  get posesMoving(): boolean {
    this.refreshPoses();
    return this.posesBumped && !this.isFrozen; // frozen: nothing will move (#131)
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
   * paused or frozen (that time is not owed later).
   */
  advance(realDtSeconds: number): void {
    this.assertAlive();
    if (this.running && !this.isFrozen) this.loop.advance(realDtSeconds);
  }

  /** Advances exactly one fixed frame. Only while paused; returns whether it stepped. Thaws. */
  stepOnce(): boolean {
    this.assertAlive();
    if (this.running) return false;
    this.thaw();
    this.stepWorld();
    return true;
  }

  /**
   * Steps whole frames, playing or paused, until `done()` is true or `budgetSeconds` of wall
   * time (by `now`, s) has gone, at least one frame unless already done: the hidden Settle
   * (#131), which runs as fast as the machine allows rather than at the time scale. Thaws.
   * Returns the frames stepped. Time the loop had accumulated is dropped, not owed.
   */
  fastForward(done: () => boolean, budgetSeconds: number, now: () => number): number {
    this.assertAlive();
    this.thaw();
    const start = now();
    let frames = 0;
    while (!done()) {
      this.stepWorld();
      frames++;
      if (now() - start >= budgetSeconds) break;
    }
    this.loop.reset();
    return frames;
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
   * Keeps the play/pause state and time scale; thaws (#131: the reset listeners may freeze it again). Returns what was restored.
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
    this.isFrozen = false;
    this.markRestored();
    for (const listener of this.resetListeners) listener(target);
    return target;
  }

  /**
   * Forgets what it read from the world before a restore made outside the controller (e.g. a
   * cached settled state, #136): the loop's pending time, contact count, stability and pose
   * tracking. Neither thaws nor calls the reset listeners.
   */
  markRestored(): void {
    this.assertAlive();
    this.loop.reset();
    this.contacts?.markStale();
    this.detector?.reset();
    this.cachedStability = undefined;
    // A restore can return to the frame number the tracker last looked at, with other poses.
    this.posesFrame = Number.NaN;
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
      isBehind: this.running && !this.isFrozen && this.loop.isBehind,
      bodyCount: world.bodyCount,
      contactCount: this.contacts?.count,
      kineticEnergy: totalKineticEnergy(world.allBodies().filter(isInWorld)),
      elasticEnergy: this.elasticEnergySource?.(),
      stability: this.stability(),
    };
  }

  private refreshPoses(): void {
    this.assertAlive();
    const frame = this.world.frameCount;
    if (frame === this.posesFrame) return;
    this.posesFrame = frame;
    this.posesBumped = this.poses.update();
  }

  private stepWorld(): void {
    this.world.step();
    this.detector?.update(this.world.time);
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
