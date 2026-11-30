# Issue #57: Smaller shadow map and no MSAA on software WebGL

Issue: https://github.com/ardalis/StickPhysics/issues/57 (part of story #2; split out of #44)

## Problem

#44 made the scene render on demand, but while the simulation plays every simulated frame still
draws an MSAA canvas with a 2048² PCF shadow map. On software WebGL (SwiftShader in headless
Chromium, llvmpipe, machines without GPU acceleration) one playing page uses about 4–7 cores on a
20-thread machine (#44's measurement).

## Design

- **`src/render/render-quality.ts`** (no Three.js, unit-testable):
  - `classifyRenderer({ rendererName, majorPerformanceCaveat })` → `'gpu' | 'software'`.
    Software when the renderer string names a known software rasteriser (SwiftShader, llvmpipe,
    softpipe, Microsoft Basic Render Driver, "Software"), or when the browser refused a context
    with `failIfMajorPerformanceCaveat: true` but gave one without it.
  - `QUALITY_SETTINGS[tier]` → `{ antialias, shadowMapSize }`. GPU: MSAA on, 2048² (unchanged).
    Software: MSAA off, 1024².
  - `probeRenderer(createCanvas)`: `antialias` is fixed at context creation, so a throwaway
    canvas gets a WebGL2 context with `failIfMajorPerformanceCaveat: true`, reads
    `WEBGL_debug_renderer_info` → `UNMASKED_RENDERER_WEBGL` (falling back to `RENDERER`), and
    frees the context with `WEBGL_lose_context`. If that context is refused, a second probe
    without the flag tells "caveat" (software) from "no WebGL at all" (left to the real renderer
    to report, tier `gpu`).
- **`src/render/scene.ts`**: `createScene` probes first, then creates the renderer with the
  tier's `antialias` and shadow map size. `SceneHandle.quality` exposes the tier and renderer name.
- **Test hook**: `render.quality` (`'gpu' | 'software'`) and `render.renderer` (the string).

### Why 1024², not 512²

The shadow camera covers 0.8 m × 0.8 m. At 2048² a texel is 0.39 mm; at 1024² 0.78 mm, so a
2 mm thick stick still spans 2–3 texels (plus PCF's blur) and casts a readable shadow. At 512²
(1.56 mm/texel) a 2 mm edge-on stick covers about one texel and the shadow breaks up. Checked by
screenshot below.

## Assumptions / scope

- GPU path unchanged (same antialias and 2048² map).
- Pixel ratio is not changed: headless Chromium already runs at 1.
- Shadow type stays PCF (changing it is a look change, not in the issue).

## Phase 1: Detection and settings

- [x] `src/render/render-quality.ts`: `classifyRenderer`, `QUALITY_SETTINGS`, `probeRenderer`
- [x] Unit tests (`src/render/render-quality.test.ts`): SwiftShader / llvmpipe / softpipe /
      Basic Render Driver strings → software; real GPU strings (ANGLE D3D11 NVIDIA, Apple M-series,
      Mesa Intel) → gpu; caveat → software; unknown renderer and no caveat → gpu; settings per
      tier; `probeRenderer` against fake canvases (debug-info extension, fallback to `RENDERER`,
      caveat refusal, no WebGL, context freed)

## Phase 2: Scene and hook

- [x] `createScene` uses the probed tier for `antialias` and `shadow.mapSize`
- [x] `SceneHandle.quality`; `render.quality` and `render.renderer` in the test hook
- [x] E2E: headless Chromium (SwiftShader) reports `software`

## Phase 3: Measurement

- [x] CPU and FPS of a playing page in headless Chromium, before and after (method below)
- [x] Screenshot: thin sticks still cast readable shadows at 1024²

## Measurements

Machine: 10 cores / 20 threads, Windows 11, headless Chromium from Playwright 1.65.1
(`ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)`),
production build served by `vite preview`, 1280 × 720, the default demo scene playing.

Method (#44's, extended): a throwaway script (not committed) launched one browser with
`chromium.launchServer()`, opened the page, waited for the engine and 3 s more, then over ~11 s
summed kernel + user CPU time of the browser's whole process tree (`Win32_Process`) and read
`render.frames` and `sim.frameCount` from the test hook. Three runs each.

| Build                       |       Cores used | Drawn FPS        | Core-seconds per drawn frame |
| --------------------------- | ---------------: | ---------------- | ---------------------------: |
| main (MSAA, 2048²)          | 6.42, 6.47, 6.09 | 26.6, 21.0, 23.9 |                        ~0.26 |
| this branch (no MSAA 1024²) | 5.57, 5.78, 6.06 | 29.4, 31.4, 31.3 |                        ~0.19 |
| experiment: no MSAA, 512²   |       5.64, 5.05 | 31.9, 22.5       |                        ~0.20 |
| experiment: no shadows      |       5.54, 6.12 | 43.9, 48.7       |                        ~0.13 |

(The sim stepped at its fixed 240 Hz in every run.) SwiftShader is frame-bound here: the page
asks for a frame every display refresh and SwiftShader spends whatever cores it can get, so total
CPU barely moves and the gain shows as frame rate: about 30 % more drawn frames, 27 % less CPU per
frame. 512² buys nothing over 1024², so 1024² it is. Most of what is left is shading and shadow
filtering per pixel (no shadows: ~0.13 core-s per frame); cutting that further means changing
the look (shadow type or pixel count), which is out of scope.

**Thin-stick shadows.** Screenshots of the three-point bend (the stick held above the ground)
before and after: the 1024² shadow of the 2 mm stick is slightly softer at the edges but clearly
readable, including the bumps from the press points.

## Phase 4: Independent review

- [ ] Separate agent reviews the full diff (correctness, security, performance, accessibility)
- [ ] Address all significant findings; record any skipped with reasons

## Phase 5: Verification

- [ ] `npm run verify` and `npm run test:e2e` pass
- [ ] Merge origin/main, re-verify, open PR with `Closes #57`
