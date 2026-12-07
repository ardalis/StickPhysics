/**
 * The scenes the app can build (`DemoScene`'s `preset` option). No imports, so the UI can list
 * them before the Jolt chunk loads.
 */
export type ScenePreset =
  | 'drop'
  | 'three-point-bend'
  | 'basket-weave'
  | 'arrowhead'
  | 'x-wing'
  | 'four-stick'
  | 'builder'
  | 'block-tower';

export const SCENE_PRESETS: Readonly<Record<ScenePreset, { readonly label: string }>> =
  Object.freeze({
    drop: Object.freeze({ label: 'Drop a stick' }),
    'three-point-bend': Object.freeze({ label: 'Three-point bend' }),
    'basket-weave': Object.freeze({ label: 'Woven bomb (3 × 3)' }),
    arrowhead: Object.freeze({ label: 'Arrowhead bomb (5 sticks)' }),
    'x-wing': Object.freeze({ label: 'X-Wing bomb (5 sticks)' }),
    'four-stick': Object.freeze({ label: '4-stick bomb' }),
    builder: Object.freeze({ label: 'Stick bomb builder' }),
    'block-tower': Object.freeze({ label: 'Block tower game (54 blocks)' }),
  });

export const DEFAULT_PRESET: ScenePreset = 'drop';

export function isScenePreset(value: string): value is ScenePreset {
  return Object.hasOwn(SCENE_PRESETS, value);
}

/** The built-in woven bombs: loaded by settling (`WeaveLoader`, #15), shipped settled (#131). */
export type WovenPreset = Extract<
  ScenePreset,
  'basket-weave' | 'arrowhead' | 'x-wing' | 'four-stick'
>;

export const WOVEN_PRESETS: readonly WovenPreset[] = Object.freeze([
  'basket-weave',
  'arrowhead',
  'x-wing',
  'four-stick',
]);

export function isWovenPreset(preset: ScenePreset): preset is WovenPreset {
  return (WOVEN_PRESETS as readonly ScenePreset[]).includes(preset);
}
