/**
 * Woven scene descriptions (#14, story #3): a {@link SceneDescription} with crossings, which
 * `DemoScene` builds as a weave and the builder's Settle loads.
 *
 * No stick bomb presets are shipped yet: the 3 × 3 basket weaves hold by friction once they
 * come to rest, but how long they take to come to rest is chaotic (from 1.5 s to never, under
 * ±0.1 mm or 1e-9 changes to the layout), so a preset could not be proven to load settled.
 * `docs/plans/2026-11-29-issue-14-bomb-presets.md` has the measurements; #84 tracks the cause.
 *
 * Sim units (cm, rad), like the rest of the description. No Jolt imports.
 */
import {
  SCENE_DESCRIPTION_VERSION,
  minimumHeight,
  type SceneCrossing,
  type SceneDescription,
  type SceneStickDescription,
} from './scene-description';
import type { StickDefinition } from './stick-definition';
import { mapStickToSim } from './stick-mapping';

/**
 * A 3 × 3 basket weave of `definition` sticks as a woven description: three rows along x
 * (`stick-1` … `stick-3`, −z to +z) and three columns along z (`stick-4` … `stick-6`, −x to +x),
 * crossing three segment lengths apart, so every crossing lands on the middle of a segment of
 * both sticks (ADR 004), over and under in a checkerboard; every stick held. For the standard
 * stick it is #13's `BASKET_WEAVE` (`weave.ts`).
 */
export function basketWeaveDescription(definition: StickDefinition, count = 3): SceneDescription {
  if (!Number.isInteger(count) || count < 2) {
    throw new RangeError(`basketWeaveDescription: count must be an integer ≥ 2, got ${count}`);
  }
  const spacing = 3 * mapStickToSim(definition).segmentLength;
  const offset = (i: number) => (i - (count - 1) / 2) * spacing;
  const height = minimumHeight(definition, 0);
  const stick = (n: number, x: number, z: number, yaw: number): SceneStickDescription =>
    Object.freeze({
      id: `stick-${n}`,
      definition,
      pose: Object.freeze({ x, z, height, yaw, tilt: 0 }),
      held: true,
    });
  const sticks: SceneStickDescription[] = [];
  for (let i = 0; i < count; i++) sticks.push(stick(i + 1, 0, offset(i), 0));
  for (let j = 0; j < count; j++) sticks.push(stick(count + j + 1, offset(j), 0, Math.PI / 2));
  const crossings: SceneCrossing[] = [];
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < count; j++) {
      const a = `stick-${i + 1}`;
      const b = `stick-${count + j + 1}`;
      crossings.push(Object.freeze({ a, b, over: (i + j) % 2 === 0 ? a : b }));
    }
  }
  return Object.freeze({
    version: SCENE_DESCRIPTION_VERSION,
    sticks: Object.freeze(sticks),
    crossings: Object.freeze(crossings),
  });
}
