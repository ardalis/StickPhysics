# Issue #116: with the Poke tool on, a pinch that starts on a stick rotates instead of zooming

https://github.com/ardalis/StickPhysics/issues/116

## Problem

With Poke on, a press on a stick sets `controls.enabled = false` in a capture listener, so
OrbitControls' own `pointerdown` returns early and never tracks that pointer. When a second finger
lands, #111's guard cancels the poke and re-enables the controls, but OrbitControls only knows the
second finger: it starts a one-finger rotate instead of a two-finger dolly/pan.

## Decisions (made unattended; recorded in the PR)

- **Touch pokes leave OrbitControls enabled and turn rotation off instead.** For a touch press on
  a stick, `onPokeDown` sets `controls.enableRotate = false` rather than `controls.enabled = false`.
  OrbitControls then tracks the first finger (its position follows every move) but, with rotation
  off, its one-finger state is `NONE`, so the camera stays still while the finger aims the poke.
  When a second finger lands, the poke is cancelled and rotation restored before OrbitControls
  sees that finger, so it starts a normal two-finger dolly/pan with both fingers.
- **Mouse pokes are unchanged** (`controls.enabled = false`): with a mouse, Shift/Ctrl+drag pans
  and the right button pans; disabling the controls keeps all of that off during a poke.
- **Pointer capture on a hand-off**: when a second finger cancels the poke, the first finger's
  pointer capture is kept (OrbitControls captured the same pointer on the same canvas and needs it
  for the pinch); it is released only for pokes OrbitControls does not track (mouse).
- A finger that aims the poke (a one-finger drag) still aims it; it does not rotate. The issue's
  alternative ("rotate once past the tap slop") would make a poke drag impossible on touch.

## Phase 1 — Fix

- [x] Plan
- [x] `src/render/scene.ts`: touch poke disables rotation only; `endPoke` restores both flags;
      keep capture on a hand-off

## Phase 2 — Tests

- [x] E2E (`e2e/mobile.spec.ts`, `mobile-portrait` and `mobile-landscape`): with Poke on, a
      pinch whose first finger starts on a stick and whose fingers spread zooms the camera in
      (orbit distance shrinks) without rotating it (view direction unchanged) and never pokes.
      Fails on main (checked by reverting the fix).
- [x] E2E: a one-finger drag from a stick with Poke on pokes and does not rotate the camera.
- [x] Existing mobile and desktop poke tests still pass.
- No unit test: the behaviour lives in DOM event wiring with OrbitControls (`scene.ts` is not
  headless); Playwright with real CDP touch events is the cheapest test that observes it.

## Phase 3 — Review

- [x] Independent review by a separate agent (fresh context): correctness, a11y, perf, security
- [x] Address significant findings (or record why not, here)

## Phase 4 — Verification

- [x] `npm run verify`
- [x] `npm run test:e2e`
- [x] PR (Closes #116), CI green

## Review findings (separate agent) and what was done

The reviewer found no correctness bugs in the hand-off (finger up, cancel, lost capture, a third
finger, the gizmo, the tool going off mid-gesture). Findings:

1. Turning Poke off while a finger is on a stick released that finger's capture, which
   OrbitControls now relies on: `setPokeHandler(undefined)` keeps a touch poke's capture.
2. `endPoke` re-enabled the controls even with no poke pending (e.g. a stray `pointercancel`
   during a gizmo drag; pre-existing): it now does nothing without a poke.
3. Rotation turned off before the poke is recorded (a throw in between would leave it off):
   **kept**, the code between cannot throw for a hit the raycast returned; same shape as the mouse
   path.
4. The settle helper checked only part of the view direction and returned quietly on timeout:
   it compares the full direction and throws after 4 s.
5. The pinch test does not itself prove the first finger started a poke: **kept**; it aims the
   same way as the one-finger test, which does poke, and it fails with the fix reverted (checked).
6. The older pinch test now shares the `multiTouch` CDP helper.

A full e2e run then failed once in the one-finger test under load: it aimed, then waited for the
camera to settle, and the stick could move in between. Both new tests now settle first and aim
right before touching, and the poke poll allows 15 s (the poke goes through the worker).
