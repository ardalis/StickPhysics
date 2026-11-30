import { describe, expect, it } from 'vitest';
import {
  QUALITY_SETTINGS,
  classifyRenderer,
  probeRenderer,
  type ProbeCanvas,
  type ProbeContext,
} from './render-quality';

const gpu = (rendererName: string | undefined) =>
  classifyRenderer({ rendererName, majorPerformanceCaveat: false });

describe('classifyRenderer', () => {
  it.each([
    'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
    'Google SwiftShader',
    'llvmpipe (LLVM 15.0.7, 256 bits)',
    'Mesa softpipe',
    'ANGLE (Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'Software Rasterizer',
    'Apple Software Renderer',
  ])('treats %s as software', (name) => {
    expect(gpu(name)).toBe('software');
  });

  it.each([
    'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 (0x00002786) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)',
    'Mesa Intel(R) UHD Graphics 620 (KBL GT2)',
    'Adreno (TM) 740',
    'WebKit WebGL',
  ])('treats %s as a GPU', (name) => {
    expect(gpu(name)).toBe('gpu');
  });

  it('treats an unknown renderer as a GPU', () => {
    expect(gpu(undefined)).toBe('gpu');
  });

  it('treats a major performance caveat as software, whatever the renderer says', () => {
    expect(classifyRenderer({ rendererName: 'WebKit WebGL', majorPerformanceCaveat: true })).toBe(
      'software',
    );
    expect(classifyRenderer({ rendererName: undefined, majorPerformanceCaveat: true })).toBe(
      'software',
    );
  });
});

describe('QUALITY_SETTINGS', () => {
  it('keeps the GPU path at MSAA and 2048² shadows', () => {
    expect(QUALITY_SETTINGS.gpu).toEqual({ antialias: true, shadowMapSize: 2048 });
  });

  it('drops MSAA and halves the shadow map on software WebGL', () => {
    expect(QUALITY_SETTINGS.software).toEqual({ antialias: false, shadowMapSize: 1024 });
  });
});

const RENDERER = 0x1f01;
const UNMASKED_RENDERER_WEBGL = 0x9246;

interface FakeOptions {
  /** Refuse contexts asked for with `failIfMajorPerformanceCaveat`. */
  readonly caveat?: boolean;
  /** No WebGL at all. */
  readonly noWebGL?: boolean;
  /** No `WEBGL_debug_renderer_info` (the masked renderer string is what `RENDERER` gives). */
  readonly noDebugInfo?: boolean;
  readonly unmasked?: string;
  readonly masked?: string;
}

/** Fake canvases that record the contexts asked for and freed. */
function fakeBrowser(options: FakeOptions = {}) {
  const requests: { type: string; attributes: WebGLContextAttributes | undefined }[] = [];
  let lost = 0;
  const extensionsAsked: string[] = [];
  const context: ProbeContext = {
    RENDERER,
    getExtension(name) {
      extensionsAsked.push(name);
      if (name === 'WEBGL_debug_renderer_info')
        return options.noDebugInfo ? null : { UNMASKED_RENDERER_WEBGL };
      if (name === 'WEBGL_lose_context') return { loseContext: () => lost++ };
      return null;
    },
    getParameter(name) {
      if (name === UNMASKED_RENDERER_WEBGL) return options.unmasked ?? 'Unmasked GPU';
      if (name === RENDERER) return options.masked ?? 'WebKit WebGL';
      return null;
    },
  };
  const createCanvas = (): ProbeCanvas => ({
    getContext(type, attributes) {
      requests.push({ type, attributes });
      if (options.noWebGL) return null;
      if (options.caveat && attributes?.failIfMajorPerformanceCaveat) return null;
      return context;
    },
  });
  return { createCanvas, requests, extensionsAsked, lostContexts: () => lost };
}

describe('probeRenderer', () => {
  it('reads the unmasked renderer from a strict context and frees it', () => {
    const browser = fakeBrowser({ unmasked: 'Google SwiftShader' });
    expect(probeRenderer(browser.createCanvas)).toEqual({
      rendererName: 'Google SwiftShader',
      majorPerformanceCaveat: false,
    });
    expect(browser.requests).toHaveLength(1);
    expect(browser.requests[0]?.type).toBe('webgl2');
    expect(browser.requests[0]?.attributes?.failIfMajorPerformanceCaveat).toBe(true);
    expect(browser.lostContexts()).toBe(1);
  });

  it('uses an unmasked RENDERER without asking the debug extension (Firefox)', () => {
    const browser = fakeBrowser({ masked: 'llvmpipe (LLVM 15.0.7, 256 bits)' });
    expect(probeRenderer(browser.createCanvas).rendererName).toBe(
      'llvmpipe (LLVM 15.0.7, 256 bits)',
    );
    expect(browser.extensionsAsked).not.toContain('WEBGL_debug_renderer_info');
  });

  it('keeps the masked RENDERER without the debug extension', () => {
    const browser = fakeBrowser({ noDebugInfo: true });
    expect(probeRenderer(browser.createCanvas).rendererName).toBe('WebKit WebGL');
  });

  it('asks for WebGL2 only (what three.js uses)', () => {
    const browser = fakeBrowser({ noWebGL: true });
    probeRenderer(browser.createCanvas);
    expect(browser.requests.map((r) => r.type)).toEqual(['webgl2', 'webgl2']);
  });

  it('reports a caveat when only a context without failIfMajorPerformanceCaveat is given', () => {
    const browser = fakeBrowser({ caveat: true, unmasked: 'Some GPU' });
    const info = probeRenderer(browser.createCanvas);
    expect(info).toEqual({ rendererName: 'Some GPU', majorPerformanceCaveat: true });
    expect(classifyRenderer(info)).toBe('software');
    expect(browser.lostContexts()).toBe(1);
  });

  it('reports nothing (tier gpu) without WebGL, so the real renderer reports the error', () => {
    const browser = fakeBrowser({ noWebGL: true });
    const info = probeRenderer(browser.createCanvas);
    expect(info).toEqual({ rendererName: undefined, majorPerformanceCaveat: false });
    expect(classifyRenderer(info)).toBe('gpu');
  });

  it('never throws', () => {
    const throwing = (): ProbeCanvas => ({
      getContext() {
        throw new Error('blocked');
      },
    });
    expect(probeRenderer(throwing)).toEqual({
      rendererName: undefined,
      majorPerformanceCaveat: false,
    });
  });
});
