/**
 * The checks {@link DemoScene} runs on its options before it touches Jolt, as a pure function
 * (ADR 006): the main thread validates a scene load synchronously, with the same messages, while
 * the scene itself is built in the physics worker. `DemoScene` throws these same errors, so the
 * two cannot drift apart.
 *
 * Headless; imports no Jolt-backed module, so the main bundle can use it.
 */
import { defaultPressLayout, pressLayoutErrors, type PressLayout } from './press-layout';
import { isSurfaceId, type SurfaceId } from './ground';
import { EMPTY_SCENE, sceneDescriptionErrors, type SceneDescription } from './scene-description';
import { DEFAULT_PRESET, isScenePreset, type ScenePreset } from './scene-presets';
import { DEFAULT_STICK, stickDefinitionToSI, type StickDefinition } from './stick-definition';

/** What a scene is built from (`DemoSceneOptions` without the world settings). */
export interface SceneLoadOptions {
  readonly preset?: ScenePreset;
  readonly stick?: StickDefinition;
  readonly surface?: SurfaceId;
  /** m/s² */
  readonly gravitySI?: number;
  readonly description?: SceneDescription;
  readonly pressLayout?: PressLayout | undefined;
}

/**
 * The message `new DemoScene(options)` would throw for invalid options, or undefined if they
 * pass every check it makes before building. Never throws.
 */
export function sceneLoadError(options: SceneLoadOptions): string | undefined {
  try {
    checkSceneLoad(options);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Throws a `RangeError` for anything {@link sceneLoadError} reports. */
export function checkSceneLoad(options: SceneLoadOptions): void {
  const preset = options.preset ?? DEFAULT_PRESET;
  if (!isScenePreset(preset)) throw new RangeError(`Unknown preset: ${preset}`);
  const stick = options.stick ?? DEFAULT_STICK;
  stickDefinitionToSI(stick); // validates
  if (options.gravitySI !== undefined) validGravity(options.gravitySI);
  if (options.surface !== undefined) validSurface(options.surface);
  if (preset === 'builder') validDescription(options.description ?? EMPTY_SCENE);
  if (preset === 'three-point-bend') validLayout(options.pressLayout, stick);
}

/** `value` if it is a gravity magnitude the scene accepts (finite, ≥ 0 m/s²); throws otherwise. */
export function validGravity(value: number): number {
  if (!(value >= 0) || !Number.isFinite(value)) {
    throw new RangeError(`gravity must be a finite number ≥ 0 m/s², got ${value}`);
  }
  return value;
}

/** `surface` if it is a known surface; throws otherwise. */
export function validSurface(surface: SurfaceId): SurfaceId {
  if (!isSurfaceId(surface)) throw new RangeError(`Unknown surface: ${String(surface)}`);
  return surface;
}

/** Throws for a description the builder scene cannot build (`sceneDescriptionErrors`). */
export function validDescription(description: SceneDescription): SceneDescription {
  const errors = sceneDescriptionErrors(description);
  if (errors.length > 0) throw new RangeError(`Invalid scene: ${errors.join('; ')}`);
  return description;
}

/** `layout` (or the default one for `def`) if it can bend the stick; throws otherwise. */
export function validLayout(layout: PressLayout | undefined, def: StickDefinition): PressLayout {
  if (!layout) return defaultPressLayout(def);
  const errors = pressLayoutErrors(layout, def);
  if (errors.length > 0) throw new RangeError(`Invalid press layout: ${errors.join('; ')}`);
  return layout;
}
