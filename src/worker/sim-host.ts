/**
 * The simulation's host in the physics worker (ADR 006, #106): owns the scene, its
 * `SimController`, the replay recording and session (#29), the builder's Settle (#12), the woven
 * bomb's loader events (#15) and the user's friction settings, applies the main thread's command
 * batches, advances by wall-clock time, and produces the state messages the main thread mirrors.
 *
 * **Freeze and hidden Settle (#131, ADR 007).** A scene that ends Settle at rest (the woven bomb
 * armed, the builder settled) is frozen (`SimController.freeze`): nothing steps until a command
 * changes the scene (poke, friction, surface, gravity, a press point, Step), and a Reset to the
 * settled state freezes it again. A scene thawed that way freezes again once it is back at rest.
 * Outside debug mode (the overlay hidden) Settle runs hidden, as fast as the machine allows: the
 * snapshot keeps the poses from before it, nothing is recorded, and `preparing` says so. The
 * woven bomb starts from a settled state when one is known for its options (shipped, or armed
 * earlier this session). So does the builder's Settle (#136) when the same description was
 * settled earlier this session under the same stick, surface, gravity and friction, and the
 * build has not moved since it was built (a poked or fallen free stick settles afresh).
 *
 * Headless: no DOM and no worker globals. `physics.worker.ts` wires it to `postMessage` and a
 * timer; Vitest drives it in-process. Jolt must be loaded before a scene is built.
 */
import { ReplaySession, type ReplayStickSource } from '../app/replay';
import { readContacts, summarizeFriction } from '../sim/contact-forces';
import { DemoScene } from '../sim/demo-scene';
import { EquilibriumDetector } from '../sim/equilibrium';
import { ExplosionDetector } from '../sim/explosion';
import { totalKineticEnergy } from '../sim/energy';
import { isInWorld } from '../sim/ground';
import { normalizeVec3, scaleVec3 } from '../sim/math';
import { pokeStick } from '../sim/poke';
import { SEGMENT_POSE_STRIDE } from '../sim/pose-buffer';
import { PoseRecorder, type RecordedPressPointState } from '../sim/pose-recorder';
import {
  PRESS_POINT_HALF_LENGTH,
  PRESS_POINT_RADIUS,
  type PressPointState,
} from '../sim/press-points';
import { SceneSettler } from '../sim/scene-settler';
import { EMPTY_SCENE, type SceneDescription } from '../sim/scene-description';
import {
  SettledStateCache,
  builderSettledStateKey,
  decodeSettledState,
  encodeSettledState,
  settledStateKey,
} from '../sim/settled-states';
import { BAKED_SETTLED_STATES } from '../sim/settled-states.data';
import { SimController } from '../sim/sim-controller';
import { mapStickToSim } from '../sim/stick-mapping';
import type { SegmentedStick } from '../sim/stick-body';
import { impulseToSim } from '../sim/units';
import {
  EXPLOSION_TIME_SCALE,
  PACE_WINDOW_SECONDS,
  STICK_ELASTIC_ENERGY,
  STICK_HELD,
  STICK_MAX_STRESS_RATIO,
  STICK_REMOVED,
  STICK_UNSTABLE,
  STICK_VALUE_STRIDE,
  VELOCITY_STRIDE,
  type Command,
  type CommandBatch,
  type HostEvent,
  type SceneEvent,
  type QueryReply,
  type SceneInfo,
  type Snapshot,
  type SnapshotStats,
  type StateMessage,
} from './protocol';

/**
 * Wall-clock time one tick may spend stepping, s (as on the main thread before #106). With the
 * loop's 24-frame cap, a scene too heavy for real time runs slower than real time instead of
 * stalling the worker's message handling for long.
 */
export const STEP_BUDGET_SECONDS = 0.025;
/** How often the stability readout's contact friction is re-read while tracked, s (#13). */
export const STABILITY_REFRESH_SECONDS = 0.25;
/**
 * Wall-clock time one tick may spend on a hidden Settle, s (#131): long enough that the per-tick
 * work (a state message) is noise, short enough that a command waits at most this long.
 */
export const HIDDEN_SETTLE_BUDGET_SECONDS = 0.05;
/** Commands that change no energy or contact: the stats read can stay throttled. */
const SETTINGS_ONLY: ReadonlySet<Command['type']> = new Set([
  'timeScale',
  'friction',
  'recording',
  'query',
  'play',
  'pause',
  'replay',
  'seek',
]);
/** Commands after which the pace (`Snapshot.keepingUp`) is judged afresh. */
const PACE_RESETS: ReadonlySet<Command['type']> = new Set(['load', 'reset', 'play', 'timeScale']);

/** Settings the host keeps for every scene. */
interface HostSettings {
  readonly friction: {
    readonly global: number | undefined;
    readonly overrides: readonly (readonly [string, number])[];
  };
}

/** No friction settings: each stick's own μ, as a woven bomb loads (and settles) at. */
const LOADING_FRICTION: HostSettings['friction'] = { global: undefined, overrides: [] };

export interface SimHostOptions {
  /** Monotonic wall clock, s. */
  readonly now: () => number;
  /** Step budget per tick, s. Default {@link STEP_BUDGET_SECONDS}. */
  readonly budgetSeconds?: number;
}

/** Everything built for one scene. */
interface HostedScene {
  readonly id: number;
  readonly demo: DemoScene;
  readonly controller: SimController;
  readonly recorder: PoseRecorder;
  readonly session: ReplaySession;
  readonly sources: readonly ReplayStickSource<SegmentedStick>[];
  readonly pressState: readonly (() => RecordedPressPointState)[];
  readonly settler: SceneSettler | undefined;
  readonly unbindSettler: (() => void) | undefined;
  /** The builder scene's description (#136); undefined in every other scene. */
  readonly description: SceneDescription | undefined;
  /**
   * The builder world's body state as built (`bodyStateBytes`, #136): a Settle started from the same bytes
   * settles the description itself, so its result may be cached. Undefined in other scenes.
   */
  readonly builtBytes: Uint8Array | undefined;
  /**
   * The cache key of the builder Settle under way (#136), or undefined if its result is not to
   * be cached (it started from a moved build, or was poked or reset since).
   */
  settleKey: string | undefined;
  /**
   * While Settle runs hidden (#131): the poses shown instead of the moving ones, and the pose
   * version they had. Undefined otherwise.
   */
  hidden: { readonly poses: Float64Array; readonly poseVersion: number } | undefined;
  /** Whether the scene has been frozen since it was built: a thawed one may freeze again at rest. */
  freezable: boolean;
  /**
   * The settings (`settingsKey`) under which the saved state Reset returns to was at rest, or
   * undefined if it was not taken at rest. Reset freezes it again only under the same settings.
   */
  savedAtRest: string | undefined;
  /** Stops the watch that freezes a thawed scene once it is back at rest. */
  stopRestWatch: (() => void) | undefined;
  /** Floats of each stick's poses start here in `poses`. */
  readonly offsets: readonly number[];
  readonly floats: number;
  readonly segments: number;
}

export class SimHost {
  private hosted: HostedScene | undefined;
  private ack = 0;
  private dirty = false;
  private failed = false;
  /** Test only (`testFail`): the next tick throws; the next load fails. */
  private failNextTick = false;
  private failLoads = 0;
  private pendingInfo: SceneInfo | undefined;
  private events: SceneEvent[] = [];
  private replies: QueryReply[] = [];
  private overlay = false;
  private recording = true;
  /** "Slow motion on explosion" (#15), its detector (one for every scene: its count adds up), and
   * the frame it last sampled (NaN: sample the next one). */
  private autoSlowMotion = false;
  /** Settled woven bomb states: the shipped ones and every bomb armed this session (#131). */
  private readonly settledStates = new SettledStateCache(BAKED_SETTLED_STATES);
  /** Builder scenes settled this session (#136); apart, so edits never evict the woven bombs'. */
  private readonly builderSettledStates = new SettledStateCache();
  private readonly detector = new ExplosionDetector();
  private explosionFrame = Number.NaN;
  private friction: HostSettings['friction'] = LOADING_FRICTION;
  /** The last full stats (contact count and stability), and when they were read. */
  private fullStats: { at: number; frame: number; stats: SnapshotStats } | undefined;
  private sentFrame = Number.NaN;
  private sentReplayKey = '';
  private sentBuild = '';
  private sentAlpha: number | undefined;
  private readonly budgetSeconds: number;
  /** Wall and sim time of the pace window so far, and its last verdict (`Snapshot.keepingUp`). */
  private pace = { wall: 0, sim: 0, keepingUp: true };

  constructor(private readonly options: SimHostOptions) {
    this.budgetSeconds = options.budgetSeconds ?? STEP_BUDGET_SECONDS;
  }

  /** The scene it runs now (for tests: the main thread sees only messages). */
  get scene(): DemoScene | undefined {
    return this.hosted?.demo;
  }

  /** Whether the simulation stopped after an error (it no longer steps or answers). */
  get hasFailed(): boolean {
    return this.failed;
  }

  /** Applies a batch of commands, in order. A failing command stops the simulation. */
  apply(batch: CommandBatch): void {
    for (const command of batch.commands) {
      if (this.failed) break;
      try {
        this.run(command);
      } catch (error) {
        this.fail(error);
      }
    }
    this.ack = Math.max(this.ack, batch.seq);
    this.dirty = true;
    // A load, reset, play or new time scale is judged afresh.
    if (batch.commands.some((c) => PACE_RESETS.has(c.type))) this.resetPace();
    // A command can change energies without a step (a poke while paused): read them afresh. Not
    // for settings alone (a dragged slider), which would bypass the stability read's throttle.
    if (batch.commands.some((c) => !SETTINGS_ONLY.has(c.type))) this.fullStats = undefined;
  }

  /** Accounts for `realDtSeconds` of wall time: steps while playing, advances replay and Settle. */
  tick(realDtSeconds: number): void {
    const h = this.hosted;
    if (!h || this.failed) return;
    try {
      if (this.failNextTick) {
        this.failNextTick = false;
        throw new Error('StickPhysics test failure: a step failed (forced by the test hook)');
      }
      if (this.preparing(h)) {
        this.settleHidden(h);
        this.resetPace();
      } else {
        this.endHidden(h);
        const before = h.demo.world.time;
        const playing = h.controller.playing && !h.controller.frozen;
        h.controller.advance(realDtSeconds);
        if (playing && h.controller.playing) this.measurePace(h, realDtSeconds, before);
        else this.resetPace();
      }
      this.sampleExplosion(h);
      h.session.update(realDtSeconds);
      const outcome = h.settler?.update();
      if (outcome) {
        // Only a structure at rest is worth returning to; an unsettled one keeps running.
        if (outcome.settled) {
          h.controller.saveState();
          h.savedAtRest = this.settingsKey(h);
        }
        this.emit(h.id, {
          type: 'settled',
          outcome,
          weaveElasticEnergy: h.demo.builderWeave?.elasticEnergy(),
        });
      }
    } catch (error) {
      this.fail(error);
    }
  }

  /**
   * The state message owed to the main thread, or undefined if nothing changed since the last
   * one (a paused, idle scene sends nothing).
   */
  takeMessage(): StateMessage | undefined {
    const h = this.hosted;
    let snapshot: Snapshot | undefined;
    if (h && !this.failed) {
      const replayKey = h.session.renderKey;
      const build = `${h.settler?.phase ?? ''}:${h.controller.frozen}:${h.hidden !== undefined}`;
      // While something moves, α moves on every tick even without a new frame (slow motion):
      // the views draw between frames by it (#30), so it is worth a message.
      const alpha =
        !h.hidden && h.controller.posesMoving ? h.controller.interpolationAlpha : undefined;
      const changed =
        this.dirty ||
        h.demo.world.frameCount !== this.sentFrame ||
        replayKey !== this.sentReplayKey ||
        build !== this.sentBuild ||
        alpha !== this.sentAlpha;
      if (!changed && this.events.length === 0 && this.replies.length === 0) return undefined;
      try {
        snapshot = this.snapshot(h);
      } catch (error) {
        this.fail(error);
      }
      this.sentFrame = h.demo.world.frameCount;
      this.sentReplayKey = replayKey;
      this.sentBuild = build;
      this.sentAlpha = alpha;
    } else if (!this.dirty && this.events.length === 0 && this.replies.length === 0) {
      return undefined;
    }
    const message: StateMessage = {
      kind: 'state',
      ack: this.ack,
      scene: this.pendingInfo,
      snapshot,
      events: this.events,
      replies: this.replies,
    };
    this.pendingInfo = undefined;
    this.events = [];
    this.replies = [];
    this.dirty = false;
    return message;
  }

  /** Frees the scene. */
  dispose(): void {
    if (this.hosted) disposeScene(this.hosted);
    this.hosted = undefined;
  }

  private run(command: Command): void {
    if (command.type === 'load') {
      this.load(command.id, command);
      return;
    }
    if (command.type === 'overlay') {
      // Debug mode (#131): Settle shows while the overlay does. A hidden Settle under way turns
      // visible on the next tick (and the other way round).
      this.overlay = command.on;
      if (this.hosted) {
        this.hosted.controller.countContacts = command.on;
        this.hosted.controller.trackStability = command.on;
      }
      this.fullStats = undefined;
      return;
    }
    if (command.type === 'autoSlowMotion') {
      this.autoSlowMotion = command.on;
      // Sample the current frame again: while off, nothing armed the detector.
      this.forgetExplosion();
      if (this.hosted) this.sampleExplosion(this.hosted);
      return;
    }
    if (command.type === 'recording') {
      this.recording = command.on;
      // Not during a hidden Settle (#131): it turns back on when that ends.
      if (this.hosted && !this.hosted.hidden) this.hosted.recorder.enabled = command.on;
      return;
    }
    if (command.type === 'testFail') {
      // `worker` is thrown by the worker entry, outside the host (see `physics.worker.ts`).
      if (command.mode === 'step') this.failNextTick = true;
      if (command.mode === 'load') this.failLoads++;
      return;
    }
    if (command.type === 'friction') {
      const before = this.effectiveFriction();
      this.friction = { global: command.global, overrides: command.overrides };
      if (this.hosted) {
        // Lowering (or raising) friction changes the scene; the same settings again do not.
        if (this.effectiveFriction() !== before) {
          this.thaw(this.hosted);
          // A builder Settle that ran partly under other friction is not the key's (#136).
          this.hosted.settleKey = undefined;
        }
        this.applyFriction(this.hosted);
      }
      return;
    }
    const h = this.hosted;
    if (command.type === 'query') {
      this.replies.push({ id: command.id, value: h ? this.holdingFriction(h) : undefined });
      return;
    }
    if (!h) return;
    // Aimed at a scene that has since been replaced: drop it (see `Command`).
    if ('sceneId' in command && command.sceneId !== h.id) return;
    const { controller, demo, session } = h;
    switch (command.type) {
      case 'play':
        controller.play();
        break;
      case 'pause':
        controller.pause();
        break;
      case 'step':
        if (!controller.playing) this.thaw(h);
        controller.stepOnce();
        this.sampleExplosion(h);
        break;
      case 'save':
        controller.saveState();
        h.savedAtRest = controller.frozen ? this.settingsKey(h) : undefined;
        break;
      case 'reset':
        controller.reset();
        break;
      case 'clearSaved':
        h.savedAtRest = undefined;
        controller.clearSavedState();
        break;
      case 'timeScale':
        controller.timeScale = command.value;
        break;
      case 'surface':
        if (command.surface !== demo.surface) {
          this.thaw(h);
          h.settleKey = undefined;
        }
        demo.setSurface(command.surface);
        break;
      case 'gravity':
        if (command.gravitySI !== demo.gravitySI) {
          this.thaw(h);
          h.settleKey = undefined;
        }
        demo.setGravitySI(command.gravitySI);
        break;
      case 'poke':
        this.poke(h, command);
        break;
      case 'removePressPoint':
        this.thaw(h);
        demo.pressPoints?.removeIndex(command.index);
        break;
      case 'settle':
        this.settle(h);
        break;
      case 'replay':
        if (command.action === 'enter') session.enter();
        else if (command.action === 'exit') session.exit();
        else if ((command.action === 'play') !== session.state.playing) session.togglePlaying();
        break;
      case 'seek':
        session.seek(command.time);
        break;
    }
  }

  /**
   * Builds the scene and everything that runs on it, then swaps it in; the old scene keeps
   * running if anything throws (as `main.ts` did before #106).
   */
  private load(id: number, { options }: Extract<Command, { type: 'load' }>): void {
    let demo: DemoScene | undefined;
    let controller: SimController | undefined;
    let recorder: PoseRecorder | undefined;
    let session: ReplaySession | undefined;
    let settler: SceneSettler | undefined;
    let unbindSettler: (() => void) | undefined;
    const old = this.hosted;
    let next: HostedScene;
    try {
      if (this.failLoads > 0) {
        this.failLoads--;
        throw new Error('StickPhysics test failure: the scene could not be built (forced)');
      }
      demo = new DemoScene(options);
      const d = demo;
      controller = new SimController(d.world, {
        // A new scene keeps the user's playback choices (paused, slow motion).
        paused: old ? !old.controller.playing : false,
        loop: {
          budgetSeconds: this.budgetSeconds,
          now: this.options.now,
          ...(old && { timeScale: old.controller.timeScale }),
        },
        countContacts: this.overlay,
        trackStability: this.overlay,
        elasticEnergySource: () => d.sticks.reduce((sum, s) => sum + s.stick.elasticEnergy(), 0),
      });
      const c = controller;
      // A restored snapshot says where the press points are; their JS-side state follows it.
      const press = d.pressPoints;
      if (press) c.onReset(() => press.syncFromWorld());
      // The woven bomb (#15) saves itself once armed, so Reset returns to the armed bomb.
      d.weave?.bind(c);
      // A builder scene's Settle (#12); a woven one (#14) is loaded by Settle.
      if (d.preset === 'builder') {
        const s = new SceneSettler(
          d.world,
          d.sticks.map((x) => x.stick),
          { weave: d.builderWeave },
        );
        settler = s;
        unbindSettler = s.bind(c);
      }
      const rec = (recorder = new PoseRecorder(d.world, {
        sticks: d.sticks.map((s) => s.stick),
        pressPoints: d.pressPoints,
        enabled: this.recording,
      }));
      // A reset starts the recording over (it no longer leads to the live state).
      c.onReset(() => rec.clear());
      const sess = (session = new ReplaySession({
        recorder: rec,
        playback: c,
        liveKey: () => `${d.world.frameCount}:${d.pressPoints?.version ?? 0}`,
      }));
      const sources = d.sticks.map((s, i) => sess.stickSource(s.stick, i));
      const pressState = (press?.list() ?? []).map((_, i) =>
        sess.pressPointState(() => press!.list()[i]!, i),
      );
      let floats = 0;
      const offsets = d.sticks.map((s) => {
        const o = floats;
        floats += s.stick.segmentCount * SEGMENT_POSE_STRIDE;
        return o;
      });
      next = {
        id,
        demo: d,
        controller: c,
        recorder: rec,
        session: sess,
        sources,
        pressState,
        settler,
        unbindSettler,
        description: d.preset === 'builder' ? (options.description ?? EMPTY_SCENE) : undefined,
        builtBytes: d.preset === 'builder' ? d.world.bodyStateBytes() : undefined,
        settleKey: undefined,
        offsets,
        floats,
        segments: floats / SEGMENT_POSE_STRIDE,
        hidden: undefined,
        freezable: false,
        savedAtRest: undefined,
        stopRestWatch: undefined,
      };
      this.applyFriction(next);
    } catch (error) {
      session?.dispose();
      unbindSettler?.();
      recorder?.dispose();
      controller?.dispose();
      demo?.dispose();
      this.emit(undefined, {
        type: 'loadFailed',
        id,
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    if (old) disposeScene(old);
    this.hosted = next;
    this.fullStats = undefined;
    this.bindEvents(next);
    this.startSettled(next);
    // The block tower (#176) is built at rest and stays so until poked: freeze it once it has
    // come to rest (#131), so a standing tower does not step forever.
    if (next.demo.preset === 'block-tower') {
      next.freezable = true;
      this.watchRest(next);
    }
    this.forgetExplosion();
    this.sampleExplosion(next);
    this.pendingInfo = sceneInfo(next);
  }

  /** Forwards what the main thread reacts to, after the scene's own listeners. */
  private bindEvents(h: HostedScene): void {
    const { controller, demo, session } = h;
    controller.onReset((target) => {
      // Whatever Settle runs after a reset is not the one that started from the build.
      h.settleKey = undefined;
      // The weave loader (bound before this) has re-applied its phase: loading means own μ.
      this.applyFriction(h);
      // Back to the settled state: frozen again (the reset thawed it), if the settings are those
      // it rested under; otherwise it runs until it is at rest again. Anything else runs.
      h.stopRestWatch?.();
      h.stopRestWatch = undefined;
      if (target === 'saved' && h.savedAtRest !== undefined && this.atRestPhase(h)) {
        this.settleAt(h, h.savedAtRest);
      }
      this.fullStats = undefined;
      // The restored state is quiet again: sample it now, so a poke right after the reset (in the
      // same batch, before any tick) finds the detector armed (#108).
      this.forgetExplosion();
      this.sampleExplosion(h);
      this.emit(h.id, { type: 'reset', target });
    });
    demo.weave?.onFinish((outcome) => {
      this.applyFriction(h);
      if (outcome.settled) {
        // On the frame it armed (the loader has saved it): remember the state for the next load
        // of this bomb, and freeze it if the user's friction is the μ it loaded at.
        const key = settledStateKey(demo);
        if (key) {
          this.settledStates.set(
            encodeSettledState(key, demo.world.serializeState(), demo.weave!.capture()),
          );
        }
        h.savedAtRest = this.settingsKey(h, LOADING_FRICTION);
        this.settleAt(h, h.savedAtRest);
      }
      this.emit(h.id, { type: 'weaveFinished', outcome });
    });
    // The builder's Settle freezes on the frame it ends at rest; `tick` saves that state. One
    // that started from the build and still has the settings it started under is remembered.
    h.settler?.onFinish((outcome) => {
      const key = h.settleKey;
      h.settleKey = undefined;
      if (!outcome.settled) return;
      if (key !== undefined && key === this.builderKey(h)) {
        this.builderSettledStates.set(
          encodeSettledState(key, demo.world.serializeState(), h.settler!.capture()),
        );
      }
      this.freeze(h);
    });
    session.onChange((state, reason) => {
      this.emit(
        h.id,
        reason === undefined ? { type: 'replay', state } : { type: 'replay', state, reason },
      );
    });
  }

  /**
   * A woven bomb whose options have a settled state (shipped, or armed earlier this session)
   * starts from it, armed, saved and frozen, as if it had just armed (#131). A state Jolt refuses
   * (another build) is dropped, and the bomb loads by settling. In debug mode (the overlay shown)
   * it always loads by settling, so Settle can be watched.
   */
  private startSettled(h: HostedScene): void {
    const { demo, controller } = h;
    const loader = demo.weave;
    if (this.overlay) return;
    const key = settledStateKey(demo);
    const stored = key === undefined ? undefined : this.settledStates.get(key);
    if (!loader || !stored || loader.phase !== 'loading') return;
    const { world, settler } = decodeSettledState(stored);
    if (!demo.world.restoreSerializedState(world)) {
      this.settledStates.delete(stored.key);
      return;
    }
    loader.restore(settler);
    // As arming does (`WeaveLoader.bind`): Reset returns here.
    controller.saveState();
    this.applyFriction(h);
    h.savedAtRest = this.settingsKey(h, LOADING_FRICTION);
    this.settleAt(h, h.savedAtRest);
    this.forgetExplosion();
    this.sampleExplosion(h);
    if (loader.outcome) this.emit(h.id, { type: 'weaveFinished', outcome: loader.outcome });
  }

  /**
   * The builder's Settle command (#12): starts it and plays. When the same build settled earlier
   * this session (#136), outside debug mode, it starts from that settled state instead, as if it
   * had just settled: saved, frozen, and the `settled` event sent. Otherwise, if it starts from
   * the build, its result is remembered once it settles (`bindEvents`).
   */
  private settle(h: HostedScene): void {
    const { settler, controller, demo } = h;
    if (!settler || settler.phase !== 'building') return;
    const key = this.untouched(h) ? this.builderKey(h) : undefined;
    const stored =
      key === undefined || this.overlay ? undefined : this.builderSettledStates.get(key);
    if (stored) {
      const { world, settler: state } = decodeSettledState(stored);
      if (state.outcome && demo.world.restoreSerializedState(world)) {
        settler.restore(state);
        controller.markRestored();
        // The recording led to the build, not to this state.
        h.recorder.clear();
        if (!controller.playing) controller.play();
        controller.saveState();
        h.savedAtRest = this.settingsKey(h);
        this.freeze(h);
        this.forgetExplosion();
        this.sampleExplosion(h);
        this.emit(h.id, {
          type: 'settled',
          outcome: state.outcome,
          weaveElasticEnergy: demo.builderWeave?.elasticEnergy(),
        });
        return;
      }
      this.builderSettledStates.delete(stored.key);
    }
    if (!settler.startSettle()) return;
    h.settleKey = key;
    if (!controller.playing) controller.play();
  }

  /** The cache key of `h`'s builder Settle under the current settings (#136). */
  private builderKey(h: HostedScene): string | undefined {
    if (!h.description) return undefined;
    return builderSettledStateKey({
      description: h.description,
      stickDefinition: h.demo.stickDefinition,
      surface: h.demo.surface,
      gravitySI: h.demo.gravitySI,
      friction: this.friction,
    });
  }

  /** Whether `h`'s builder world is still as built (sim time aside): nothing has moved it. */
  private untouched(h: HostedScene): boolean {
    const built = h.builtBytes;
    if (!built) return false;
    const now = h.demo.world.bodyStateBytes();
    return now.length === built.length && now.every((b, i) => b === built[i]);
  }

  /** Whether `h` is in a settled state: the woven bomb armed, or the builder settled. */
  private atRestPhase(h: HostedScene): boolean {
    return h.demo.weave?.phase === 'armed' || h.settler?.phase === 'settled';
  }

  /** Whether `h` is settling: the woven bomb loading, or the builder's Settle running. */
  private settling(h: HostedScene): boolean {
    return h.demo.weave?.phase === 'loading' || h.settler?.phase === 'settling';
  }

  /** Whether Settle runs hidden now (#131): settling outside debug mode. */
  private preparing(h: HostedScene): boolean {
    return !this.overlay && this.settling(h);
  }

  /**
   * Runs a hidden Settle for up to {@link HIDDEN_SETTLE_BUDGET_SECONDS}, playing or paused, at
   * whatever speed the machine allows; the snapshot shows the poses from before it.
   */
  private settleHidden(h: HostedScene): void {
    if (!h.hidden) {
      const poses = new Float64Array(h.floats);
      h.demo.sticks.forEach((s, i) => {
        const o = h.offsets[i]!;
        s.stick.readSegmentPoses(poses.subarray(o, o + s.stick.segmentCount * SEGMENT_POSE_STRIDE));
      });
      h.hidden = { poses, poseVersion: h.controller.poseVersion };
      // Nothing to replay: a disabled recorder clears itself on the next step.
      h.recorder.enabled = false;
    }
    h.controller.fastForward(
      () => !this.preparing(h) || h.controller.frozen,
      HIDDEN_SETTLE_BUDGET_SECONDS,
      this.options.now,
    );
    if (!this.preparing(h)) this.endHidden(h);
  }

  /** Shows the live poses again after a hidden Settle, and records again if the user asked. */
  private endHidden(h: HostedScene): void {
    if (!h.hidden) return;
    h.hidden = undefined;
    h.recorder.enabled = this.recording;
    this.dirty = true;
  }

  /** Freezes `h` (#131): no step until a change thaws it. */
  private freeze(h: HostedScene): void {
    h.stopRestWatch?.();
    h.stopRestWatch = undefined;
    h.freezable = true;
    h.controller.freeze();
    this.dirty = true;
  }

  /**
   * `h` is in a state known to be at rest under the settings `restingUnder` (`settingsKey`): it
   * freezes if those are the settings now. Otherwise (the user's friction is lower than the μ a
   * woven bomb loaded at, say) it runs, and freezes once it is at rest, if it ever is.
   */
  private settleAt(h: HostedScene, restingUnder: string): void {
    if (restingUnder === this.settingsKey(h)) {
      this.freeze(h);
      return;
    }
    h.freezable = true;
    h.controller.thaw();
    this.watchRest(h);
  }

  /**
   * Thaws a frozen `h` before a change (#131), and watches it: once every body is back at rest
   * (the equilibrium detector's rest speed, held for its settle time) it freezes again, so a
   * change that leaves the scene standing, or an explosion that has run its course, does not
   * keep it stepping. A scene still settling is left to Settle.
   */
  private thaw(h: HostedScene): void {
    if (!h.controller.frozen) return;
    h.controller.thaw();
    this.dirty = true;
    if (h.freezable) this.watchRest(h);
  }

  /** Freezes `h` once every body has been at rest for the detector's settle time. */
  private watchRest(h: HostedScene): void {
    if (h.stopRestWatch) return;
    const world = h.demo.world;
    const detector = new EquilibriumDetector(() => world.allBodies());
    const stop = world.onAfterStep(() => {
      if (this.settling(h)) {
        detector.reset();
        return;
      }
      detector.update(world.time);
      if (detector.settled) this.freeze(h);
    });
    h.stopRestWatch = () => stop();
  }

  /** The friction the user's settings give, as a comparable string. */
  private effectiveFriction(): string {
    return JSON.stringify(this.friction);
  }

  /**
   * The settings that decide whether a state stays at rest, as a comparable string: friction
   * (the user's, or `friction`), gravity and surface.
   */
  private settingsKey(h: HostedScene, friction: HostSettings['friction'] = this.friction): string {
    return JSON.stringify({ friction, gravity: h.demo.gravitySI, surface: h.demo.surface });
  }

  /**
   * The user's friction settings on `h`'s sticks: a woven bomb still loading tensions at its own
   * μ; the settings apply once loading has ended (armed, given up as unsettled, #84, or relaxed, #143).
   */
  private applyFriction(h: HostedScene): void {
    const hold = h.demo.weave?.phase === 'loading';
    const { global, overrides } = this.friction;
    h.demo.friction.copyFrom({
      global: hold ? undefined : global,
      overrideEntries: () => (hold ? [] : overrides.map(([n, v]) => [n, v] as [string, number])),
    });
  }

  private poke(h: HostedScene, c: Extract<Command, { type: 'poke' }>): void {
    const entry = h.demo.sticks[c.stick];
    if (!entry || entry.stick.isRemoved || entry.stick.held) return;
    // During a hidden Settle the page shows (and picks on) poses the sticks have left (#131).
    if (h.hidden) return;
    // A poked Settle is no longer the description's (#136).
    h.settleKey = undefined;
    const impulse = scaleVec3(
      normalizeVec3(c.direction, { x: 0, y: -1, z: 0 }),
      impulseToSim(c.milliNewtonSeconds / 1000),
    );
    // The state before the push, if no tick has sampled it yet (#108): otherwise a poke right
    // after a reset would leave the detector unarmed, and the bomb would go off unnoticed.
    this.sampleExplosion(h);
    this.thaw(h);
    const result = pokeStick(entry.stick, c.point, impulse);
    this.emit(h.id, { type: 'poked', stick: entry.name, segment: result.segmentIndex });
  }

  /** The predicted holding threshold (#15): read from the contact cache now. */
  private holdingFriction(h: HostedScene): number | undefined {
    if (h.demo.sticks.length === 0) return undefined;
    return summarizeFriction(readContacts(h.demo.world)).holdingFriction;
  }

  private stats(h: HostedScene): SnapshotStats {
    const { controller, demo } = h;
    const now = this.options.now();
    const frame = demo.world.frameCount;
    const cached = this.fullStats;
    // Contacts and stability: re-read on a new frame at most every STABILITY_REFRESH_SECONDS.
    // Without the overlay both are undefined and the whole read is cheap.
    const due = !this.overlay || now - (cached?.at ?? -Infinity) >= STABILITY_REFRESH_SECONDS;
    if (!cached || (cached.frame !== frame && due)) {
      const s = controller.stats();
      const stats: SnapshotStats = {
        bodyCount: s.bodyCount,
        contactCount: s.contactCount,
        kineticEnergy: s.kineticEnergy,
        elasticEnergy: s.elasticEnergy,
        stability: s.stability,
      };
      this.fullStats = { at: now, frame, stats };
      return stats;
    }
    if (cached.frame === frame) return cached.stats;
    // In between: everything but the contact count and stability is cheap; read it fresh.
    return {
      bodyCount: demo.world.bodyCount,
      contactCount: cached.stats.contactCount,
      kineticEnergy: totalKineticEnergy(demo.world.allBodies().filter(isInWorld)),
      elasticEnergy: controller.elasticEnergySource?.(),
      stability: cached.stats.stability,
    };
  }

  private snapshot(h: HostedScene): Snapshot {
    const { controller, demo, session } = h;
    const world = demo.world;
    const replaying = session.active;
    const hidden = h.hidden;
    const poses = hidden ? hidden.poses.slice() : new Float64Array(h.floats);
    if (!hidden) {
      h.sources.forEach((source, i) => {
        const o = h.offsets[i]!;
        source.readSegmentPoses(poses.subarray(o, o + source.segmentCount * SEGMENT_POSE_STRIDE));
      });
    }
    let livePoses: Float64Array | undefined;
    if (replaying) {
      livePoses = new Float64Array(h.floats);
      demo.sticks.forEach((s, i) => {
        const o = h.offsets[i]!;
        s.stick.readSegmentPoses(
          livePoses!.subarray(o, o + s.stick.segmentCount * SEGMENT_POSE_STRIDE),
        );
      });
    }
    const velocities = new Float64Array(h.segments * VELOCITY_STRIDE);
    demo.bodies.forEach((b, i) => {
      const v = b.body.linearVelocity();
      const w = b.body.angularVelocity();
      const o = i * VELOCITY_STRIDE;
      velocities[o] = v.x;
      velocities[o + 1] = v.y;
      velocities[o + 2] = v.z;
      velocities[o + 3] = w.x;
      velocities[o + 4] = w.y;
      velocities[o + 5] = w.z;
    });
    const stickValues = new Float64Array(demo.sticks.length * STICK_VALUE_STRIDE);
    demo.sticks.forEach(({ stick }, i) => {
      const o = i * STICK_VALUE_STRIDE;
      const removed = stick.isRemoved;
      stickValues[o + STICK_ELASTIC_ENERGY] = removed ? 0 : stick.elasticEnergy();
      stickValues[o + STICK_MAX_STRESS_RATIO] = removed
        ? 0
        : Math.max(0, ...stick.jointStressRatios());
      stickValues[o + STICK_UNSTABLE] =
        !removed && stick.segments.some((b) => controller.isUnstable(b)) ? 1 : 0;
      stickValues[o + STICK_HELD] = stick.held ? 1 : 0;
      stickValues[o + STICK_REMOVED] = removed ? 1 : 0;
    });
    const press = demo.pressPoints;
    const saved = controller.savedTime;
    const replayState = session.state;
    return {
      sceneId: h.id,
      frameCount: world.frameCount,
      time: world.time,
      playing: controller.playing,
      timeScale: controller.timeScale,
      simSpeed: controller.simSpeed,
      isBehind: controller.playing && controller.loop.isBehind,
      keepingUp: !controller.playing || this.pace.keepingUp,
      alpha: hidden ? undefined : controller.interpolationAlpha,
      poseVersion: hidden ? hidden.poseVersion : controller.poseVersion,
      posesMoving: hidden ? false : controller.posesMoving,
      frozen: controller.frozen,
      preparing: hidden !== undefined,
      savedTime: saved,
      savedFrame: saved === undefined ? undefined : Math.round(saved / world.frameDt),
      stats: this.stats(h),
      gravitySI: demo.gravitySI,
      surface: demo.surface,
      groundFriction: demo.ground.friction,
      poses,
      livePoses,
      velocities,
      stickValues,
      pressPoints: press && {
        list: press.list(),
        drawn: replaying
          ? h.pressState.map((read, i) => drawnPressPoint(read(), press.list()[i]!))
          : [],
        version: press.version,
        touchingMask: press.touchingMask,
        rampComplete: press.rampComplete,
      },
      weavePhase: demo.weave?.phase,
      explosions: this.detector.explosions,
      build: h.settler && { phase: h.settler.phase, elapsed: h.settler.elapsed },
      replay: {
        ...replayState,
        canReplay: session.canReplay,
        samples: h.recorder.sampleCount,
        bytes: h.recorder.byteLength,
        renderKey: session.renderKey,
      },
    };
  }

  private fail(error: unknown): void {
    if (this.failed) return;
    this.failed = true;
    this.emit(this.hosted?.id, {
      type: 'error',
      message: error instanceof Error ? (error.stack ?? error.message) : String(error),
    });
  }

  /**
   * Feeds the explosion detector the current frame once (#15): the kinetic energy of the bodies
   * still in the world (one that fell off, #83, keeps speeding up) and the sticks' stored energy.
   * On an explosion, switches to slow motion and says so.
   */
  private sampleExplosion(h: HostedScene): void {
    const { controller, demo } = h;
    const frame = demo.world.frameCount;
    if (!this.autoSlowMotion || frame === this.explosionFrame || demo.sticks.length === 0) return;
    this.explosionFrame = frame;
    const ke = totalKineticEnergy(demo.world.allBodies().filter(isInWorld));
    const elastic = controller.elasticEnergySource?.() ?? 0;
    if (this.detector.update(ke, elastic) && controller.timeScale > EXPLOSION_TIME_SCALE) {
      const scaleBefore = controller.timeScale;
      controller.timeScale = EXPLOSION_TIME_SCALE;
      this.emit(h.id, { type: 'explosion', scaleBefore });
    }
  }

  /** The detector waits for the next quiet sample to arm again. */
  private forgetExplosion(): void {
    this.detector.reset();
    this.explosionFrame = Number.NaN;
  }

  /** Adds a tick to the pace window, and judges it once it is long enough. */
  private measurePace(h: HostedScene, realDt: number, timeBefore: number): void {
    const p = this.pace;
    p.wall += realDt;
    p.sim += h.demo.world.time - timeBefore;
    if (p.wall < PACE_WINDOW_SECONDS) return;
    p.keepingUp = p.sim >= 0.5 * h.controller.timeScale * p.wall;
    p.wall = 0;
    p.sim = 0;
  }

  /** Starts judging the pace afresh (keeping up until a window says otherwise). */
  private resetPace(): void {
    this.pace = { wall: 0, sim: 0, keepingUp: true };
  }

  private emit(sceneId: number | undefined, event: HostEvent): void {
    this.events.push({ ...event, sceneId });
  }
}

/** A replayed press point state, with the live one's static fields. */
function drawnPressPoint(
  replayed: RecordedPressPointState,
  live: PressPointState,
): PressPointState {
  return {
    ...live,
    position: { ...replayed.position },
    rotation: { ...replayed.rotation },
    direction: { ...replayed.direction },
    forceN: replayed.forceN,
    touching: replayed.touching,
    removed: replayed.removed,
  };
}

function sceneInfo(h: HostedScene): SceneInfo {
  const d = h.demo;
  return {
    id: h.id,
    preset: d.preset,
    stickDefinition: d.stickDefinition,
    segmentCount:
      d.sticks[0]?.stick.params.segmentCount ?? mapStickToSim(d.stickDefinition).segmentCount,
    frameDt: d.world.frameDt,
    sticks: d.sticks.map((s) => ({
      name: s.name,
      params: s.stick.params,
      spawnPosition: s.spawnPosition,
    })),
    bodies: d.bodies.map((b) => ({
      name: b.name,
      spawnPosition: b.spawnPosition,
      halfExtents: b.halfExtents,
    })),
    pressPoints: d.pressPoints
      ?.list()
      .map(({ name, index, side, x, depth }) => ({ name, index, side, x, depth })),
    pressPointShape: { radius: PRESS_POINT_RADIUS, halfLength: PRESS_POINT_HALF_LENGTH },
    hasWeaveLoader: d.weave !== undefined,
    builderWeave: d.builderWeave !== undefined,
    replaySeconds: h.recorder.plan.seconds,
  };
}

function disposeScene(h: HostedScene): void {
  h.stopRestWatch?.();
  h.session.dispose();
  h.unbindSettler?.();
  h.recorder.dispose();
  h.controller.dispose();
  h.demo.dispose();
}
