/**
 * Preset stick bombs (#14, story #3): woven scene descriptions that hold by friction.
 *
 * Each preset is a {@link SceneDescription} with crossings (a woven scene), so the Scene
 * dropdown can build it settled (`DemoScene`) and the builder can load it to edit and save
 * (#16). Only layouts that `bomb-presets.test.ts` proves hold are here. Every one is a 3 × 3
 * basket weave: the classic diagonal 4- and 5-stick bombs relax to straight sticks in this
 * model (ADR 004), and the larger 4 × 4 basket weave holds only over the modulus of rupture
 * (standard sticks) or at the friction limit (jumbo); the plan for #14 has the measurements.
 *
 * Sim units (cm, rad), like the rest of the description. No Jolt imports, so the UI can use it
 * before the physics chunk loads.
 */
import {
  SCENE_DESCRIPTION_VERSION,
  minimumHeight,
  type SceneCrossing,
  type SceneDescription,
  type SceneStickDescription,
} from './scene-description';
import type { ScenePreset } from './scene-presets';
import { STICK_PRESETS, type StickDefinition } from './stick-definition';
import { mapStickToSim } from './stick-mapping';

/** The bomb scenes of the Scene dropdown (their labels are in `scene-presets.ts`). */
export type BombPreset = Extract<ScenePreset, 'basket-weave' | 'mini-basket-weave'>;

export interface BombPresetInfo {
  /** The bomb as a woven scene: held sticks, ready for Settle in the builder. */
  readonly description: SceneDescription;
}

/**
 * A 3 × 3 basket weave of `definition` sticks as a woven description: three rows along x
 * (`stick-1` … `stick-3`, −z to +z) and three columns along z (`stick-4` … `stick-6`, −x to +x),
 * crossing three segment lengths apart, so every crossing lands on the middle of a segment of
 * both sticks (ADR 004), over and under in a checkerboard. The same layout as `basketWeave`
 * (`weave.ts`) builds.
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

export const BOMB_PRESETS: Readonly<Record<BombPreset, BombPresetInfo>> = Object.freeze({
  /** #13's proven bomb (`BASKET_WEAVE`): ≈ 118 mJ stored, contacts ≤ 0.37 of μ. */
  'basket-weave': Object.freeze({
    description: basketWeaveDescription(STICK_PRESETS.standard),
  }),
  /** The same weave of mini sticks (27.9 mm spacing): ≈ 39 mJ, contacts ≤ 0.34 of μ. */
  'mini-basket-weave': Object.freeze({
    description: basketWeaveDescription(STICK_PRESETS.mini),
  }),
});

export function isBombPreset(value: string): value is BombPreset {
  return Object.hasOwn(BOMB_PRESETS, value);
}
