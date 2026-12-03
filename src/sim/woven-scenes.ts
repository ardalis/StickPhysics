/**
 * Woven scene descriptions (#14, story #3): a {@link SceneDescription} with crossings, which
 * `DemoScene` builds as a weave and the builder's Settle loads.
 *
 * The app's woven bomb preset is #15's (`'basket-weave'`, `DemoScene`; the Arrowhead, #121, the X-Wing,
 * #122, and the 4-stick bomb, #120, are the other built-in bombs and have no description here), built from
 * the same {@link basketWeave} layout and loaded live by `WeaveLoader`. It comes to rest within
 * 1.2–4.1 s under ±0.1 mm or 1e-9 changes to the layout (#84; before ADR 001's Baumgarte
 * amendment, from 1.5 s to never: `docs/plans/2026-11-30-issue-084-woven-settling.md`), and with
 * jumbo sticks, on 7 segments and a 64.3 mm spacing, within 1.0 s (#99; before, never).
 *
 * Sim units (cm, rad), like the rest of the description.
 */
import {
  SCENE_DESCRIPTION_VERSION,
  minimumHeight,
  type SceneDescription,
} from './scene-description';
import type { StickDefinition } from './stick-definition';
import { basketWeave, wovenBombSpacing } from './weave';

/**
 * {@link basketWeave}'s `count` × `count` layout for `definition` sticks at the woven bomb's
 * spacing ({@link wovenBombSpacing}: three segment lengths at the segment count the stick gets in a
 * weave, fewer than its default for a stick wider than its segments, #99; so each crossing lands
 * on the middle of a segment of both sticks, ADR 004) as a woven description, every stick held: rows `stick-1` …
 * `stick-<count>` along x, then the columns. For `count` 3 it is the layout #15's woven bomb
 * builds (#13's `BASKET_WEAVE` for the standard stick).
 */
export function basketWeaveDescription(definition: StickDefinition, count = 3): SceneDescription {
  const design = basketWeave('basket', count, wovenBombSpacing(definition));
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
