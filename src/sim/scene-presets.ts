/**
 * The scenes the app can build (`DemoScene`'s `preset` option). No imports, so the UI can list
 * them before the Jolt chunk loads.
 */
export type ScenePreset = 'drop' | 'three-point-bend';

export const SCENE_PRESETS: Readonly<Record<ScenePreset, { readonly label: string }>> =
  Object.freeze({
    drop: Object.freeze({ label: 'Drop a stick' }),
    'three-point-bend': Object.freeze({ label: 'Three-point bend' }),
  });

export const DEFAULT_PRESET: ScenePreset = 'drop';

export function isScenePreset(value: string): value is ScenePreset {
  return Object.hasOwn(SCENE_PRESETS, value);
}
