/**
 * Settles a woven bomb headless and stores its armed state (#131): what `npm run bake:settled`
 * writes into `settled-states.data.ts`, and what `settled-states.test.ts` compares the shipped
 * states with. The state is taken on the frame the bomb arms, as the worker caches one.
 *
 * Headless; slow (the whole settle: about 1000 frames, several seconds).
 */
import { DemoScene } from './demo-scene';
import { encodeSettledState, settledStateKey, type StoredSettledState } from './settled-states';
import { STICK_PRESETS, type StickPresetId } from './stick-definition';

/** The built-in bombs whose armed states ship: the woven bomb with these sticks, at defaults. */
export const BAKED_STICKS: readonly StickPresetId[] = ['standard', 'jumbo'];

/** The armed state of the woven bomb with `stick` sticks at the default surface and gravity. */
export function bakeWovenBomb(stick: StickPresetId): StoredSettledState {
  const scene = new DemoScene({ preset: 'basket-weave', stick: STICK_PRESETS[stick] });
  try {
    const loader = scene.weave!;
    while (loader.phase === 'loading') scene.world.step();
    if (loader.phase !== 'armed') {
      throw new Error(`bakeWovenBomb: the ${stick} woven bomb did not arm (${loader.phase})`);
    }
    const key = settledStateKey(scene)!;
    return encodeSettledState(key, scene.world.serializeState(), loader.capture());
  } finally {
    scene.dispose();
  }
}
