/**
 * Rendering quality per renderer (#57). On software WebGL (SwiftShader in headless Chromium,
 * Mesa's llvmpipe, machines without GPU acceleration) every playing frame drew an MSAA canvas
 * with a 2048² PCF shadow map. There the scene drops MSAA and halves the shadow map, which costs
 * about a quarter less CPU per frame (about 30 % more frames for the same cores in headless
 * Chromium); real GPUs keep the full settings. A software renderer this misses keeps the GPU
 * settings, i.e. the behaviour before #57.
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
 * Mesa's llvmpipe and softpipe, Windows' WARP ("Microsoft Basic Render Driver"), Mesa's generic
 * "Software Rasterizer", and macOS's "Apple Software Renderer".
 */
const SOFTWARE_RENDERER =
  /swiftshader|llvmpipe|softpipe|basic render driver|software rasterizer|apple software renderer/i;

/**
 * Software when the renderer string names a software rasteriser, or when the browser reported a
 * major performance caveat. The caveat wins over a GPU-looking name on purpose: the browser knows
 * better than a string (e.g. a blocklisted driver), and a wrong call costs only MSAA and shadow
 * resolution.
 */
export function classifyRenderer(info: RendererInfo): QualityTier {
  if (info.majorPerformanceCaveat) return 'software';
  return info.rendererName !== undefined && SOFTWARE_RENDERER.test(info.rendererName)
    ? 'software'
    : 'gpu';
}

/** The parts of a canvas a probe uses (an `HTMLCanvasElement` fits; tests pass fakes). */
export interface ProbeCanvas {
  getContext(type: 'webgl2', attributes?: WebGLContextAttributes): ProbeContext | null | undefined;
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
  // WebGL2 only: three.js needs it, so it is the context whose renderer matters. A probe needs
  // no depth, stencil or antialias buffers.
  const minimal = { ...attributes, antialias: false, depth: false, stencil: false };
  return canvas.getContext('webgl2', minimal) ?? undefined;
}

/** What Chromium and Safari report as `RENDERER` when they hide the real one. */
const MASKED_RENDERER = /^webkit webgl$/i;

function readAndRelease(gl: ProbeContext): string | undefined {
  try {
    // `RENDERER` first: Firefox already gives the real name there and warns that the debug
    // extension is deprecated. Chromium and Safari mask it, so ask the extension.
    const plain = gl.getParameter(gl.RENDERER);
    if (typeof plain === 'string' && !MASKED_RENDERER.test(plain)) return plain;
    const debug = gl.getExtension('WEBGL_debug_renderer_info') as DebugRendererInfo | null;
    const name = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : plain;
    return typeof name === 'string' ? name : undefined;
  } finally {
    (gl.getExtension('WEBGL_lose_context') as LoseContext | null)?.loseContext();
  }
}
