/**
 * The scenes the app can build (`DemoScene`'s `preset` option). No imports, so the UI can list
 * them before the Jolt chunk loads.
 */
export type ScenePreset =
  | 'drop'
  | 'three-point-bend'
  | 'builder'
  /** Stick bombs (#14), built and settled from `bomb-presets.ts`. */
  | 'basket-weave'
  | 'mini-basket-weave';

export const SCENE_PRESETS: Readonly<Record<ScenePreset, { readonly label: string }>> =
  Object.freeze({
    drop: Object.freeze({ label: 'Drop a stick' }),
    'three-point-bend': Object.freeze({ label: 'Three-point bend' }),
    builder: Object.freeze({ label: 'Stick bomb builder' }),
    'basket-weave': Object.freeze({ label: 'Stick bomb: basket weave (6 sticks)' }),
    'mini-basket-weave': Object.freeze({ label: 'Stick bomb: mini basket weave (6 mini sticks)' }),
  });

export const DEFAULT_PRESET: ScenePreset = 'drop';

export function isScenePreset(value: string): value is ScenePreset {
  return Object.hasOwn(SCENE_PRESETS, value);
}
