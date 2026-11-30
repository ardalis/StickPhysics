/**
 * Woven scene descriptions (#14, story #3): a {@link SceneDescription} with crossings, which
 * `DemoScene` builds as a weave and the builder's Settle loads.
 *
 * The app's one stick bomb preset is #15's woven bomb (`'basket-weave'`, `DemoScene`), built from
 * the same {@link basketWeave} layout and loaded live by `WeaveLoader`. How long a basket weave
 * takes to come to rest is chaotic (from 1.5 s to never, under ±0.1 mm or 1e-9 changes to the
 * layout); `docs/plans/2026-11-29-issue-14-bomb-presets.md` has the measurements, and #84 tracks
 * the cause.
 *
 * Sim units (cm, rad), like the rest of the description.
 */
import {
  SCENE_DESCRIPTION_VERSION,
  minimumHeight,
  type SceneDescription,
} from './scene-description';
import type { StickDefinition } from './stick-definition';
import { mapStickToSim } from './stick-mapping';
import { basketWeave } from './weave';

/**
 * {@link basketWeave}'s `count` × `count` layout for `definition` sticks (crossings three segment
 * lengths apart, so each lands on the middle of a segment of both sticks, ADR 004) as a woven
 * description, every stick held: rows `stick-1` … `stick-<count>` along x, then the columns. For
 * the standard stick and `count` 3 it is #13's `BASKET_WEAVE`, as #15's woven bomb builds it.
 */
export function basketWeaveDescription(definition: StickDefinition, count = 3): SceneDescription {
  const design = basketWeave('basket', count, 3 * mapStickToSim(definition).segmentLength);
  const id = (i: number) => `stick-${i + 1}`;
  const height = minimumHeight(definition, 0);
  return Object.freeze({
    version: SCENE_DESCRIPTION_VERSION,
    sticks: Object.freeze(
      design.sticks.map((s, i) =>
        Object.freeze({
          id: id(i),
          definition,
          pose: Object.freeze({ x: s.center.x, z: s.center.z, height, yaw: s.heading, tilt: 0 }),
          held: true,
        }),
      ),
    ),
    crossings: Object.freeze(
      design.crossings.map((c) => Object.freeze({ a: id(c.a), b: id(c.b), over: id(c.over) })),
    ),
  });
}
