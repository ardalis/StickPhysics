// Freezing a settled scene (#131): `SimController.freeze` stops every step, so the armed woven
// bomb keeps its pose and stored energy bit for bit until something thaws it; Step and Reset
// thaw; `fastForward` (the hidden Settle) steps regardless of play state. Headless,
// deterministic stepping (see the `physics-testing` skill).
import { afterEach, describe, expect, it } from 'vitest';
import { DemoScene } from './demo-scene';
import { decodeSettledState, settledStateKey } from './settled-states';
import { BAKED_SETTLED_STATES } from './settled-states.data';
import { SimController } from './sim-controller';

const cleanup: { dispose(): void }[] = [];
afterEach(() => {
  for (const item of cleanup.splice(0).reverse()) item.dispose();
});

/** Display frames the frozen bomb is advanced through. */
const FROZEN_TICKS = 120;

/** The armed woven bomb (from its shipped state) and a playing controller on it. */
function armedBomb() {
  const scene = new DemoScene({ preset: 'basket-weave' });
  cleanup.push(scene);
  const stored = BAKED_SETTLED_STATES.find((s) => s.key === settledStateKey(scene))!;
  const { world, settler } = decodeSettledState(stored);
  expect(scene.world.restoreSerializedState(world)).toBe(true);
  scene.weave!.restore(settler);
  const controller = new SimController(scene.world, {
    elasticEnergySource: () => scene.weave!.weave.elasticEnergy(),
  });
  cleanup.push(controller);
  return { scene, controller };
}

/** Every segment's pose, in body order. */
function poses(scene: DemoScene): number[] {
  return scene.bodies.flatMap(({ body }) => {
    const p = body.position();
    const q = body.rotation();
    return [p.x, p.y, p.z, q.x, q.y, q.z, q.w];
  });
}

describe('SimController.freeze', () => {
  it('runs no step while frozen: poses and stored energy stay bit-identical', () => {
    const { scene, controller } = armedBomb();
    const frame = scene.world.frameCount;
    const energy = controller.elasticEnergySource!();
    const before = poses(scene);
    controller.freeze();
    expect(controller.frozen).toBe(true);
    for (let i = 0; i < FROZEN_TICKS; i++) {
      controller.advance(1 / 60);
      expect(poses(scene)).toEqual(before);
    }
    expect(scene.world.frameCount).toBe(frame);
    // Reported as idle: nothing to interpolate, no speed.
    expect(controller.interpolationAlpha).toBeUndefined();
    expect(controller.simSpeed).toBe(0);
    expect(controller.stats().isBehind).toBe(false);
    expect(controller.posesMoving).toBe(false);
    // Thawed, it is exactly the state that froze: no energy lost or added.
    controller.thaw();
    expect(controller.frozen).toBe(false);
    expect(controller.elasticEnergySource!()).toBe(energy);
    expect(poses(scene)).toEqual(before);
    controller.advance(1 / 60);
    expect(scene.world.frameCount).toBe(frame + 4);
  });

  it('continues after a thaw exactly as if it had never frozen', () => {
    const a = armedBomb();
    const b = armedBomb();
    b.controller.freeze();
    for (let i = 0; i < FROZEN_TICKS; i++) b.controller.advance(1 / 60);
    b.controller.thaw();
    for (let i = 0; i < 10; i++) {
      a.controller.advance(1 / 60);
      b.controller.advance(1 / 60);
    }
    expect(poses(b.scene)).toEqual(poses(a.scene));
  });

  it('stays frozen across play and pause', () => {
    const { scene, controller } = armedBomb();
    const frame = scene.world.frameCount;
    controller.freeze();
    controller.pause();
    controller.play();
    controller.advance(0.1);
    expect(controller.frozen).toBe(true);
    expect(scene.world.frameCount).toBe(frame);
  });

  it('is thawed by Step and by Reset', () => {
    const { scene, controller } = armedBomb();
    const frame = scene.world.frameCount;
    controller.pause();
    controller.freeze();
    expect(controller.stepOnce()).toBe(true);
    expect(controller.frozen).toBe(false);
    expect(scene.world.frameCount).toBe(frame + 1);

    controller.saveState();
    controller.freeze();
    let frozenInListener: boolean | undefined;
    controller.onReset(() => (frozenInListener = controller.frozen));
    expect(controller.reset()).toBe('saved');
    expect(frozenInListener).toBe(false);
    expect(controller.frozen).toBe(false);
  });
});

describe('SimController.fastForward', () => {
  it('steps whole frames while paused until done, and thaws', () => {
    const { scene, controller } = armedBomb();
    const frame = scene.world.frameCount;
    controller.pause();
    controller.freeze();
    let clock = 0;
    const frames = controller.fastForward(
      () => scene.world.frameCount >= frame + 7,
      1,
      () => clock,
    );
    expect(frames).toBe(7);
    expect(scene.world.frameCount).toBe(frame + 7);
    expect(controller.frozen).toBe(false);
    expect(controller.playing).toBe(false);
    // Out of wall time: stops after the frame that used it up.
    const more = controller.fastForward(
      () => false,
      0.5,
      () => (clock += 0.2),
    );
    expect(more).toBe(3); // the clock reads 0.2, 0.4, 0.6, 0.8: 0.6 s gone after the third
  });
});
