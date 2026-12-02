# Issue #150: a touch poke or gizmo drag lets the wheel, right-drag or arrow keys move the camera

Issue: https://github.com/ardalis/StickPhysics/issues/150 (task, ui; relates to #116, #124, #127,
story #4)

## Problem

Since #116 / #127 a **touch** poke or gizmo drag turns off only `controls.enableRotate`, so
OrbitControls keeps tracking the finger and a second finger can pinch. While that finger is held,
other devices still move the camera: the mouse wheel dollies, a right/modifier mouse drag pans, the
arrow keys pan (and Shift + arrows would rotate only if rotation were on). Separately, the `+`/`−`
zoom keys in `scene.ts` never check the controls, so they zoom during a mouse poke/gizmo drag too.

## Approach

Take the issue's first fix idea: during a touch press, turn off `enableZoom` and `enablePan` as
well as `enableRotate`. The pinch guard (`onFingerDown`, a capture listener on the canvas, which
runs before OrbitControls' own `pointerdown`) already ends the poke / gizmo drag when a second
finger lands; ending now restores all three flags, so OrbitControls' two-finger start
(`enableZoom === false && enablePan === false` → return) still sees them on and pinches.

Verified in three's OrbitControls: the wheel needs `enableZoom`; mouse pan needs `enablePan`, mouse
dolly `enableZoom`, mouse rotate `enableRotate`; `_handleKeyDown` pans only with `enablePan` and
rotates only with `enableRotate`.

The `+`/`−` keys get the same guard: they zoom only when `controls.enabled && controls.enableZoom`.

To keep the two places (poke in `scene.ts`, gizmo in `gizmo.ts`) in step, one small headless
helper holds and releases the camera for a press.

## Phase 1: the helper

- [x] `src/render/camera-hold.ts`: `holdCamera(controls, touch)` (mouse: `enabled = false`; touch:
      rotate, zoom and pan off, `enabled` stays on), `releaseCamera(controls)` (all back on), and
      `cameraZoomAllowed(controls)` for the zoom keys.
- [x] Unit tests `src/render/camera-hold.test.ts` (Vitest, plain objects).

## Phase 2: use it

- [x] `scene.ts`: `onPokeDown` / `endPoke` use the helper; `onZoomKey` ignores `+`/`−` unless
      `cameraZoomAllowed`.
- [x] `gizmo.ts`: `onDown` / `stop` use the helper; widen `GizmoContext.controls`; update the
      header comment.

## Phase 3: automated tests

- [x] e2e (`e2e/mobile.spec.ts`): with Poke on, a finger held on a stick, the mouse wheel, arrow
      keys and `+` leave the camera where it was; after the finger lifts, `+` zooms again.
- [x] e2e (`e2e/mobile.spec.ts`): same during a builder gizmo touch drag (wheel and arrow keys).
- [x] Existing pinch tests (#116, #127) still pass: the guard restores zoom/pan before
      OrbitControls sees the second finger.
- [x] e2e (`e2e/controls.spec.ts` or the poke spec, desktop): `+` does nothing during a mouse poke
      press.

## Phase 4: independent review

- [x] A separate agent (fresh context) reviews the full diff against #150: correctness, missed
      cases, tests, security, performance, accessibility.
- [x] Address every significant finding (or record why not here).

Review outcome: no correctness, security, performance or accessibility problems; every way a
press ends releases the hold, and the pinch guard still restores zoom/pan first.

- Addressed: the gizmo e2e test had no positive control, and the poke test's control only showed
  zoom reaching the view. Both now go through `expectInputsReachCamera`, which checks after the
  release that the same inputs both zoom (orbit shrinks) and pan (target moves).
- Not addressed (recorded): a finger gizmo drag that ends while a _mouse_ poke holds the camera
  would release that hold (`releaseCamera` sets `enabled` too). It needs the poke tool switched on
  mid gizmo drag and a mouse press at the same time; the gizmo is already blocked while the poke
  tool is on. A hold counter would close it; not worth the complexity here.
- Not addressed (pre-existing): while held, the wheel's default browser action is not prevented
  (OrbitControls returns before `preventDefault`). Same as before #116 with `enabled = false`; the
  page does not scroll.

## Phase 5: verification

- [x] `npm run verify` passes.
- [x] `npm run test:e2e` passes for the touched specs.
