# Issue #44: Render on demand

Issue: https://github.com/ardalis/StickPhysics/issues/44 (part of story #2; found in #39)

## Problem

`src/main.ts` calls `view.render()` on every `requestAnimationFrame`, even when the sim is paused
and the camera is still. With software WebGL (SwiftShader in headless Chromium, machines without
GPU acceleration) one page's idle redraws keep about 2 CPU cores busy (#39).

## Design

- **`SceneHandle.requestRender()`** is the one public way to say "something visible changed".
  The scene marks itself dirty and draws on the next frame. Calling it many times in a frame
  costs one draw.
- **`SceneHandle.render()` becomes "render if needed"**: every frame it updates the orbit
  controls (needed for damping), and draws only if dirty. It returns whether it drew.
- The scene marks itself dirty on every mutation it owns, so callers rarely need
  `requestRender()`:
  - `addBoxView`, `addStickView`, `addPressPointView`, `clearViews`
  - `StickViewHandle.setColor` (builder selection, and #13's tension colours)
  - `setGroundColor`, `resetView`
  - camera movement (pointer, wheel, keys, damping, +/− zoom): `render()` compares the camera
    with its pose at the last draw (see review finding 1 for why not OrbitControls' `change`)
  - canvas resize (ResizeObserver) and WebGL context restore
- **Sim state** is not owned by the scene, so `main.ts` requests a render when the simulated
  frame (`world.frameCount`) or the press point state (`pressPoints.version`) differs from what
  was last drawn, and on every `SimController.onReset` (a restore can return to the same frame
  number with different poses). This covers play, Step, Reset, Settle, and press point removal.
- Pure bookkeeping (`RenderGate`: dirty flag + "what was last drawn" key) lives in
  `src/render/render-gate.ts` with no Three.js, so Vitest covers it.
- The `requestAnimationFrame` loop keeps running: the sim, overlay and damping need it, and a
  frame that draws nothing costs microseconds.
- **Debug overlay**: the FPS row becomes the _render_ rate: frames actually drawn per second of
  wall time, averaged over the meter window. It shows `idle` when nothing was drawn in the last
  window. `FpsMeter.record(dt, rendered)` counts all wall time but only drawn frames.
- **Test hook**: `window.__stickPhysics.render.frames` counts drawn frames, so e2e can check that
  a change while paused is drawn and that an idle page stops drawing, without reading pixels.

## Assumptions / scope

- The optional task (smaller shadow map and no MSAA on software WebGL) is **deferred** to #57: render on demand removes the idle cost; the software-renderer quality trade-off is a
  separate decision and needs its own measurement while playing.
- While playing, every simulated frame still draws (the guidance lists "the sim stepped" as a
  reason to draw). Skipping draws when every body is asleep needs a sim-side "something moved"
  signal; filed as #58.
- The local Playwright worker cap is revisited with a measurement; e2e pages start **playing**,
  so they still draw every frame and the cap probably stays. Recorded below either way.

## Phase 1: Render gate and scene API

- [x] `src/render/render-gate.ts`: `RenderGate` (`request()`, `noteState(key)`, `consume()`)
- [x] `src/render/scene.ts`: `requestRender()`, dirty on every mutation listed above, `render()`
      returns whether it drew; `renderedFrames` for the test hook
- [x] Doc comments that make the API obvious for #13 (tension colours via `setColor` redraw
      automatically; anything else visible calls `requestRender()`)

## Phase 2: App wiring

- [x] `src/main.ts`: note the sim state key each frame, `onReset` → `requestRender()`,
      record drawn frames in the meter
- [x] `src/app/fps-meter.ts`: `record(dt, rendered = true)`; rate counts drawn frames only
- [x] `src/ui/debug-overlay.ts`: FPS row shows `idle` at 0
- [x] `src/test-hook.ts`: `render: { frames }`

## Phase 3: Tests

- [x] Unit (`src/render/render-gate.test.ts`): first frame draws, idle does not, request draws
      once, changed sim key draws, same key does not
- [x] Unit (`src/app/fps-meter.test.ts`): undrawn frames count time but not frames; all idle → 0
- [x] Unit (`src/ui/debug-overlay.test.ts`): 0 → `idle`
- [x] E2E (`e2e/render-on-demand.spec.ts`): paused page goes idle (no draws over 600 ms); camera
      reset, surface change, builder selection and Step each draw while paused, then go idle
      again; the overlay shows `idle` while paused (the existing overlay test, which runs while
      playing, still expects a number)

## Phase 4: Measurement

- [x] CPU of an idle paused page, before and after (method and numbers below)
- [x] E2E engine-ready time at 10 workers; revisit `playwright.config.ts` worker cap

## Measurements

Machine: 10 cores / 20 threads, Windows 11, headless Chromium from Playwright 1.65.1
(SwiftShader WebGL), production build served by `vite preview`, default 1280 × 720 viewport.

**CPU of an idle paused page.** A throwaway script (not committed) launched one browser with
`chromium.launchServer()`, opened the page, waited for the sim, clicked Pause, waited 3 s, then
summed kernel + user CPU time of the browser's whole process tree (`Win32_Process`) over ~11 s.

| Build               | Mode    |               CPU-seconds / wall-seconds | Cores used |
| ------------------- | ------- | ---------------------------------------: | ---------: |
| main (before)       | paused  | 106.8 / 12.0, 103.7 / 11.7, 117.0 / 11.6 |   8.9–10.1 |
| this branch (after) | paused  |    0.52 / 11.1, 0.31 / 11.0, 0.45 / 10.9 |  0.03–0.05 |
| this branch         | playing |                 63.5 / 15.0, 76.3 / 11.3 |    4.2–6.8 |

After pausing, the page drew no further frames (the hook's frame count stayed at 14–15, all
drawn while loading and before the pause). Playing is unchanged by design: every simulated frame
draws.

**E2E engine-ready time at 10 workers** (method from the #39 plan: a throwaway spec of 30 tests,
each timing `page.goto` until `physics === 'ready'`, `--workers=10`, two runs each):

| Build         |   Mean ready |    Max ready |
| ------------- | -----------: | -----------: |
| main (before) | 11.1, 10.1 s | 14.5, 17.6 s |
| this branch   |   2.0, 2.3 s |   4.2, 4.3 s |

The gain comes from the page no longer drawing while the engine loads (nothing changes then), so
SwiftShader no longer starves the WASM compile.

**Worker cap.** Full e2e suite on this branch: 26 passed in 28.3 s at 5 workers, 26.6 s at 10.
The demo scenes start playing, so tests still render most of the time and more workers barely
help. The local cap stays at one worker per 4 logical CPUs; the comment in `playwright.config.ts`
now records these numbers.

## Phase 5: Independent review

- [x] Separate agent reviews the full diff (correctness, stale-frame paths, tests, security,
      performance, accessibility)
- [x] Address all significant findings; record any skipped with reasons

Findings and what was done:

1. **Important: small camera moves at close zoom were never drawn.** OrbitControls fires
   `change` only past about 1 mm of movement. Fixed: `render()` compares the camera position,
   rotation and target with the last drawn pose (tolerance 1e-5 of the orbit distance, about
   0.01 px). Fixing it showed the opposite problem too: at `minDistance`, OrbitControls re-clamps
   the radius after a float round-trip and fires `change` every frame without moving, so the page
   never went idle. The `change` listener was removed. E2E: zoom fully in, pan with an arrow
   key, expect a draw, then idle.
2. **Important for #13: `setColor` redrew even with an unchanged colour.** A per-frame tension
   repaint would have kept the page drawing. Fixed: it is a no-op for the same colour.
3. **Minor: the camera e2e step did not cover damping.** Covered by the arrow-key pan in 1.
4. **Minor: wrong comment about when +/− zoom applies.** Rewritten.
5. **Minor: no paused rebuild path in e2e.** Added an Undo while paused to the builder test.
6. **Minor: overlay could show "0" for a rate below 0.5.** It now rounds first; 0 → `idle`.
   Unit test added.

- Nits: plan names fixed; the engine-timeout hint in `e2e/support/sim.ts` now says the 2 cores
  apply while a scene plays; the surface step picks a value other than the current one. The
  per-frame state key string was kept (negligible cost, simplest correct key).

## Phase 6: Verification

- [x] `npm run verify` passes (28 files, 374 unit tests, build)
- [x] `npm run test:e2e` passes (26 tests)
- [x] Merge origin/main, re-verify (417 unit, 29 e2e), open PR with `Closes #44`; comment on #13 about the API

## Phase 7: Merge #13 (stability, tension colours) from main

#13 merged while this PR was open. Its sticks carry per-vertex tension colours and a cyan
"moving" glow while the debug overlay is shown.

- [x] Merge origin/main; resolve `src/render/scene.ts` and `src/ui/debug-overlay.ts`
- [x] `setColor` now sets the colorizer's relaxed colour. It keeps change detection (no-op for the
      same colour) and requests a redraw rather than syncing at once. The next draw repaints.
- [x] Tension colours follow the segment poses, so the sim state key covers them. `colorize`
      runs only on draws.
- [x] The glow (`StickViewOptions.highlight`) can change without a sim step: hiding the overlay
      turns stability tracking off. `render()` reads each stick's highlight every frame (cheap)
      and redraws only when one changed.
- [x] E2E: on the three-point bend, Steps while paused bend the stick further (the stress ratio
      rises) and are drawn. Hiding the overlay while a stick glows as moving is drawn; without the
      highlight check, that test fails.
- [x] `npm run verify` and `npm run test:e2e` pass after the merge
