import { FpsMeter } from './app/fps-meter';
import { hasSharedScene } from './app/share-link';
import { nowSeconds, startFrameDriver } from './app/frame-driver';
import { ReplaySession, type ReplayStickSource } from './app/replay';
import { loadPhysics, type SimModule } from './physics-loader';
import {
  OVERLAP_STICK_COLOR,
  SELECTED_STICK_COLOR,
  STICK_COLOR,
  createScene,
  type SceneHandle,
  type StickViewHandle,
} from './render/scene';
import type {
  DemoScene,
  PressPointState,
  SceneConfiguration,
  ScenePreset,
  SegmentedStick,
  SimController,
  StickDefinition,
} from './sim';
import { PoseRecorder } from './sim/pose-recorder';
import { installTestHook, type SimTestHook } from './test-hook';
import { createBuilder } from './ui/builder';
import { GROUND_COLORS, bindControls } from './ui/controls';
import { createDebugOverlay } from './ui/debug-overlay';
import { bindSceneControls } from './ui/scene-controls';
import { bindSceneFilePanel } from './ui/scene-file-panel';
import { bindPressLayoutEditor } from './ui/press-layout-editor';
import { bindReplayControls } from './ui/replay-controls';
import { bindSimControls } from './ui/sim-controls';
import { bindStickPanel } from './ui/stick-panel';
import { bindTriggerPanel } from './ui/trigger-panel';

/**
 * Wall-clock time the physics loop may spend stepping per display frame. Together with the
 * loop's step cap (24 frames = 0.1 s of sim time, `sim/loop.ts`), a scene too heavy for real
 * time runs slower than real time (ADR 001: ≈ 0.3× for a 5-stick bomb) rather than freezing
 * the page.
 */
const STEP_BUDGET_SECONDS = 0.025;
/** How often the panel's press point forces refresh, s. */
const PANEL_REFRESH_SECONDS = 0.2;

const hook = installTestHook();

const canvas = document.querySelector<HTMLCanvasElement>('#scene');
if (!canvas) {
  throw new Error('StickPhysics: #scene canvas not found');
}

let view: SceneHandle | undefined;
try {
  view = createScene(canvas);
} catch (error) {
  // Most likely WebGL is unavailable or disabled. Show a readable message instead of a blank page.
  // The simulation still runs (and the test hook still reports it) without rendering.
  console.error(error);
  const message = document.createElement('p');
  message.className = 'fallback';
  message.setAttribute('role', 'alert');
  message.textContent =
    'StickPhysics could not start 3D rendering. Your browser or device may not support WebGL.';
  canvas.replaceWith(message);
}

let physics: SimModule | undefined;
let scene: DemoScene | undefined;
let sim: SimController | undefined;
let replay: ReplaySession | undefined;

const controls = bindControls({
  onSurfaceChange(surface) {
    scene?.setSurface(surface);
    view?.setGroundColor(GROUND_COLORS[surface]);
  },
  onGravityChange(gravitySI) {
    scene?.setGravitySI(gravitySI);
  },
  onResetView() {
    view?.resetView();
  },
});
view?.setGroundColor(GROUND_COLORS[controls.surface]);
const overlay = createDebugOverlay(
  document.querySelector<HTMLElement>('#debug-overlay')!,
  // Contact counting slows stepping; only pay for it while the overlay shows it.
  (visible) => {
    if (sim) sim.countContacts = sim.trackStability = visible;
  },
);
const simControls = bindSimControls({
  overlay,
  onError: (error) => failPhysics('the simulation stopped after an error', error),
});
const builder = createBuilder({
  rebuild: () => loadScene('builder', stickPanel.applied),
  shortcutsEnabled: () => simControls.shortcutsEnabled,
  playbackChanged: () => simControls.refresh(),
  onError: (error) => failPhysics('the simulation stopped after an error', error),
  definition: () => stickPanel.applied,
  setGizmo: (target) => view?.setGizmo(target),
  colors: { stick: STICK_COLOR, selected: SELECTED_STICK_COLOR, overlap: OVERLAP_STICK_COLOR },
});
hook.builder = builder.hook;
const triggers = bindTriggerPanel({
  onPokeToolChange: (on) =>
    view?.setPokeHandler(
      on
        ? (hit) => {
            // A replay draws recorded poses: nothing to poke there (#29).
            if (replay?.active) return;
            const stick = (hit.source as ReplayStickSource<SegmentedStick>).live;
            void triggers.poke(stick, hit.point, hit.direction);
          }
        : undefined,
    ),
  playbackChanged: () => simControls.refresh(),
  onError: (error) => failPhysics('the simulation stopped after an error', error),
});
hook.triggers = triggers.hook;
const replayControls = bindReplayControls({
  playbackChanged: () => simControls.refresh(),
  onError: (error) => failPhysics('the simulation stopped after an error', error),
});
hook.replay = replayControls.hook;
const sceneControls = bindSceneControls({
  onPresetChange: (preset) => void loadScene(preset, stickPanel.applied),
  onRemovePressPoint: (index) => removePressPoint(index),
  shortcutsEnabled: () => simControls.shortcutsEnabled,
});
const pressLayout = bindPressLayoutEditor({
  // The running scene's preset: the select stays on a preset that failed to build.
  rebuild: () => loadScene(scene?.preset ?? sceneControls.preset, stickPanel.applied),
});
const stickPanel = bindStickPanel({
  onApply: (definition) => loadScene(sceneControls.preset, definition),
});
const sceneFile = bindSceneFilePanel({
  current: () => ({
    preset: sceneControls.preset,
    stick: stickPanel.applied,
    settings: { surface: controls.surface, gravitySI: controls.gravitySI },
    description: builder.description,
    pressLayout: pressLayout.layout,
  }),
  apply: applyConfiguration,
});
const fps = new FpsMeter();
if (view) {
  const v = view;
  hook.camera = {
    get position() {
      return v.cameraPose().position;
    },
    get target() {
      return v.cameraPose().target;
    },
    project: (point) => v.project(point),
  };
  hook.render = {
    get frames() {
      return v.renderedFrames;
    },
    quality: v.quality.tier,
    renderer: v.quality.rendererName,
    majorPerformanceCaveat: v.quality.majorPerformanceCaveat,
    get antialias() {
      return v.quality.antialias;
    },
    get shadowMapSize() {
      return v.quality.shadowMapSize;
    },
  };
}

let sincePanelRefresh = 0;
startFrameDriver((dt) => {
  // What the views will read (see the render call below); empty without a simulation.
  let simStateKey = '';
  let moving = false;
  if (sim) {
    try {
      sim.advance(dt);
      replay?.update(dt);
      replayControls.update();
      builder.update();
      triggers.update(dt);
      overlay.update(dt, () => ({ stats: sim?.stats(), fps: fps.fps }));
      sincePanelRefresh += dt;
      if (sincePanelRefresh >= PANEL_REFRESH_SECONDS) refreshPanel();
      // Reads Jolt (inside the try, like the stepping above).
      const press = scene?.pressPoints;
      simStateKey = `${sim.poseVersion}:${press?.version ?? 0}:${press?.touchingMask ?? 0}`;
      moving = sim.posesMoving;
    } catch (error) {
      // Stop stepping (the error would repeat every frame) and report it once.
      failPhysics('the simulation stopped after an error', error);
    }
  } else {
    overlay.update(dt, () => ({ stats: undefined, fps: fps.fps }));
  }
  // Render on demand (#44): the views read the simulated poses and the press points, so a visible
  // pose change (play, Step, Settle) or a press point change redraws. The pose version bumps only
  // when some body moved visibly (#58), so a playing scene at rest stops drawing. Press point
  // forces come from the stick's bend, so they barely change while it stands still (under 0.05 N,
  // 0.1 mm of arrow, in the held bend); whether one touches can flip at its gap threshold, so
  // that is in the key too. Everything
  // else visible asks for its own redraw (see `SceneHandle`); a reset asks in `loadScene`. While
  // something moves, stick views draw between frames by the loop's α (#30), which redraws every
  // display frame. At rest or paused, α is undefined: one last draw snaps to the latest frame and
  // the page goes idle. A replay (#29) pauses the sim, so its views snap to the replayed poses,
  // and its render key redraws as the shown time moves.
  const drew =
    view?.render(
      simStateKey + (replay?.renderKey ?? ''),
      scene?.world.frameCount,
      moving ? sim?.interpolationAlpha : undefined,
    ) ?? false;
  fps.record(dt, drew);
});

loadPhysics(hook)
  .then((module) => {
    physics = module;
    loadScene(sceneControls.preset, stickPanel.applied);
    controls.enablePhysics();
    // A share link (#16) replaces the default scene once it has been built.
    void loadSharedScene();
    addEventListener('hashchange', () => void loadSharedScene());
  })
  .catch((error: unknown) => failPhysics('the physics engine failed to start', error));

/**
 * Builds the scene for `preset` with `stick` and the current settings and swaps it in: a fresh
 * world, controller and views. Choosing a scene preset or applying a stick (#24) rebuilds; Reset
 * restores a snapshot of the same world instead (#11). The new world and controller are built
 * before the old ones are disposed, so if building fails the old scene keeps running. Returns an
 * error message if the scene could not be built.
 */
function loadScene(preset: ScenePreset, stick: StickDefinition): string | undefined {
  if (!physics) return 'the physics engine has not loaded';
  let demo: DemoScene | undefined;
  let controller: SimController | undefined;
  let recorder: PoseRecorder | undefined;
  let session: ReplaySession | undefined;
  try {
    demo = new physics.DemoScene({
      preset,
      stick,
      surface: controls.surface,
      gravitySI: controls.gravitySI,
      description: builder.description,
      pressLayout: pressLayout.layoutFor(stick),
    });
    const d = demo;
    controller = new physics.SimController(d.world, {
      // A new scene keeps the user's playback choices (paused, slow motion).
      paused: sim ? !sim.playing : false,
      loop: {
        budgetSeconds: STEP_BUDGET_SECONDS,
        now: nowSeconds,
        ...(sim && { timeScale: sim.timeScale }),
      },
      countContacts: overlay.visible,
      trackStability: overlay.visible,
      elasticEnergySource: () => d.sticks.reduce((sum, s) => sum + s.stick.elasticEnergy(), 0),
    });
    // A restored snapshot says where the press points are; their JS-side state follows it.
    const press = d.pressPoints;
    if (press) controller.onReset(() => press.syncFromWorld());
    // The woven bomb (#15) saves itself once armed, so Reset returns to the armed bomb.
    d.weave?.bind(controller);
    d.weave?.onFinish(() => simControls.refresh());
    // A restore can return to the frame number already drawn, with different poses; and the
    // views must jump to the restored poses, not glide there from the old ones (#30).
    controller.onReset(() => view?.snapPoses());
    // The last seconds, for replay (#29). A reset starts the recording over (it no longer leads
    // to the live state), and entering or leaving a replay jumps the views, too.
    const rec = (recorder = new PoseRecorder(d.world, {
      sticks: d.sticks.map((s) => s.stick),
      pressPoints: d.pressPoints,
      enabled: replayControls.recording,
    }));
    controller.onReset(() => rec.clear());
    session = new ReplaySession({
      recorder,
      playback: controller,
      liveKey: () => `${d.world.frameCount}:${d.pressPoints?.version ?? 0}`,
    });
    let wasActive = false;
    session.onChange(({ active }) => {
      if (active !== wasActive) view?.snapPoses();
      wasActive = active;
    });
  } catch (error) {
    session?.dispose();
    recorder?.dispose();
    controller?.dispose();
    demo?.dispose();
    if (!sim) {
      failPhysics('the scene could not be built', error);
    } else {
      // Keep the scene that works; the select stays on the preset that failed to build.
      console.error(`StickPhysics: the ${preset} scene could not be built`, error);
    }
    return error instanceof Error ? error.message : String(error);
  }

  replay?.dispose();
  replay?.recorder.dispose();
  sim?.dispose();
  scene?.dispose();
  view?.clearViews();
  scene = demo;
  sim = controller;
  replay = session;
  hook.sim = simHook(demo, controller);
  simControls.attach(controller);
  triggers.attach(demo, controller);
  replayControls.attach(session);
  sceneControls.enable();
  stickPanel.enable();
  sceneFile.enable();
  sceneControls.showPressPoints(demo.pressPoints?.list());
  pressLayout.sceneBuilt(demo.stickDefinition);
  const isBuilder = preset === 'builder';
  const stickViews = new Map<string, StickViewHandle>();
  const r = session!;
  try {
    demo.sticks.forEach((s, i) => {
      const pick = isBuilder ? () => builder.select(s.name) : undefined;
      // Glows while it moves and the scene has not settled, with the overlay shown (#13); not
      // in a replay, which shows recorded poses (#29).
      const highlight = () => !r.active && s.stick.segments.some((b) => controller.isUnstable(b));
      const source = r.stickSource(s.stick, i);
      const v = view?.addStickView(source, s.stick.params, STICK_COLOR, pick, { highlight });
      if (v) stickViews.set(s.name, v);
    });
    addPressPointViews(demo, r);
  } catch (error) {
    // A rendering failure: the new simulation runs, but drop any half-built views.
    console.error('StickPhysics: the scene could not be drawn', error);
    view?.clearViews();
    stickViews.clear();
  }
  builder.setActive(isBuilder);
  builder.attach(isBuilder ? { scene: demo, controller, views: stickViews } : undefined);
  return undefined;
}

/**
 * Loads a saved configuration (#16) completely or not at all: every panel shows it and the
 * scene is rebuilt once; if that build fails, every panel goes back to what it showed and the
 * running scene is left as it was.
 */
function applyConfiguration(c: SceneConfiguration): string | undefined {
  const show = (shown: Omit<SceneConfiguration, 'description'>) => {
    sceneControls.setPreset(shown.preset);
    stickPanel.setApplied(shown.stick);
    controls.setSettings(shown.settings.surface, shown.settings.gravitySI);
    view?.setGroundColor(GROUND_COLORS[shown.settings.surface]);
  };
  const before = {
    preset: sceneControls.preset,
    stick: stickPanel.applied,
    settings: { surface: controls.surface, gravitySI: controls.gravitySI },
  };
  const unload = builder.load(c.description);
  const unloadLayout = pressLayout.load(c.pressLayout);
  show(c);
  const error = loadScene(c.preset, c.stick);
  if (error === undefined) return undefined;
  // The scene that was running keeps running (`loadScene` only swaps a scene that built).
  unload();
  unloadLayout();
  show(before);
  return error;
}

/** Loads the scene in the URL hash, if any, then drops the hash: later edits are not it. */
async function loadSharedScene(): Promise<void> {
  const { hash } = location;
  if (!hasSharedScene(hash)) return;
  history.replaceState(null, '', location.pathname + location.search);
  await sceneFile.loadHash(hash);
}

function addPressPointViews(demo: DemoScene, session: ReplaySession): void {
  const press = demo.pressPoints;
  if (!press || !view || !physics) return;
  const shape = { radius: physics.PRESS_POINT_RADIUS, halfLength: physics.PRESS_POINT_HALF_LENGTH };
  // One list() per rendered state serves every press point view.
  let cached: { key: string; states: PressPointState[] } | undefined;
  const states = () => {
    const key = `${demo.world.frameCount}:${press.version}`;
    if (cached?.key !== key) cached = { key, states: press.list() };
    return cached.states;
  };
  for (const p of press.list()) {
    view.addPressPointView(
      session.pressPointState(() => states()[p.index - 1]!, p.index - 1),
      shape,
      // A replay shows recorded press points: clicking one must not release the live one.
      () => {
        if (!session.active) removePressPoint(p.index);
      },
    );
  }
}

/** Releases that side of the stick (Remove button, number key, or a click in the view). */
function removePressPoint(index: number): void {
  if (sim && scene?.pressPoints?.removeIndex(index)) refreshPanel();
}

function refreshPanel(): void {
  sincePanelRefresh = 0;
  sceneControls.updatePressPoints(scene?.pressPoints?.list());
}

function failPhysics(what: string, error: unknown): void {
  console.error(`StickPhysics: ${what}`, error);
  sim = undefined;
  simControls.disable();
  replayControls.disable();
  sceneControls.disable();
  stickPanel.disable();
  builder.disable();
  triggers.disable();
  sceneFile.disable();
  pressLayout.disable();
  hook.physics = 'error';
  controls.showError(`Sorry, ${what}. Reload the page to try again.`);
}

function simHook(demo: DemoScene, controller: SimController): SimTestHook {
  return {
    get time() {
      return demo.world.time;
    },
    get frameCount() {
      return demo.world.frameCount;
    },
    get simSpeed() {
      return controller.simSpeed;
    },
    get timeScale() {
      return controller.timeScale;
    },
    get playing() {
      return controller.playing;
    },
    get savedTime() {
      return controller.savedTime;
    },
    get bodyCount() {
      return controller.stats().bodyCount;
    },
    get contactCount() {
      return controller.stats().contactCount;
    },
    get kineticEnergy() {
      return controller.stats().kineticEnergy;
    },
    get gravitySI() {
      return demo.gravitySI;
    },
    get surface() {
      return demo.surface;
    },
    get groundFriction() {
      return demo.ground.friction;
    },
    get stick() {
      // An empty builder scene has no sticks (#65): report the segment count the applied
      // definition would get instead of throwing.
      const segmentCount =
        demo.sticks[0]?.stick.params.segmentCount ??
        physics?.mapStickToSim(demo.stickDefinition).segmentCount ??
        0;
      return { ...demo.stickDefinition, segmentCount };
    },
    get bodies() {
      return demo.bodies.map((b) => ({
        name: b.name,
        position: b.body.position(),
        linearVelocity: b.body.linearVelocity(),
        angularVelocity: b.body.angularVelocity(),
        spawnPosition: b.spawnPosition,
        halfExtents: b.halfExtents,
      }));
    },
    get preset() {
      return demo.preset;
    },
    get pressPoints() {
      return (demo.pressPoints?.list() ?? []).map((p) => ({
        name: p.name,
        index: p.index,
        side: p.side,
        x: p.x,
        depth: p.depth,
        position: p.position,
        forceN: p.forceN,
        touching: p.touching,
        removed: p.removed,
      }));
    },
    get pressRampComplete() {
      return demo.pressPoints?.rampComplete ?? true;
    },
    get sticks() {
      return demo.sticks.map((s) => ({
        name: s.name,
        elasticEnergy: s.stick.elasticEnergy(),
        maxStressRatio: Math.max(0, ...s.stick.jointStressRatios()),
      }));
    },
    get weavePhase() {
      return demo.weave?.phase;
    },
    get stability() {
      const s = controller.stability();
      return (
        s && {
          settled: s.settled,
          restingFor: s.restingFor,
          maxSpeed: s.maxSpeed,
          maxFrictionUtilization: s.friction.maxUtilization,
          nearSlipping: s.friction.nearSlipping,
          loadedContacts: s.friction.loadedContacts,
        }
      );
    },
  };
}
