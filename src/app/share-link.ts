/**
 * Share links (#16): a configuration's JSON (`sim/scene-file.ts`), deflate-raw compressed and
 * base64url encoded, in the URL hash as `#scene=<data>`. The hash never reaches a server, so a
 * shared scene stays between the people who pass the link around.
 *
 * Uses only `CompressionStream`, `TextEncoder` and friends, which browsers and Node (≥ 22) both
 * have, so Vitest tests it headless. Decoding is untrusted input: it never throws, refuses an
 * over-long hash, and stops decompressing past {@link MAX_SCENE_FILE_CHARS} bytes, so a short
 * link cannot expand into a huge document. The text it returns still has to go through
 * `parseSceneFile`.
 */
import { MAX_SCENE_FILE_CHARS } from '../sim/scene-file';

/** The hash parameter holding the scene. */
export const SHARE_HASH_KEY = 'scene';
/**
 * Longest share hash made or read, characters. Browsers take URLs far longer, but some chat
 * apps and link shorteners do not; a 40-stick scene of mixed sticks takes about a third of it.
 */
export const MAX_SHARE_HASH_CHARS = 8000;

export type EncodeResult =
  { readonly ok: true; readonly hash: string } | { readonly ok: false; readonly error: string };

export type DecodeResult =
  { readonly ok: true; readonly text: string } | { readonly ok: false; readonly error: string };

const FORMAT = 'deflate-raw';

/** `#scene=<data>` for `json`, or why it cannot be shared as a link. */
export async function encodeShareHash(json: string): Promise<EncodeResult> {
  let compressed: Uint8Array | undefined;
  try {
    compressed = await collect(
      new Blob([new TextEncoder().encode(json)])
        .stream()
        .pipeThrough(new CompressionStream(FORMAT)),
      Infinity,
    );
  } catch {
    return { ok: false, error: 'This browser could not compress the scene for a link.' };
  }
  const hash = `#${SHARE_HASH_KEY}=${toBase64Url(compressed!)}`;
  if (hash.length > MAX_SHARE_HASH_CHARS) {
    return {
      ok: false,
      error:
        `This scene is too large to share as a link (${hash.length} characters; at most ` +
        `${MAX_SHARE_HASH_CHARS}). Export it as a file instead.`,
    };
  }
  return { ok: true, hash };
}

/** Whether `hash` (e.g. `location.hash`) carries a shared scene. */
export function hasSharedScene(hash: string): boolean {
  return sceneParam(hash) !== undefined;
}

/**
 * The configuration text in a share hash. Never throws; returns an error for a hash with no
 * scene, a damaged or truncated link, or one that is too large.
 */
export async function decodeShareHash(hash: string): Promise<DecodeResult> {
  const damaged = {
    ok: false,
    error: 'The share link is damaged or incomplete. Ask for the link again.',
  } as const;
  try {
    if (hash.length > MAX_SHARE_HASH_CHARS) {
      return { ok: false, error: 'The share link is too long to be a StickPhysics scene.' };
    }
    const data = sceneParam(hash);
    if (data === undefined) return { ok: false, error: 'The link has no shared scene.' };
    const bytes = fromBase64Url(data);
    if (!bytes) return damaged;
    const inflated = await collect(
      new Blob([bytes]).stream().pipeThrough(new DecompressionStream(FORMAT)),
      MAX_SCENE_FILE_CHARS,
    );
    if (!inflated) {
      return { ok: false, error: 'The shared scene is too large to load.' };
    }
    return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(inflated) };
  } catch {
    // Corrupt deflate data rejects the stream read; bad UTF-8 throws in the decoder.
    return damaged;
  }
}

function sceneParam(hash: string): string | undefined {
  const params = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  return params.get(SHARE_HASH_KEY) ?? undefined;
}

/** Reads a byte stream into one array; undefined (and the stream cancelled) past `maxBytes`. */
async function collect(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array | undefined> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  // In chunks: String.fromCharCode with a very long argument list overflows the stack.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The bytes of a base64url string (padding optional), or undefined if it is not base64url. */
export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return undefined;
  const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}
