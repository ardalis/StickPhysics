/**
 * Builder scenes (`DemoScene`'s `'builder'` preset) shared by tests and benchmarks. Pure data (no
 * Jolt). Sim units (cm, rad).
 */
import type { BendPoint } from '../bend-profile';
import {
  EMPTY_SCENE,
  addStick,
  minimumHeight,
  updateStick,
  type SceneDescription,
  type StickPose,
} from '../scene-description';
import { STICK_PRESETS } from '../stick-definition';
import { mapStickToSim } from '../stick-mapping';

const standard = STICK_PRESETS.standard;
const params = mapStickToSim(standard);
const HALF = params.length / 2;

/** Two crossed standard sticks: one on the ground along x, one released 2 cm above it along z. */
export function crossedSticks(): SceneDescription {
  let d = addStick(EMPTY_SCENE, standard).scene;
  d = addStick(d, standard, { x: 0, z: 0, height: 2, yaw: Math.PI / 2, tilt: 0 }).scene;
  return updateStick(updateStick(d, 'stick-1', { held: false }), 'stick-2', { held: false });
}

/** One standard stick, held bent into an arc whose centre is raised `sag` cm, 1 cm off the ground. */
export function heldBentStick(sag = 0.4): SceneDescription {
  const bend: BendPoint[] = [
    { at: -HALF, offset: 0 },
    { at: 0, offset: sag },
    { at: HALF, offset: 0 },
  ];
  const pose: StickPose = {
    x: 0,
    z: 0,
    height: minimumHeight(standard, 0.1, bend) + 1,
    yaw: 0.4,
    tilt: 0.1,
    bend,
  };
  return addStick(EMPTY_SCENE, standard, pose).scene;
}

/**
 * A 3 × 3 basket weave (as `weave.ts`'s `BASKET_WEAVE`: crossings three segment lengths apart, so
 * on segment centres) described the way a user would in the builder: six held sticks, each with
 * an over/under bend point at every crossing. Where a row and a column cross, the upper one is
 * offset up and the lower one down by half the stick thickness plus a clearance, so the sticks
 * start touching nowhere.
 */
export function builderBasketWeave(): SceneDescription {
  const spacing = 3 * params.segmentLength;
  const offsets = [-spacing, 0, spacing];
  const thickness = 2 * params.segmentHalfExtents.y;
  const a = thickness / 2 + 0.01; // 0.1 mm clearance either side
  const rowOver = (i: number, j: number) => (i + j) % 2 === 0;
  const sticks: { pose: Omit<StickPose, 'height'> }[] = [];
  offsets.forEach((z, i) =>
    sticks.push({
      pose: {
        x: 0,
        z,
        yaw: 0,
        tilt: 0,
        bend: offsets.map((x, j) => ({ at: x, offset: rowOver(i, j) ? a : -a })),
      },
    }),
  );
  // A column turned by +90° runs along −z, so a row at z lies at s = −z along it.
  offsets.forEach((x, j) =>
    sticks.push({
      pose: {
        x,
        z: 0,
        yaw: Math.PI / 2,
        tilt: 0,
        bend: offsets.map((z, i) => ({ at: -z, offset: rowOver(i, j) ? -a : a })),
      },
    }),
  );
  // One reference height for all, so the crossings line up: the lowest stick just clears the ground.
  const height = Math.max(...sticks.map((s) => minimumHeight(standard, 0, s.pose.bend))) + 0.01;
  let d = EMPTY_SCENE;
  for (const s of sticks) d = addStick(d, standard, { ...s.pose, height }).scene;
  return d;
}
