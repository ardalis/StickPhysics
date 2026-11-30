import { nowSeconds, startFrameDriver } from './app/frame-driver';
import { loadPhysics, type SimModule } from './physics-loader';
import { STICK_COLOR, createScene, type SceneHandle } from './render/scene';
import type { DemoScene, FixedStepLoop, ScenePreset } from './sim';
import { installTestHook, type SimTestHook } from './test-hook';
import { GROUND_COLORS, bindControls } from './ui/controls';
import { bindSceneControls } from './ui/scene-controls';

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

let sim: SimModule | undefined;
let scene: DemoScene | undefined;
let loop: FixedStepLoop | undefined;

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
const sceneControls = bindSceneControls({
  onPresetChange: (preset) => loadScene(preset),
  // Rebuilding the preset restores the pre-release state (the bend ramps in again). The general
  // reset in #11 can call loadScene too.
  onReset: () => loadScene(sceneControls.preset),
  onRemovePressPoint: (index) => removePressPoint(index),
});
view?.setGroundColor(GROUND_COLORS[controls.surface]);
if (view) {
  const v = view;
  hook.camera = {
    get position() {
      return v.cameraPose().position;
    },
    get target() {
      return v.cameraPose().target;
    },
  };
}

let sincePanelRefresh = 0;
startFrameDriver((dt) => {
  if (loop) {
    try {
      loop.advance(dt);
    } catch (error) {
      // Stop stepping (the error would repeat every frame) and report it once.
      loop = undefined;
      failPhysics('the simulation stopped after an error', error);
    }
  }
  sincePanelRefresh += dt;
  if (sincePanelRefresh >= PANEL_REFRESH_SECONDS) refreshPanel();
  view?.render();
});

loadPhysics(hook)
  .then((module) => {
    sim = module;
    loadScene(sceneControls.preset);
    controls.enablePhysics();
    sceneControls.enable();
  })
  .catch((error: unknown) => failPhysics('the physics engine failed to start', error));

/**
 * Builds (or rebuilds) the scene for `preset` with the current settings, replacing the running
 * one: a fresh world, loop and views. This is the reset path.
 */
function loadScene(preset: ScenePreset): void {
  if (!sim) return;
  try {
    const demo = new sim.DemoScene({
      preset,
      surface: controls.surface,
      gravitySI: controls.gravitySI,
    });
    const world = demo.world;
    const stepLoop = new sim.FixedStepLoop({
      step: () => world.step(),
      frameDt: world.frameDt,
      budgetSeconds: STEP_BUDGET_SECONDS,
      now: nowSeconds,
    });
    scene?.dispose();
    view?.clearViews();
    for (const s of demo.sticks) view?.addStickView(s.stick, s.stick.params, STICK_COLOR);
    const press = demo.pressPoints;
    if (press) {
      const shape = { radius: sim.PRESS_POINT_RADIUS, halfLength: sim.PRESS_POINT_HALF_LENGTH };
      // One list() per rendered frame serves every press point view.
      let cached: { frame: number; states: ReturnType<typeof press.list> } | undefined;
      const states = () => {
        if (cached?.frame !== world.frameCount) {
          cached = { frame: world.frameCount, states: press.list() };
        }
        return cached.states;
      };
      for (const p of press.list()) {
        view?.addPressPointView(
          () => states()[p.index - 1]!,
          shape,
          () => removePressPoint(p.index),
        );
      }
    }
    scene = demo;
    loop = stepLoop;
    hook.sim = simHook(demo, stepLoop);
    sceneControls.showPressPoints(press?.list());
  } catch (error) {
    loop = undefined;
    failPhysics('the scene could not be built', error);
  }
}

/** Releases that side of the stick (button, number key, or a click in the view). */
function removePressPoint(index: number): void {
  if (scene?.pressPoints?.removeIndex(index)) refreshPanel();
}

function refreshPanel(): void {
  sincePanelRefresh = 0;
  sceneControls.updatePressPoints(scene?.pressPoints?.list());
}

function failPhysics(what: string, error: unknown): void {
  console.error(`StickPhysics: ${what}`, error);
  hook.physics = 'error';
  controls.showError(`Sorry, ${what}. Reload the page to try again.`);
  sceneControls.disable();
}

function simHook(demo: DemoScene, stepLoop: FixedStepLoop): SimTestHook {
  return {
    get time() {
      return demo.world.time;
    },
    get frameCount() {
      return demo.world.frameCount;
    },
    get simSpeed() {
      return stepLoop.simSpeed;
    },
    get timeScale() {
      return stepLoop.timeScale;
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
        position: p.position,
        forceN: p.forceN,
        touching: p.touching,
        removed: p.removed,
      }));
    },
    get pressRampComplete() {
      return demo.pressPoints?.rampComplete ?? true;
    },
  };
}
