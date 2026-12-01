# Issue #127: a second finger during a gizmo drag rotates instead of pinching

Issue: https://github.com/ardalis/StickPhysics/issues/127

The builder gizmo's `onDown` (`src/render/gizmo.ts`) sets `controls.enabled = false` in a
capture listener, before OrbitControls' own `pointerdown`. So OrbitControls never tracks the
finger that grabbed a handle. When a second finger lands, `scene.ts`'s pinch guard calls
`gizmo.endDrag()`, which commits the drag and turns the controls back on. OrbitControls then
knows only the second finger and rotates with it.

#116 / PR #124 fixed the same bug for the Poke tool. This plan applies the same hand-off to the
gizmo.

## Design

- **Touch drags turn off only `controls.enableRotate`.** OrbitControls then tracks the finger,
  but its one-finger touch action (`TOUCH.ONE` = ROTATE, the default, unchanged in `scene.ts`)
  does nothing while rotation is off, so the camera stays still during the drag.
  - The issue warns that a `move`/`lift` drag must not pan either. With the default touch
    mapping one finger never pans, and two-finger dolly/pan only starts once the guard has ended
    the drag. Wheel and keys don't apply to a finger.
- **Mouse drags are unchanged** (`controls.enabled = false`), so a modifier key or a second
  button can't pan during a drag.
- **When a touch drag ends**, rotation comes back on. The finger's pointer capture is kept,
  because OrbitControls captured the same pointer on the same canvas (#116's hand-off). The
  browser releases it on lift.
- **Restore only what the drag turned off.** A touch drag sets `enableRotate` back, and a mouse
  drag sets `enabled` back. The gizmo and the Poke tool never run at once (`blocked()`), but
  restoring only our own flag keeps them independent.
- `endDrag()` still commits the drag so far, as today (#111). That part isn't changed.

## Phases

### Phase 1: gizmo

- [x] `GizmoContext.controls` gains `enableRotate`.
- [x] `Drag` records `touch` (from `event.pointerType`).
- [x] `onDown`: touch → `controls.enableRotate = false`; otherwise `controls.enabled = false`.
- [x] `stop`: touch → `enableRotate = true` and keep the capture; mouse → `enabled = true` and
      release the capture as before.
- [x] Update the module comment.

### Tests

- No unit test. The behaviour is DOM wiring between the gizmo and OrbitControls, and neither
  `gizmo.ts` nor `scene.ts` runs headless. As in #124, Playwright with real CDP touch events is
  the cheapest test that can see it.
- [x] New `e2e/mobile.spec.ts` test (both mobile projects). In the builder, a finger grabs the
      stick and drags it past the tap slop. A second finger lands and both spread apart. The
      camera must zoom in (orbit distance < 0.8×), its view direction must not change
      (dot > 0.9999), and the drag before the pinch must be committed (the stick moved).
- [x] Check that the test fails without the fix (revert `gizmo.ts`, run, restore).
- [x] Desktop mouse gizmo tests (`builder.spec.ts`) still pass.

### Review

- [x] Independent review by a separate agent (fresh context).
- [x] Address significant findings. The review found none. What was done with its minor findings:
  - **Applied (nit):** the test's last check (the stick moved) now polls, matching the rest of
    the file.
  - **Not fixed here, filed as #150:** on a device with touch and a mouse or keyboard, a mouse
    wheel, right-drag or arrow key can move the camera during a touch gizmo drag, because
    `controls.enabled` now stays true. Touch pokes have had the same exposure since #124. Fixing
    it needs a choice about both tools, which is out of scope here.

### Verification

- [x] `npm run verify`
- [x] `npm run test:e2e` (`--workers=2`)
