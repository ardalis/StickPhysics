import { FpsMeter } from './app/fps-meter';
import { MASTER_LONG_EDGE, THUMBNAIL_LONG_EDGE } from './app/photo-booth';
import { openSnapshotStore } from './app/photo-booth-db';
import { RecoveryPlanner } from './app/recovery';
import { hasSharedScene } from './app/share-link';
import { startFrameDriver } from './app/frame-driver';
import { followTowerGame } from './app/tower-game';
import { towerPointerPushDirection } from './app/tower-poke';
import { subVec3 } from './sim/math';
import {
  SimClient,
  type RemoteController,
  type RemoteScene,
  type RemoteStick,
  type WorkerPort,
} from './app/sim-client';
import {
  OVERLAP_STICK_COLOR,
  SELECTED_STICK_COLOR,
  STICK_COLOR,
  towerBlockColor,
  createScene,
  type SceneHandle,
  type StickViewHandle,
} from './render/scene';
import type { PressPointState } from './sim/press-points';
import type { SceneConfiguration } from './sim/scene-file';
import { DEFAULT_SURFACE } from './sim/ground';
import type { SceneLoadOptions } from './sim/scene-load';
import { DEFAULT_PRESET, SCENE_PRESETS, type ScenePreset } from './sim/scene-presets';
import { DEFAULT_STICK, type StickDefinition } from './sim/stick-definition';
import { towerStatusText } from './sim/tower-status';
import { STANDARD_GRAVITY_SI } from './sim/units';
import { installTestHook, type SimTestHook } from './test-hook';
import { createBuilder } from './ui/builder';
import { GROUND_COLORS, bindControls } from './ui/controls';
import { createDebugOverlay } from './ui/debug-overlay';
import { createHelp } from './ui/help';
import { bindRecoveryPanel } from './ui/recovery-panel';
import { bindPanelDrawer } from './ui/panel-drawer';
import { bindPanelLayout } from './ui/panel-layout';
import { bindPhotoBooth } from './ui/photo-booth';
import { bindQuickBar } from './ui/quick-bar';
import { bindSceneControls } from './ui/scene-controls';
import { bindSceneFilePanel } from './ui/scene-file-panel';
import { bindPressLayoutEditor } from './ui/press-layout-editor';
import { bindReplayControls } from './ui/replay-controls';
import { bindSimControls } from './ui/sim-controls';
import { bindStickPanel } from './ui/stick-panel';
import { bindTowerKeys } from './ui/tower-keys';
import { bindTriggerPanel } from './ui/trigger-panel';

// The physics runs in a Web Worker (ADR 006, #106): this thread renders and handles input.
// `SimClient` mirrors the worker's state; the panels read and drive that mirror.

/** How often the panel's press point forces refresh, s. */
const PANEL_REFRESH_SECONDS = 0.2;
/**
 * On software WebGL (#57), drawing between frames (#30) is CPU work in the browser's GPU process,
 * and it starves the physics worker: with two or more such pages on one machine (parallel e2e
 * workers), the worker got 4–20× less sim speed while the pages drew 30–40 fps, and its speed came
 * back when draws were capped. So there, while the worker cannot keep up (`Snapshot.keepingUp`:
 * under half the time scale over half a second; one late tick does not count), at most this
 * many draws show each physics frame; a new frame, a camera move or anything else visible still
 * draws at once, and a scene that keeps up (slow motion) draws every display frame.
 */
const MAX_SOFTWARE_DRAWS_PER_FRAME = 2;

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

// The worker loads Jolt (its `.wasm` resolves under the `/StickPhysics/` base there). "Restart
// simulation" (#126) replaces both after an error; everything else here outlives them.
const createWorker = () =>
  new Worker(new URL('./worker/physics.worker.ts', import.meta.url), {
    type: 'module',
    name: 'stickphysics-physics',
  });
let worker = createWorker();
let client = new SimClient(worker as unknown as WorkerPort);

/** The scene the worker runs, and its playback, once the first one is built. */
let scene: RemoteScene | undefined;
let sim: RemoteController | undefined;
let failed = false;
/** Stops following the block tower game (#176) of the scene it was started for. */
let stopTowerGame: (() => void) | undefined;
/**
 * What each load asked for, by load id; whether a builder edit asked (#126); and how to take it
 * back if the worker refuses to build it (#128). Ids start again with each worker, so a Restart
 * clears this.
 */
const loads = new Map<
  number,
  {
    options: SceneLoadOptions;
    fromEdit: boolean;
    onRefused: ((message: string) => void) | undefined;
  }
>();
/** What "Restart simulation" rebuilds (#126). */
const recovery = new RecoveryPlanner();
/** A Restart waits for its new worker's engine, then rebuilds. */
let restarting = false;
/** When the running scene was attached (wall time, s): a failure soon after blames it (#126). */
let sceneBuiltAt = 0;
/** What the stopped simulation ran with that a new worker does not know, put back on restart. */
let carried: { timeScale: number; pokeTool: boolean } | undefined;
const recoveryPanel = bindRecoveryPanel(() => restartPhysics());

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
  (visible) => (client.overlay = visible),
  // Its Close button (phones, #117) unticks the Playback tab's toggle, one source of truth; the
  // button goes with the overlay, so focus moves to the view.
  () => {
    const toggle = document.querySelector<HTMLInputElement>('#show-overlay')!;
    toggle.checked = false;
    toggle.dispatchEvent(new Event('change', { bubbles: true }));
    canvas.focus();
  },
);
const simControls = bindSimControls({
  overlay,
  onError: (error) => failPhysics('the simulation stopped after an error', error),
});
const builder = createBuilder({
  rebuild: () => loadScene('builder', stickPanel.applied, { fromEdit: true }),
  shortcutsEnabled: () => simControls.shortcutsEnabled,
  playbackChanged: () => simControls.refresh(),
  onError: (error) => failPhysics('the simulation stopped after an error', error),
  definition: () => stickPanel.applied,
  setGizmo: (target) => view?.setGizmo(target),
  colors: { stick: STICK_COLOR, selected: SELECTED_STICK_COLOR, overlap: OVERLAP_STICK_COLOR },
});
hook.builder = builder.hook;
/**
 * Whether a poke would do anything now, so the poke rod (#125) shows: a replay (#29) draws recorded
 * poses, and a bomb settling out of sight (ADR 007) is not where it is drawn, so the worker drops
 * pokes then.
 */
const canPoke = () => !!scene && !scene.replay.active && !sim?.preparing;
const triggers = bindTriggerPanel({
  onPokeToolChange: (on) =>
    view?.setPokeTool(
      on
        ? {
            poke: (hit) => {
              // A replay draws recorded poses: nothing to poke there (#29).
              if (scene?.replay.active) return;
              triggers.poke(hit.source as RemoteStick, hit.point, hit.direction);
            },
            canPoke,
            strength: () => triggers.pokeStrength,
            // The block tower: push a block along its length, or friction eats the poke (#191).
            aim: (source, direction, point) => {
              const pose = scene?.preset === 'block-tower' ? source.segmentPoses()[0] : undefined;
              if (!pose) return direction;
              const offset = subVec3(point, pose.position);
              return towerPointerPushDirection(pose.rotation, direction, offset);
            },
          }
        : undefined,
    ),
  // The "Poke selected stick" button strikes with the rod too (#125), poking as it lands.
  strike: (stick, point, direction, poke) =>
    canPoke() && (view?.strike(stick, point, direction, triggers.pokeStrength, poke) ?? false),
  playbackChanged: () => simControls.refresh(),
  onError: (error) => failPhysics('the simulation stopped after an error', error),
  setFriction: (global, overrides) => client.setFriction(global, overrides),
  setAutoSlowMotion: (on) => client.setAutoSlowMotion(on),
  holdingFriction: () => client.holdingFriction(),
});
hook.triggers = triggers.hook;
// Keyboard play for the block tower (#178): poke a chosen block along its length, with the rod.
const towerKeys = bindTowerKeys({
  poke: (stick, point, direction) => triggers.poke(stick, point, direction),
  strike: (stick, point, direction, poke) =>
    canPoke() && (view?.strike(stick, point, direction, triggers.pokeStrength, poke) ?? false),
  say: (text) => triggers.say(text),
  focusFallback: () => document.querySelector<HTMLElement>('#scene-preset')?.focus(),
});
const replayControls = bindReplayControls({
  playbackChanged: () => simControls.refresh(),
  onError: (error) => failPhysics('the simulation stopped after an error', error),
  setRecording: (on) => (client.recording = on),
});
client.recording = replayControls.recording;
hook.replay = replayControls.hook;
const sceneControls = bindSceneControls({
  onPresetChange: (preset) => choosePreset(preset),
  onRemovePressPoint: (index) => removePressPoint(index),
  shortcutsEnabled: () => simControls.shortcutsEnabled,
});
const pressLayout = bindPressLayoutEditor({
  rebuild: (onRefused) => loadScene(sceneControls.preset, stickPanel.applied, { onRefused }),
});
// Phones (#111): the panels in a drawer, and the core actions on a bar below the view.
const drawer = bindPanelDrawer();
// Wide screens (#115): the scene settings panel stops above the simulation controls.
bindPanelLayout();
const help = createHelp({
  // Before the engine is ready nothing builds yet; the first scene it builds is this preset.
  choosePreset(preset) {
    choosePreset(preset);
    // On a phone the builder's controls are in the drawer: show them (the quick bar has the rest).
    if (preset === 'builder' && drawer.compact) drawer.show('scene');
  },
});
help.setMode(sceneControls.preset);
// After `createHelp`: the quick bar also shows the block tower's status line it creates (#180).
const quickBar = bindQuickBar();
// Clean image capture (#169): needs the 3D view; without WebGL there is nothing to capture.
if (view) {
  const sceneView = view;
  bindPhotoBooth({
    capture: () => sceneView.capture(MASTER_LONG_EDGE, THUMBNAIL_LONG_EDGE),
    store: openSnapshotStore(),
  });
}
const stickPanel = bindStickPanel({
  // If the worker refuses it (a woven bomb it cannot weave, #128), `loadFailed` shows the stick
  // the running scene was built with again, and the panel says why.
  onApply: (definition) =>
    loadScene(sceneControls.preset, definition, {
      onRefused: (message) => stickPanel.refused(message),
    }),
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
    get pokeRod() {
      return v.pokeRod;
    },
  };
}

let sincePanelRefresh = 0;
const softwareWebGL = view?.quality.tier === 'software';
/** The physics frame the last draws showed, how many draws showed it, and the α last passed. */
let drawnFrame: string | undefined;
let drawsOfFrame = 0;
let passedAlpha: number | undefined;
startFrameDriver((dt) => {
  // What the views will read (see the render call below); empty without a simulation.
  let simStateKey = '';
  let moving = false;
  const s = scene;
  if (sim && s) {
    try {
      replayControls.update();
      builder.update();
      triggers.update(dt);
      overlay.update(dt, () => ({ stats: sim?.stats(), fps: fps.fps }));
      sincePanelRefresh += dt;
      if (sincePanelRefresh >= PANEL_REFRESH_SECONDS) refreshPanel();
      const press = s.pressPoints;
      simStateKey = `${sim.poseVersion}:${press?.version ?? 0}:${press?.touchingMask ?? 0}`;
      moving = sim.posesMoving;
    } catch (error) {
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
  // that is in the key too. Everything else visible asks for its own redraw (see `SceneHandle`);
  // a new scene asks when its views are added. While something moves, stick views draw between
  // the last two frames the worker sent by α (#30), extrapolated from its last message, which
  // redraws every display frame. At rest or paused, α is undefined: one last draw snaps to the
  // latest frame and the page goes idle. A replay (#29) pauses the sim, so its views snap to the
  // replayed poses, and its render key redraws as the shown time moves.
  let alpha = moving ? client.interpolationAlpha() : undefined;
  const state = client.snapshot;
  const frameKey = state && `${state.sceneId}:${state.frameCount}`;
  if (frameKey !== drawnFrame) {
    drawnFrame = frameKey;
    drawsOfFrame = 0;
  }
  // An unchanged α asks for no draw (see MAX_SOFTWARE_DRAWS_PER_FRAME).
  const behind = state?.keepingUp === false;
  if (softwareWebGL && behind && alpha !== undefined && passedAlpha !== undefined) {
    if (drawsOfFrame >= MAX_SOFTWARE_DRAWS_PER_FRAME) alpha = passedAlpha;
  }
  passedAlpha = alpha;
  const drew =
    view?.render(simStateKey + (s?.replay.renderKey ?? ''), s?.state?.frameCount, alpha) ?? false;
  if (drew) drawsOfFrame++;
  fps.record(dt, drew);
});

// A hidden page steps nothing (as when requestAnimationFrame drove the physics).
document.addEventListener('visibilitychange', () => client.setVisible(!document.hidden));
client.setVisible(!document.hidden);

hook.debug = {
  // Test only (#126): see `DebugTestHook.failPhysics`.
  failPhysics: (mode) => void client.send({ type: 'testFail', mode }),
};
wirePhysics(client, worker);

/**
 * Wires a physics worker and its client to the page: at startup, and again for each Restart
 * (#126). Only the current pair is listened to; a terminated one may still deliver a last event.
 */
function wirePhysics(c: SimClient, w: Worker): void {
  hook.physics = c.status;
  c.onStatus((status) => {
    if (c !== client) return;
    hook.physics = status;
    if (status === 'error') {
      failPhysics('the physics engine failed to start', c.fatalError);
      return;
    }
    controls.enablePhysics();
    if (restarting) {
      restarting = false;
      rebuildAfterRestart();
    } else {
      loadScene(sceneControls.preset, stickPanel.applied);
    }
  });
  c.onScene((next) => {
    if (c === client) attachScene(next);
  });
  c.onLoadFailed((message, loadId) => {
    if (c === client) loadFailed(message, loadId);
  });
  c.onError((message, sceneId) => {
    if (c === client) failPhysics('the simulation stopped after an error', message, sceneId);
  });
  w.addEventListener('messageerror', (event) => {
    if (c === client) failPhysics('the simulation stopped after an error', event);
  });
  w.addEventListener('error', (event) => {
    event.preventDefault();
    if (c !== client) return;
    failPhysics(
      c.status === 'ready'
        ? 'the simulation stopped after an error'
        : 'the physics engine failed to start',
      event.message,
    );
  });
}

/** The worker refused to build a load that passed validation here. */
function loadFailed(message: string, loadId: number): void {
  // The worker has no scene (the first load, or the first after a Restart): nothing runs to
  // keep, so show the default scene rather than end the page (#126).
  if (!client.scene) {
    firstLoadFailed(message, loads.get(loadId)?.options);
    return;
  }
  // Keep the scene that works; the worker kept running it.
  console.error('StickPhysics: the scene could not be built', message);
  const load = loads.get(loadId);
  loads.delete(loadId);
  // A later load replaced this one: what that one builds (or not) is what counts.
  if (loadId !== client.lastLoadId) return;
  // The scene, stick and press layout panels go back to what the running scene was built with
  // (#128): not to what they showed when this load was sent, which may itself never have built
  // (two loads in a row, both refused).
  const built = builtOptions();
  if (built) showBuilt(built);
  // Whatever asked for it takes back what only it owns and says why. A builder edit that passed
  // validation but did not build (a weave the worker cannot plan, say) is taken back as a refused
  // edit is.
  const why = withoutFullStop(message);
  if (load?.fromEdit) builder.rebuildFailed(why);
  else load?.onRefused?.(why);
}

/** The options the running scene was built with (its load stays in `loads` while it runs). */
function builtOptions(): SceneLoadOptions | undefined {
  const id = client.scene?.id;
  return id === undefined ? undefined : loads.get(id)?.options;
}

/** Puts the scene select and the stick panel back on what built (a refused load, #128). */
function showBuilt(built: SceneLoadOptions): void {
  const preset = built.preset ?? DEFAULT_PRESET;
  sceneControls.setPreset(preset);
  help.setMode(preset);
  const stick = built.stick ?? DEFAULT_STICK;
  if (JSON.stringify(stick) !== JSON.stringify(stickPanel.applied)) stickPanel.showRunning(stick);
}

/** A message that goes inside a sentence of ours: without its own closing full stop. */
function withoutFullStop(message: string): string {
  return message.replace(/\.+$/, '');
}

/**
 * Shows and builds scene `preset` (the scene select, the first-time help). If it cannot be
 * built, at once or by the worker (#128), the select goes back to the scene that runs, and the
 * status line says why.
 */
function choosePreset(preset: ScenePreset): void {
  sceneControls.setPreset(preset);
  help.setMode(preset);
  // Before the engine is ready nothing builds yet: the first scene it builds is this preset.
  if (client.status !== 'ready' || failed) return;
  // The scene that runs when the refusal arrives (another load may have built meanwhile).
  const refused = (message: string) => {
    const running = scene?.preset;
    if (running === undefined) return;
    sceneControls.setPreset(running);
    help.setMode(running);
    controls.showNotice(
      `The ${SCENE_PRESETS[preset].label} scene could not be built (${withoutFullStop(message)}). ` +
        `${SCENE_PRESETS[running].label} is still running.`,
    );
  };
  const error = loadScene(preset, stickPanel.applied, { onRefused: refused });
  // Refused at once with a scene running (without one, `loadScene` shows the default scene).
  if (error !== undefined && client.scene) refused(error);
}

/**
 * The first scene of a worker could not be built (#126): load the default scene instead and say
 * why. Only if the default scene itself fails does the simulation stop.
 */
function firstLoadFailed(message: string, asked: SceneLoadOptions | undefined): void {
  console.error('StickPhysics: the scene could not be built', message);
  if (asked && isDefaultScene(asked)) {
    failPhysics('the scene could not be built', message);
    return;
  }
  const label = asked?.preset ? SCENE_PRESETS[asked.preset].label : 'chosen';
  showDefaultScene();
  if (loadScene(DEFAULT_PRESET, DEFAULT_STICK) !== undefined) return; // it stopped, and said so
  controls.showNotice(
    `The ${label} scene could not be built (${message}). Showing the default scene instead.`,
  );
}

/** The scene the page starts with: its preset, the standard stick, the default settings. */
function isDefaultScene(o: SceneLoadOptions): boolean {
  return (
    o.preset === DEFAULT_PRESET &&
    JSON.stringify(o.stick) === JSON.stringify(DEFAULT_STICK) &&
    (o.surface ?? DEFAULT_SURFACE) === DEFAULT_SURFACE &&
    (o.gravitySI ?? STANDARD_GRAVITY_SI) === STANDARD_GRAVITY_SI
  );
}

/** Puts every panel on the default scene (it is not loaded here). */
function showDefaultScene(): void {
  showLoadOptions({
    preset: DEFAULT_PRESET,
    stick: DEFAULT_STICK,
    surface: DEFAULT_SURFACE,
    gravitySI: STANDARD_GRAVITY_SI,
  });
}

/** Puts the scene, stick and settings panels on `o` (it is not loaded here). */
function showLoadOptions(o: SceneLoadOptions): void {
  const preset = o.preset ?? DEFAULT_PRESET;
  const surface = o.surface ?? DEFAULT_SURFACE;
  sceneControls.setPreset(preset);
  help.setMode(preset);
  stickPanel.setApplied(o.stick ?? DEFAULT_STICK);
  controls.setSettings(surface, o.gravitySI ?? STANDARD_GRAVITY_SI);
  view?.setGroundColor(GROUND_COLORS[surface]);
}

/**
 * "Restart simulation" (#126): a new worker and client. The builder's description and undo
 * history, and every panel's values, live on this thread and carry over; once the new engine is
 * ready, `rebuildAfterRestart` builds the scene the planner chooses.
 */
function restartPhysics(): void {
  if (!failed) return;
  recoveryPanel.showRestarting();
  failed = false;
  restarting = true;
  loads.clear();
  try {
    worker = createWorker();
  } catch (error) {
    restarting = false;
    failPhysics('the physics engine failed to start', error);
    return;
  }
  client = new SimClient(worker as unknown as WorkerPort);
  wirePhysics(client, worker);
  // The settings the worker keeps for every scene; the friction settings go with the scene's
  // attach (`triggers.attach`).
  client.overlay = overlay.visible;
  client.recording = replayControls.recording;
  client.setAutoSlowMotion(triggers.autoSlowMotion);
  client.setVisible(!document.hidden);
}

/** The restarted engine is ready: build what the planner says (see `RecoveryPlanner`). */
function rebuildAfterRestart(): void {
  const plan = recovery.restart();
  if (plan.kind === 'default') {
    showDefaultScene();
    if (loadScene(DEFAULT_PRESET, DEFAULT_STICK) === undefined) {
      controls.showNotice(
        'Restarted with the default scene: the scene that stopped could not run again.',
      );
    }
    return;
  }
  // Exactly what built (not edits made since that never built): the scene, stick, builder
  // description and press layout it was built with; the surface and gravity as they are now (they
  // change a running scene without a rebuild).
  const { options } = plan;
  showLoadOptions({ ...options, surface: controls.surface, gravitySI: controls.gravitySI });
  if (options.preset === 'builder' && options.description) {
    builder.restore(
      options.description,
      plan.kind === 'takeBackEdit'
        ? 'Not applied: this edit stopped the simulation, so it was taken back (Undo brings it back).'
        : undefined,
    );
  }
  pressLayout.load(options.pressLayout);
  loadScene(plan.options.preset ?? DEFAULT_PRESET, plan.options.stick ?? DEFAULT_STICK);
}

/**
 * Asks the worker to build the scene for `preset` with `stick` and the current settings: a fresh
 * world, controller and views once it is built (`attachScene`). Choosing a scene preset or
 * applying a stick (#24) rebuilds; Reset restores a snapshot of the same world instead (#11). The
 * worker builds the new world before it disposes the old one, so if building fails the old scene
 * keeps running. Returns an error message if the options are invalid (nothing is built).
 */
function loadScene(
  preset: ScenePreset,
  stick: StickDefinition,
  {
    fromEdit = false,
    onRefused,
  }: {
    /** A builder edit asked: `builder.rebuildFailed` takes it back if the worker refuses it. */
    fromEdit?: boolean;
    /** Takes back what asked for the load, if the worker refuses to build it (#128). */
    onRefused?: (message: string) => void;
  } = {},
): string | undefined {
  if (client.status !== 'ready' || failed) return 'the physics engine has not loaded';
  const options: SceneLoadOptions = {
    preset,
    stick,
    surface: controls.surface,
    gravitySI: controls.gravitySI,
    description: builder.description,
    pressLayout: pressLayout.layoutFor(stick),
  };
  const error = client.load(options);
  if (error === undefined) {
    loads.set(client.lastLoadId, { options, fromEdit, onRefused });
    return undefined;
  }
  if (!client.scene) {
    // Nothing runs yet in this worker (#126): the default scene instead.
    firstLoadFailed(error, options);
  } else {
    // Keep the scene that works; the caller takes back what asked for it.
    console.error(`StickPhysics: the ${preset} scene could not be built`, error);
  }
  return error;
}

/** Swaps in a scene the worker built: views, panels and the test hook follow it. */
function attachScene(next: RemoteScene): void {
  if (failed) return;
  const first = scene === undefined;
  // A Restart's scene, too: the simulation runs again (#126).
  recoveryPanel.hide();
  sceneBuiltAt = performance.now() / 1000;
  const asked = loads.get(next.id);
  if (asked) recovery.sceneBuilt(next.id, asked.options, asked.fromEdit);
  // Loads up to this one are settled (built, or replaced by it).
  for (const id of loads.keys()) if (id < next.id) loads.delete(id);
  // The time scale a stopped simulation ran at, and its poke tool (#126).
  const restored = carried;
  carried = undefined;
  if (restored && restored.timeScale !== next.controller.timeScale) {
    next.controller.timeScale = restored.timeScale;
  }
  scene = next;
  sim = next.controller;
  view?.clearViews();
  hook.sim = simHook(next);
  simControls.attach(next.controller);
  triggers.attach(next, next.controller);
  towerKeys.attach(next);
  replayControls.attach(next.replay);
  sceneControls.enable();
  stickPanel.enable();
  sceneFile.enable();
  sceneControls.showPressPoints(next.pressPoints?.list());
  help.setMode(next.preset);
  pressLayout.sceneBuilt(next.stickDefinition);
  // The woven bomb (#15) changes its saved state once armed.
  next.weave?.onFinish(() => simControls.refresh());
  // A restore can return to the frame number already drawn, with different poses; and the
  // views must jump to the restored poses, not glide there from the old ones (#30). Entering or
  // leaving a replay jumps the views, too.
  next.controller.onReset(() => view?.snapPoses());
  let wasActive = false;
  next.replay.onChange(({ active }) => {
    if (active !== wasActive) view?.snapPoses();
    wasActive = active;
  });
  const isBuilder = next.preset === 'builder';
  const isTower = next.preset === 'block-tower';
  // The block tower game (#176) reports blocks pulled and whether the tower fell.
  stopTowerGame?.();
  stopTowerGame = isTower
    ? followTowerGame(next, (status) => help.setStatus(towerStatusText(status)))
    : undefined;
  if (!isTower) help.setStatus(undefined);
  view?.setHomeView(isTower ? 'tower' : 'work-area');
  const stickViews = new Map<string, StickViewHandle>();
  try {
    next.sticks.forEach((s, i) => {
      const pick = isBuilder ? () => builder.select(s.name) : undefined;
      // Glows while it moves and the scene has not settled, with the overlay shown (#13); not
      // in a replay, which shows recorded poses (#29).
      const highlight = () => !next.replay.active && s.stick.unstable;
      const color = isTower ? towerBlockColor(i) : STICK_COLOR;
      const v = view?.addStickView(s.stick, s.stick.params, color, pick, {
        highlight,
        squareEnds: isTower,
      });
      if (v) stickViews.set(s.name, v);
    });
    addPressPointViews(next);
  } catch (error) {
    // A rendering failure: the new simulation runs, but drop any half-built views.
    console.error('StickPhysics: the scene could not be drawn', error);
    view?.clearViews();
    stickViews.clear();
  }
  builder.setActive(isBuilder);
  builder.attach(
    isBuilder ? { scene: next, controller: next.controller, views: stickViews } : undefined,
  );
  if (restored) {
    simControls.refresh();
    triggers.setPokeTool(restored.pokeTool);
  }
  if (first) {
    // A share link (#16) replaces the default scene once it has been built.
    void loadSharedScene();
    addEventListener('hashchange', () => void loadSharedScene());
  }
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
  // The scene that was running keeps running (`loadScene` only swaps a scene that built), so
  // every panel goes back to it: at once, or when the worker refuses the build (#128).
  const takeBack = () => {
    unload();
    unloadLayout();
    show(before);
  };
  const error = loadScene(c.preset, c.stick, {
    onRefused: (message) => {
      unload();
      unloadLayout();
      // The surface and gravity change a running scene directly: put back the ones from before
      // the load only if they are still the file's (the user may have changed them meanwhile).
      if (controls.surface === c.settings.surface && controls.gravitySI === c.settings.gravitySI) {
        controls.setSettings(before.settings.surface, before.settings.gravitySI);
        view?.setGroundColor(GROUND_COLORS[before.settings.surface]);
      }
      // The scene select and the stick are back on what built (`loadFailed`).
      sceneFile.loadRefused(message);
    },
  });
  if (error === undefined) return undefined;
  takeBack();
  return error;
}

/** Loads the scene in the URL hash, if any, then drops the hash: later edits are not it. */
async function loadSharedScene(): Promise<void> {
  const { hash } = location;
  if (!hasSharedScene(hash)) return;
  history.replaceState(null, '', location.pathname + location.search);
  await sceneFile.loadHash(hash);
}

function addPressPointViews(remote: RemoteScene): void {
  const press = remote.pressPoints;
  if (!press || !view) return;
  const shape = remote.info.pressPointShape;
  // One read per state message serves every press point view (the replayed ones in a replay).
  let cached: { state: unknown; states: readonly PressPointState[] } | undefined;
  const states = () => {
    const state = remote.state;
    if (cached?.state !== state || !cached) cached = { state, states: press.drawn() };
    return cached.states;
  };
  for (const p of press.list()) {
    view.addPressPointView(
      () => states()[p.index - 1] ?? p,
      shape,
      // A replay shows recorded press points: clicking one must not release the live one.
      () => {
        if (!remote.replay.active) removePressPoint(p.index);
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
  quickBar.refresh();
}

/**
 * The simulation stopped after an error (`sceneId`: the scene it ran, when the worker said). The
 * error goes to the console for bug reports; the panels are disabled, but keep their values and
 * the builder its description and undo history, and "Restart simulation" starts a new worker
 * (#126).
 */
function failPhysics(what: string, error: unknown, sceneId?: number): void {
  console.error(`StickPhysics: ${what}`, error);
  if (failed) return;
  failed = true;
  restarting = false;
  const running = client.scene;
  const failedId = sceneId ?? running?.id;
  recovery.failed(
    failedId,
    running && running.id === failedId ? running.build?.phase : undefined,
    running ? performance.now() / 1000 - sceneBuiltAt : 0,
  );
  carried = {
    timeScale: sim?.timeScale ?? carried?.timeScale ?? 1,
    pokeTool: triggers.pokeToolOn || (carried?.pokeTool ?? false),
  };
  sim = undefined;
  // Nothing steps any more (as before #106, when stopping the frame loop's stepping did it).
  worker.terminate();
  client.dispose();
  simControls.disable();
  replayControls.disable();
  sceneControls.disable();
  stickPanel.disable();
  builder.disable();
  triggers.disable();
  towerKeys.disable();
  sceneFile.disable();
  pressLayout.disable();
  hook.physics = 'error';
  const sentence = what.charAt(0).toUpperCase() + what.slice(1);
  controls.disablePhysics();
  // The heading says it stopped; the message says why, when that tells the user more.
  recoveryPanel.show(
    what === 'the simulation stopped after an error'
      ? 'An error stopped it. The details are in the browser console.'
      : `${sentence}. The details are in the browser console.`,
  );
}

function simHook(remote: RemoteScene): SimTestHook {
  const controller = remote.controller;
  return {
    get synced() {
      return client.synced;
    },
    get time() {
      return controller.time;
    },
    get frameCount() {
      return controller.frameCount;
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
      return remote.state?.stats.bodyCount ?? 0;
    },
    get contactCount() {
      return remote.state?.stats.contactCount;
    },
    get kineticEnergy() {
      return remote.state?.stats.kineticEnergy ?? 0;
    },
    get gravitySI() {
      return remote.gravitySI;
    },
    get surface() {
      return remote.surface;
    },
    get groundFriction() {
      return remote.groundFriction;
    },
    get stick() {
      // An empty builder scene has no sticks (#65): the segment count the applied definition
      // would get.
      return { ...remote.stickDefinition, segmentCount: remote.info.segmentCount };
    },
    get bodies() {
      return remote.bodies();
    },
    get preset() {
      return remote.preset;
    },
    get pressPoints() {
      return (remote.pressPoints?.list() ?? []).map((p) => ({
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
      return remote.pressPoints?.rampComplete ?? true;
    },
    get sticks() {
      return remote.sticks.map((s) => ({
        name: s.name,
        elasticEnergy: s.stick.elasticEnergy(),
        maxStressRatio: s.stick.maxStressRatio(),
      }));
    },
    get weavePhase() {
      return remote.weave?.phase;
    },
    get frozen() {
      return controller.frozen;
    },
    get preparing() {
      return controller.preparing;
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
