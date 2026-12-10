/**
 * #191: a Poke-tool click on a tower block moved nothing, because it pushed along the view ray
 * (down into the tower and across the block). Headless: the same single default poke, along the
 * raw ray and along the direction `towerPointerPushDirection` turns it to.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { DemoScene } from '../sim/demo-scene';
import {
  lengthVec3,
  normalizeVec3,
  scaleVec3,
  subVec3,
  vec3,
  type Quat,
  type Vec3,
} from '../sim/math';
import { pokeStick } from '../sim/poke';
import { stepFor } from '../sim/testing/helpers';
import { TOWER_HOME_CAMERA } from '../sim/tower-status';
import { impulseToSim } from '../sim/units';
import { towerPointerPushDirection } from './tower-poke';

const SLOW_TEST = { timeout: 120_000 };
/** The poke slider's default, 10 mN·s. */
const DEFAULT_POKE = impulseToSim(0.01);
/** The starting camera, cm. */
const CAMERA = vec3(
  TOWER_HOME_CAMERA.x * 100,
  TOWER_HOME_CAMERA.y * 100,
  TOWER_HOME_CAMERA.z * 100,
);
/**
 * How many times further the turned push must slide the block than the raw ray: measured ≈ 500×
 * (2.6 cm against 0.05 mm), so 10× leaves ample room for contact retunes.
 */
const TURNED_GAIN = 10;
/** A slide a player sees at the starting view's distance, cm: 5 mm. Measured ≈ 2.6 cm. */
const VISIBLE_SLIDE = 0.5;
/** A mid-tower middle block, loaded by the nine full levels above it. */
const TARGET = 'level-9/block-2';

const scenes: DemoScene[] = [];
afterEach(() => {
  for (const scene of scenes.splice(0)) scene.dispose();
});

/** How far (cm) one default poke at TARGET's centre, `turn`ed or not, moves it within 1 s. */
function oneClick(turn: (rotation: Quat, ray: Vec3) => Vec3): number {
  const scene = new DemoScene({ preset: 'block-tower' });
  scenes.push(scene);
  stepFor(scene.world, 0.5);
  const block = scene.sticks.find((s) => s.name === TARGET)!.stick;
  const centre = block.centerOfMass();
  const ray = normalizeVec3(subVec3(centre, CAMERA));
  pokeStick(block, centre, scaleVec3(turn(block.segments[0]!.rotation(), ray), DEFAULT_POKE));
  stepFor(scene.world, 1);
  return lengthVec3(subVec3(block.centerOfMass(), centre));
}

describe('a Poke-tool click on a tower block (#191)', () => {
  it(
    'slides it visibly once turned along the block, far beyond the raw view ray',
    SLOW_TEST,
    () => {
      // The bug: friction eats a push down into the tower and across the block.
      const raw = oneClick((_, ray) => ray);
      const turned = oneClick((rotation, ray) => towerPointerPushDirection(rotation, ray));
      expect(turned).toBeGreaterThan(VISIBLE_SLIDE);
      expect(turned).toBeGreaterThan(TURNED_GAIN * raw);
    },
  );
});
