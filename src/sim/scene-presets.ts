/**
 * The scenes the app can build (`DemoScene`'s `preset` option). No imports, so the UI can list
 * them before the Jolt chunk loads.
 */
export type ScenePreset = 'drop' | 'three-point-bend' | 'basket-weave' | 'builder';

export const SCENE_PRESETS: Readonly<Record<ScenePreset, { readonly label: string }>> =
  Object.freeze({
    drop: Object.freeze({ label: 'Drop a stick' }),
    'three-point-bend': Object.freeze({ label: 'Three-point bend' }),
    'basket-weave': Object.freeze({ label: 'Woven bomb (3 × 3)' }),
    builder: Object.freeze({ label: 'Stick bomb builder' }),
  });

export const DEFAULT_PRESET: ScenePreset = 'drop';

export function isScenePreset(value: string): value is ScenePreset {
  return Object.hasOwn(SCENE_PRESETS, value);
}
