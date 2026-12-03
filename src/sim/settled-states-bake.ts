/**
 * Settles a built-in woven bomb headless and stores its armed state (#131): what
 * `npm run bake:settled` writes into `settled-states.data.ts`, and what `settled-states.test.ts`
 * compares the shipped states with. The state is taken on the frame the bomb arms, as the worker
 * caches one.
 *
 * Headless; slow (the whole settle: about 1000 frames, several seconds).
 */
import { DemoScene } from './demo-scene';
import type { WovenPreset } from './scene-presets';
import { encodeSettledState, settledStateKey, type StoredSettledState } from './settled-states';
import { STICK_PRESETS, type StickPresetId } from './stick-definition';

/** A built-in bomb whose armed state ships, at the default surface and gravity. */
export interface BakedBomb {
  readonly preset: WovenPreset;
  readonly stick: StickPresetId;
}

/**
 * The bombs whose armed states ship: the woven bomb with standard and jumbo sticks (#131), and the
 * Arrowhead with standard sticks (#121; jumbo and mini sticks do not make a working Arrowhead),
 * the X-Wing with standard sticks (#122), and the 4-stick bomb with standard sticks (#120).
 */
export const BAKED_BOMBS: readonly BakedBomb[] = Object.freeze([
  { preset: 'basket-weave', stick: 'standard' },
  { preset: 'basket-weave', stick: 'jumbo' },
  { preset: 'arrowhead', stick: 'standard' },
  { preset: 'x-wing', stick: 'standard' },
  { preset: 'four-stick', stick: 'standard' },
]);

/** The armed state of `bomb` at the default surface and gravity. */
export function bakeWovenBomb({ preset, stick }: BakedBomb): StoredSettledState {
  const scene = new DemoScene({ preset, stick: STICK_PRESETS[stick] });
  try {
    const loader = scene.weave!;
    while (loader.phase === 'loading') scene.world.step();
    if (loader.phase !== 'armed') {
      throw new Error(`bakeWovenBomb: the ${stick} ${preset} bomb did not arm (${loader.phase})`);
    }
    const key = settledStateKey(scene)!;
    return encodeSettledState(key, scene.world.serializeState(), loader.capture());
  } finally {
    scene.dispose();
  }
}
