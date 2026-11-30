/**
 * Rendering quality per renderer (#57). On software WebGL (SwiftShader in headless Chromium,
 * Mesa's llvmpipe, machines without GPU acceleration) a playing page drew an MSAA canvas with a
 * 2048² PCF shadow map every frame and used about 6 CPU cores. There the scene drops MSAA and
 * halves the shadow map; real GPUs keep the full settings.
 *
 * No Three.js here, so Vitest covers the detection.
 */

export type QualityTier = 'gpu' | 'software';

export interface QualitySettings {
  /** MSAA on the canvas. Fixed when the WebGL context is created. */
  readonly antialias: boolean;
  /** Width and height of the sun's shadow map, texels. */
  readonly shadowMapSize: number;
}

/**
 * The shadow camera spans 0.8 m (see `scene.ts`). At 2048² a texel is 0.39 mm; at 1024² it is
 * 0.78 mm, so a 2 mm stick still covers 2–3 texels and casts a readable shadow. 512² (1.56 mm)
 * breaks thin shadows up.
 */
export const QUALITY_SETTINGS: Readonly<Record<QualityTier, QualitySettings>> = {
  gpu: { antialias: true, shadowMapSize: 2048 },
  software: { antialias: false, shadowMapSize: 1024 },
};

/** What a probe found out about the browser's WebGL renderer. */
export interface RendererInfo {
  /** The (unmasked, if the browser allows) renderer string; undefined without WebGL. */
  readonly rendererName: string | undefined;
  /**
   * True when the browser refused a context with `failIfMajorPerformanceCaveat: true` but gave
   * one without it: its own signal that rendering is software or otherwise very slow.
   */
  readonly majorPerformanceCaveat: boolean;
}

/**
 * Software rasterisers by renderer string: SwiftShader (Chromium's fallback, also behind ANGLE),
 * Mesa's llvmpipe and softpipe, Windows' WARP ("Microsoft Basic Render Driver"), and Mesa's
 * generic "Software Rasterizer".
 */
const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|basic render driver|software rasterizer/i;

export function classifyRenderer(info: RendererInfo): QualityTier {
  if (info.majorPerformanceCaveat) return 'software';
  return info.rendererName !== undefined && SOFTWARE_RENDERER.test(info.rendererName)
    ? 'software'
    : 'gpu';
}

/** The parts of a canvas a probe uses (an `HTMLCanvasElement` fits; tests pass fakes). */
export interface ProbeCanvas {
  getContext(
    type: 'webgl2' | 'webgl',
    attributes?: WebGLContextAttributes,
  ): ProbeContext | null | undefined;
}

/** The parts of a WebGL context a probe uses. */
export interface ProbeContext {
  readonly RENDERER: number;
  getExtension(name: string): unknown;
  getParameter(name: number): unknown;
}

interface DebugRendererInfo {
  readonly UNMASKED_RENDERER_WEBGL: number;
}
interface LoseContext {
  loseContext(): void;
}

/**
 * Probes the renderer with throwaway canvases (from `createCanvas`), so the scene's own context
 * can be created with the right `antialias`, which cannot change afterwards. Each probe context
 * is freed at once (`WEBGL_lose_context`). Never throws: a browser without WebGL reports no
 * renderer and no caveat (tier `gpu`), and the scene's renderer reports the real error.
 */
export function probeRenderer(createCanvas: () => ProbeCanvas): RendererInfo {
  try {
    const strict = openContext(createCanvas(), { failIfMajorPerformanceCaveat: true });
    if (strict) return { rendererName: readAndRelease(strict), majorPerformanceCaveat: false };
    const relaxed = openContext(createCanvas(), {});
    if (!relaxed) return { rendererName: undefined, majorPerformanceCaveat: false };
    return { rendererName: readAndRelease(relaxed), majorPerformanceCaveat: true };
  } catch {
    return { rendererName: undefined, majorPerformanceCaveat: false };
  }
}

function openContext(canvas: ProbeCanvas, attributes: WebGLContextAttributes) {
  // WebGL2 first, as three.js uses; a probe needs no depth, stencil or antialias buffers.
  const minimal = { ...attributes, antialias: false, depth: false, stencil: false };
  return canvas.getContext('webgl2', minimal) ?? canvas.getContext('webgl', minimal) ?? undefined;
}

function readAndRelease(gl: ProbeContext): string | undefined {
  try {
    const debug = gl.getExtension('WEBGL_debug_renderer_info') as DebugRendererInfo | null;
    const name = gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    return typeof name === 'string' ? name : undefined;
  } finally {
    (gl.getExtension('WEBGL_lose_context') as LoseContext | null)?.loseContext();
  }
}
