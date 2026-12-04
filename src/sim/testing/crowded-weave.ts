/**
 * The builder layout from #119: five held standard sticks, woven. Sticks 1–4 lie where Add stick
 * puts them (along x, 2 cm apart in z); stick 5 is turned 90° and moved to (4, 4) cm, so it
 * crosses all four. Turning stick 4 by 24–29° makes it cross stick 3 at a shallow angle within
 * about 1 cm of where sticks 3 and 4 each cross stick 5, in a cycle (3 over 5, 5 over 4, 4 over
 * 3): no flat-ish bend weaves that, and before #119 the weave planner diverged and built the
 * sticks at an infinite height.
 *
 * Pure data (no Jolt), so unit and e2e tests share it. Sim units (cm, rad).
 */
import { syncCrossings, weaveScene } from '../scene-crossings';
import { EMPTY_SCENE, addStick, updateStick, type SceneDescription } from '../scene-description';
import { STICK_PRESETS } from '../stick-definition';

/** The stick that is turned. */
export const CROWDED_TURNED_STICK = 'stick-4';

/** The woven layout with stick 4 still along x (yaw 0): it builds. */
export function crowdedWeave(): SceneDescription {
  let scene: SceneDescription = EMPTY_SCENE;
  for (let i = 0; i < 5; i++) scene = addStick(scene, STICK_PRESETS.standard).scene;
  scene = updateStick(scene, 'stick-5', { pose: { x: 4, z: 4, yaw: Math.PI / 2 } });
  return weaveScene(scene);
}

/**
 * {@link crowdedWeave} with stick 4 turned to `yawDegrees`, its crossings kept in step as the
 * builder keeps them (a new crossing gets the default order).
 */
export function crowdedWeaveTurned(yawDegrees: number): SceneDescription {
  const start = crowdedWeave();
  const turned = updateStick(start, CROWDED_TURNED_STICK, {
    pose: { yaw: (yawDegrees * Math.PI) / 180 },
  });
  return syncCrossings(turned, start.crossings);
}

/**
 * {@link crowdedWeave} with stick 4 moved 3 cm along +x, so the column (stick 5) still crosses it
 * after passing the other rows' ends (x ≈ 5.7 cm): the scene stays woven, and from x = 5.7 to
 * about 6.15 cm the column's side lies on the ends of sticks 1–3 without crossing them, the band
 * `planWeave` refuses (#149, #166). Stick 5 at x = 4 cm (where it starts) and 6.5 cm plans.
 */
export function tBandWeave(): SceneDescription {
  return syncCrossings(updateStick(crowdedWeave(), CROWDED_TURNED_STICK, { pose: { x: 3 } }));
}

/** The stick {@link tBandWeave} moves through the band. */
export const T_BAND_STICK = 'stick-5';
