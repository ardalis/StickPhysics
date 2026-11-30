import { describe, expect, it } from 'vitest';
import { MAX_BEND_POINTS } from '../sim/bend-profile';
import { EMPTY_SCENE, MAX_SCENE_STICKS, addStick, restingPose } from '../sim/scene-description';
import { MAX_SCENE_FILE_CHARS, serializeSceneFile } from '../sim/scene-file';
import { STICK_PRESETS, mergeStickDefinition } from '../sim/stick-definition';
import {
  MAX_SHARE_HASH_CHARS,
  decodeShareHash,
  encodeShareHash,
  fromBase64Url,
  hasSharedScene,
  toBase64Url,
} from './share-link';

async function deflate(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * A full builder scene: the most sticks, each a different custom stick at an awkward pose, bent
 * through the most bend points (#47) at awkward offsets.
 */
function largestScene(): string {
  let scene = EMPTY_SCENE;
  for (let i = 0; i < MAX_SCENE_STICKS; i++) {
    const def = mergeStickDefinition({ lengthMm: 60 + i * 1.37, youngsModulusGPa: 8 + i / 7 });
    const pose = {
      ...restingPose(def, i * 2.123 - 40, i * -1.789 + 35, i * 0.1234),
      height: 1 + i / 3,
      bend: Array.from({ length: MAX_BEND_POINTS }, (_, k) => ({
        at: (k - 2.5) * 0.9137 + i * 0.0011,
        offset: (k % 2 ? 1 : -1) * (0.0123 + (i * k) / 7777),
      })),
    };
    scene = addStick(scene, def, pose).scene;
  }
  return serializeSceneFile(
    {
      preset: 'builder',
      stick: STICK_PRESETS.jumbo,
      settings: { surface: 'wood-floor', gravitySI: 9.81 },
      description: scene,
    },
    { compact: true },
  );
}

describe('share links', () => {
  it('round-trips text through the hash', async () => {
    const json = '{"format":"stick-physics-scene","note":"Grüße ✓"}';
    const encoded = await encodeShareHash(json);
    if (!encoded.ok) throw new Error(encoded.error);
    expect(encoded.hash).toMatch(/^#scene=[A-Za-z0-9_-]+$/);
    expect(hasSharedScene(encoded.hash)).toBe(true);
    expect(await decodeShareHash(encoded.hash)).toEqual({ ok: true, text: json });
  });

  it('fits the largest builder scene in a link', async () => {
    const encoded = await encodeShareHash(largestScene());
    expect(encoded.ok).toBe(true);
    // Measured 4 194 characters with every stick bent through six points: room to spare.
    if (encoded.ok) expect(encoded.hash.length).toBeLessThan(0.6 * MAX_SHARE_HASH_CHARS);
  });

  it('refuses to make a link longer than the limit', async () => {
    // Random-ish text barely compresses.
    let text = '';
    let seed = 1;
    for (let i = 0; i < 20_000; i++) {
      seed = (seed * 16807) % 2147483647;
      text += String.fromCharCode(33 + (seed % 90));
    }
    const encoded = await encodeShareHash(text);
    expect(encoded.ok).toBe(false);
    if (!encoded.ok) expect(encoded.error).toMatch(/too large to share as a link.*Export/);
  });

  it('reports a hash without a scene', async () => {
    expect(hasSharedScene('')).toBe(false);
    expect(hasSharedScene('#other=1')).toBe(false);
    expect(await decodeShareHash('#other=1')).toEqual({
      ok: false,
      error: 'The link has no shared scene.',
    });
  });

  it('reports a damaged link without throwing', async () => {
    const damaged = {
      ok: false,
      error: 'The share link is damaged or incomplete. Ask for the link again.',
    };
    expect(await decodeShareHash('#scene=not*base64')).toEqual(damaged);
    expect(await decodeShareHash('#scene=A')).toEqual(damaged);
    // Valid base64url, but not deflate data.
    expect(
      await decodeShareHash(`#scene=${toBase64Url(new Uint8Array([0xff, 0xfe, 0xfd]))}`),
    ).toEqual(damaged);
    // A link cut short.
    const encoded = await encodeShareHash(largestScene());
    if (!encoded.ok) throw new Error(encoded.error);
    const truncated = await decodeShareHash(encoded.hash.slice(0, encoded.hash.length / 2));
    expect(truncated.ok).toBe(false);
    // Deflate data that is not UTF-8 text.
    const binary = await deflate(new Uint8Array([0xc3, 0x28]));
    expect(await decodeShareHash(`#scene=${toBase64Url(binary)}`)).toEqual(damaged);
  });

  it('refuses an over-long hash and stops inflating a decompression bomb', async () => {
    expect(await decodeShareHash(`#scene=${'A'.repeat(MAX_SHARE_HASH_CHARS)}`)).toEqual({
      ok: false,
      error: 'The share link is too long to be a StickPhysics scene.',
    });
    // About 4 kB that inflate to 4 MB (deflate tops out near 1000:1).
    const bomb = await deflate(new Uint8Array(4 * 1024 * 1024));
    const hash = `#scene=${toBase64Url(bomb)}`;
    expect(hash.length).toBeLessThan(MAX_SHARE_HASH_CHARS);
    expect(await decodeShareHash(hash)).toEqual({
      ok: false,
      error: 'The shared scene is too large to load.',
    });
    // Right at the limit is still accepted.
    const atLimit = await deflate(new TextEncoder().encode(' '.repeat(MAX_SCENE_FILE_CHARS)));
    expect((await decodeShareHash(`#scene=${toBase64Url(atLimit)}`)).ok).toBe(true);
  });

  it('base64url round-trips every byte value', () => {
    const bytes = Uint8Array.from({ length: 256 * 3 + 1 }, (_, i) => i % 256);
    const text = toBase64Url(bytes);
    expect(text).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(fromBase64Url(text)).toEqual(bytes);
    expect(fromBase64Url('')).toEqual(new Uint8Array());
  });
});
