/**
 * Settled states (#131): the woven bomb's armed state, saved as plain data, so a later load of
 * the same bomb starts armed instead of settling again (4.1 s of sim time, about 10 s of wall
 * time in the browser). The worker keeps one per {@link settledStateKey} for the session, and
 * the built-in bombs (standard and jumbo sticks at the default surface and gravity) ship one,
 * baked by `npm run bake:settled` into `settled-states.data.ts` (see ADR 007).
 *
 * A state is Jolt's own byte layout (`PhysicsWorld.serializeState`) plus the loader's settler
 * state. It fits only the same Jolt build and a world built by the same code from the same
 * options: the key covers the options, `settled-states.test.ts` checks that every baked state
 * still matches a fresh settle, and a restore Jolt refuses falls back to settling.
 *
 * Headless; plain data in, plain data out.
 */
import { fourStickDefinition } from './four-stick-friction';
import type { SceneDescription } from './scene-description';
import type { SceneLoadOptions } from './scene-load';
import { isWovenPreset } from './scene-presets';
import type { SettlerState } from './scene-settler';
import type { StickDefinition } from './stick-definition';
import type { SerializedWorldState } from './world';

/** Bumps when the encoding or what a key covers changes; every old key then misses. */
export const SETTLED_STATE_FORMAT = 1;

/** A settled state as stored: the world's bytes in base64, its frame count, the settler's state. */
export interface StoredSettledState {
  readonly key: string;
  readonly frameCount: number;
  /** `SerializedWorldState.bytes`, base64. */
  readonly bytes: string;
  readonly settler: SettlerState;
}

/** What shapes a woven bomb's settle: everything in its load options but the stick's name. */
export interface SettledStateScene {
  readonly preset: NonNullable<SceneLoadOptions['preset']>;
  readonly stickDefinition: StickDefinition;
  readonly surface: NonNullable<SceneLoadOptions['surface']>;
  readonly gravitySI: number;
}

/**
 * The key a scene's settled state is stored under, or undefined for a scene that has none (only
 * the built-in woven bombs, `basket-weave`, `arrowhead`, `x-wing` and `four-stick`, load by
 * settling at build). The stick's name does not change the physics and is left out, so a custom
 * stick with a preset's values shares its state. For `four-stick` the stick is the one its sticks
 * are built as (`fourStickDefinition`).
 */
export function settledStateKey(scene: SettledStateScene): string | undefined {
  if (!isWovenPreset(scene.preset)) return undefined;
  // The name does not change the physics: a custom stick with a preset's values shares its state.
  // The 4-stick bomb's sticks grip harder than the scene's stick (#120): the key holds the μ they
  // are built with, so changing `FOUR_STICK_FRICTION_FACTOR` invalidates its shipped state.
  const stick: Record<string, unknown> = {
    ...(scene.preset === 'four-stick'
      ? fourStickDefinition(scene.stickDefinition)
      : scene.stickDefinition),
  };
  delete stick['name'];
  return stableStringify({
    format: SETTLED_STATE_FORMAT,
    preset: scene.preset,
    stick,
    surface: scene.surface,
    gravitySI: scene.gravitySI,
  });
}

/**
 * What shapes a builder scene's Settle (#136): the description, the scene's stick (its ground
 * friction is solved against it), surface, gravity and the user's friction settings, which the
 * builder settles under (unlike a woven bomb, which loads at each stick's own μ).
 */
export interface BuilderSettledStateScene {
  readonly description: SceneDescription;
  readonly stickDefinition: StickDefinition;
  readonly surface: NonNullable<SceneLoadOptions['surface']>;
  readonly gravitySI: number;
  /** The friction settings as plain data (the worker's `HostSettings['friction']`). */
  readonly friction: unknown;
}

/**
 * The key a builder scene's settled state is stored under (#136). As {@link settledStateKey},
 * the scene stick's name is left out; a description's own stick names are kept (a miss at worst).
 */
export function builderSettledStateKey(scene: BuilderSettledStateScene): string {
  const stick: Record<string, unknown> = { ...scene.stickDefinition };
  delete stick['name'];
  return stableStringify({
    format: SETTLED_STATE_FORMAT,
    preset: 'builder',
    description: scene.description,
    stick,
    surface: scene.surface,
    gravitySI: scene.gravitySI,
    friction: scene.friction,
  });
}

export function encodeSettledState(
  key: string,
  world: SerializedWorldState,
  settler: SettlerState,
): StoredSettledState {
  return { key, frameCount: world.frameCount, bytes: toBase64(world.bytes), settler };
}

export function decodeSettledState(stored: StoredSettledState): {
  readonly world: SerializedWorldState;
  readonly settler: SettlerState;
} {
  return {
    world: { frameCount: stored.frameCount, bytes: fromBase64(stored.bytes) },
    settler: stored.settler,
  };
}

/**
 * The worker's settled states: the baked ones, then every bomb armed this session (newest wins).
 * Bounded: a session that arms many different bombs keeps the latest {@link limit}.
 */
export class SettledStateCache {
  private readonly states = new Map<string, StoredSettledState>();

  constructor(
    baked: readonly StoredSettledState[] = [],
    readonly limit = 8,
  ) {
    for (const s of baked) this.states.set(s.key, s);
  }

  get(key: string): StoredSettledState | undefined {
    return this.states.get(key);
  }

  set(state: StoredSettledState): void {
    this.states.delete(state.key);
    this.states.set(state.key, state);
    while (this.states.size > this.limit) {
      const oldest = this.states.keys().next().value!;
      this.states.delete(oldest);
    }
  }

  /** Drops a state that no longer restores (another Jolt build, say). */
  delete(key: string): void {
    this.states.delete(key);
  }
}

/** JSON with object keys sorted, so equal values always give the same string. */
export function stableStringify(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((k) => [k, sortKeys((value as Record<string, unknown>)[k])]),
  );
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Base64 (RFC 4648, padded); here rather than `btoa`, which the headless sim's types lack. */
export function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += BASE64[(n >> 18) & 63]! + BASE64[(n >> 12) & 63]!;
    out += i + 1 < bytes.length ? BASE64[(n >> 6) & 63]! : '=';
    out += i + 2 < bytes.length ? BASE64[n & 63]! : '=';
  }
  return out;
}

export function fromBase64(base64: string): Uint8Array {
  const clean = base64.replace(/=+$/, '');
  if (!/^[A-Za-z0-9+/]*$/.test(clean) || clean.length % 4 === 1) {
    throw new RangeError('fromBase64: not base64');
  }
  const bytes = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c = [0, 1, 2, 3].map((k) => (i + k < clean.length ? BASE64.indexOf(clean[i + k]!) : 0));
    const n = (c[0]! << 18) | (c[1]! << 12) | (c[2]! << 6) | c[3]!;
    if (o < bytes.length) bytes[o++] = (n >> 16) & 255;
    if (o < bytes.length) bytes[o++] = (n >> 8) & 255;
    if (o < bytes.length) bytes[o++] = n & 255;
  }
  return bytes;
}
