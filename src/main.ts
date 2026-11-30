import { nowSeconds, startFrameDriver } from './app/frame-driver';
import { loadPhysics } from './physics-loader';
import { STICK_COLOR, createScene, type SceneHandle } from './render/scene';
import type { DemoScene, FixedStepLoop } from './sim';
import { installTestHook, type SimTestHook } from './test-hook';
import { GROUND_COLORS, bindControls } from './ui/controls';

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
  view?.render();
});

loadPhysics(hook)
  .then((sim) => {
    const demo = new sim.DemoScene({ surface: controls.surface, gravitySI: controls.gravitySI });
    const world = demo.world;
    const stepLoop = new sim.FixedStepLoop({
      step: () => world.step(),
      frameDt: world.frameDt,
      budgetSeconds: STEP_BUDGET_SECONDS,
      now: nowSeconds,
    });
    for (const s of demo.sticks) view?.addStickView(s.stick, s.stick.params, STICK_COLOR);
    scene = demo;
    loop = stepLoop;
    hook.sim = simHook(demo, stepLoop);
    controls.enablePhysics();
  })
  .catch((error: unknown) => failPhysics('the physics engine failed to start', error));

function failPhysics(what: string, error: unknown): void {
  console.error(`StickPhysics: ${what}`, error);
  hook.physics = 'error';
  controls.showError(`Sorry, ${what}. Reload the page to try again.`);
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
  };
}
