import { FpsMeter } from './app/fps-meter';
import { nowSeconds, startFrameDriver } from './app/frame-driver';
import { loadPhysics } from './physics-loader';
import { STICK_COLOR, createScene, type SceneHandle } from './render/scene';
import type { DemoScene, SimController } from './sim';
import { installTestHook, type SimTestHook } from './test-hook';
import { GROUND_COLORS, bindControls } from './ui/controls';
import { createDebugOverlay } from './ui/debug-overlay';
import { bindSimControls } from './ui/sim-controls';

/**
 * Wall-clock time the physics loop may spend stepping per display frame. Together with the
 * loop's step cap (24 frames = 0.1 s of sim time, `sim/loop.ts`), a scene too heavy for real
 * time runs slower than real time (ADR 001: ≈ 0.3× for a 5-stick bomb) rather than freezing
 * the page.
 */
const STEP_BUDGET_SECONDS = 0.025;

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

let scene: DemoScene | undefined;
let sim: SimController | undefined;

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
    if (sim) sim.countContacts = visible;
  },
);
const simControls = bindSimControls({
  overlay,
  onError: (error) => failPhysics('the simulation stopped after an error', error),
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
  };
}

startFrameDriver((dt) => {
  fps.record(dt);
  if (sim) {
    try {
      sim.advance(dt);
      overlay.update(dt, () => ({ stats: sim?.stats(), fps: fps.fps }));
    } catch (error) {
      // Stop stepping (the error would repeat every frame) and report it once.
      failPhysics('the simulation stopped after an error', error);
    }
  } else {
    overlay.update(dt, () => ({ stats: undefined, fps: fps.fps }));
  }
  view?.render();
});

loadPhysics(hook)
  .then((physics) => {
    const demo = new physics.DemoScene({
      surface: controls.surface,
      gravitySI: controls.gravitySI,
    });
    const controller = new physics.SimController(demo.world, {
      loop: { budgetSeconds: STEP_BUDGET_SECONDS, now: nowSeconds },
      countContacts: overlay.visible,
      elasticEnergySource: () => demo.sticks.reduce((sum, s) => sum + s.stick.elasticEnergy(), 0),
    });
    for (const s of demo.sticks) view?.addStickView(s.stick, s.stick.params, STICK_COLOR);
    scene = demo;
    sim = controller;
    hook.sim = simHook(demo, controller);
    controls.enablePhysics();
    simControls.attach(controller);
  })
  .catch((error: unknown) => failPhysics('the physics engine failed to start', error));

function failPhysics(what: string, error: unknown): void {
  console.error(`StickPhysics: ${what}`, error);
  sim = undefined;
  simControls.disable();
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
  };
}
