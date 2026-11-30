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
  - camera movement: OrbitControls' `change` event (pointer, wheel, keys, damping, +/− zoom)
  - canvas resize (ResizeObserver) and WebGL context restore
- **Sim state** is not owned by the scene, so `main.ts` requests a render when the simulated
  frame (`world.frameCount`) or the press point state (`pressPoints.version`) differs from what
  was last drawn, and on every `SimController.onReset` (a restore can return to the same frame
  number with different poses). This covers play, Step, Reset, Settle, and press point removal.
- Pure bookkeeping (`RenderGate`: dirty flag + "what was last drawn" key) lives in
  `src/render/render-gate.ts` with no Three.js, so Vitest covers it.
- The `requestAnimationFrame` loop keeps running: the sim, overlay and damping need it, and a
  frame that draws nothing costs microseconds.
- **Debug overlay**: the FPS row becomes the *render* rate: frames actually drawn per second of
  wall time, averaged over the meter window. It shows `idle` when nothing was drawn in the last
  window. `FpsMeter.record(dt, rendered)` counts all wall time but only drawn frames.
- **Test hook**: `window.__stickPhysics.render.frames` counts drawn frames, so e2e can check that
  a change while paused is drawn and that an idle page stops drawing, without reading pixels.

## Assumptions / scope

- The optional task (smaller shadow map and no MSAA on software WebGL) is **deferred** to a new
  issue: render on demand removes the idle cost; the software-renderer quality trade-off is a
  separate decision and needs its own measurement while playing.
- While playing, every simulated frame still draws (the guidance lists "the sim stepped" as a
  reason to draw). Skipping draws when every body is asleep would need a pose comparison; filed
  as a follow-up if measurements show it matters.
- The local Playwright worker cap is revisited with a measurement; e2e pages start **playing**,
  so they still draw every frame and the cap probably stays. Recorded below either way.

## Phase 1: Render gate and scene API

- [ ] `src/render/render-gate.ts`: `RenderGate` (`request()`, `noteSimState(key)`, `consume()`)
- [ ] `src/render/scene.ts`: `requestRender()`, dirty on every mutation listed above, `render()`
      returns whether it drew; `renderCount` for the test hook
- [ ] Doc comments that make the API obvious for #13 (tension colours via `setColor` redraw
      automatically; anything else visible calls `requestRender()`)

## Phase 2: App wiring

- [ ] `src/main.ts`: note the sim state key each frame, `onReset` → `requestRender()`,
      record drawn frames in the meter
- [ ] `src/app/fps-meter.ts`: `record(dt, rendered = true)`; rate counts drawn frames only
- [ ] `src/ui/debug-overlay.ts`: FPS row shows `idle` at 0
- [ ] `src/test-hook.ts`: `render: { frames }`

## Phase 3: Tests

- [ ] Unit (`src/render/render-gate.test.ts`): first frame draws, idle does not, request draws
      once, changed sim key draws, same key does not
- [ ] Unit (`src/app/fps-meter.test.ts`): undrawn frames count time but not frames; all idle → 0
- [ ] Unit (`src/ui/debug-overlay.test.ts`): 0 → `idle`
- [ ] E2E (`e2e/render-on-demand.spec.ts`): paused page goes idle (no draws over ~1 s); camera
      reset, surface change, builder selection and Step each draw while paused, then go idle
      again; existing overlay test accepts `idle` or a number

## Phase 4: Measurement

- [ ] CPU of an idle paused page, before and after (method and numbers below)
- [ ] E2E engine-ready time at 10 workers; revisit `playwright.config.ts` worker cap

## Phase 5: Independent review

- [ ] Separate agent reviews the full diff (correctness, stale-frame paths, tests, security,
      performance, accessibility)
- [ ] Address all significant findings; record any skipped with reasons

## Phase 6: Verification

- [ ] `npm run verify` passes
- [ ] `npm run test:e2e` passes
- [ ] Merge origin/main, re-verify, open PR with `Closes #44`; comment on #13 about the API
