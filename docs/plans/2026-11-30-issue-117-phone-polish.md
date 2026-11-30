# Issue #117: phone polish (touch hit areas, debug overlay close)

https://github.com/ardalis/StickPhysics/issues/117

## Problem

- Press points (3 mm radius, picked within 1 cm of their axis) and the builder's gizmo handles
  are picked with the same ray for a finger as for a mouse, so they are hard to hit by touch.
- On phones the debug overlay can only be turned off from the drawer's Playback tab.

## Decisions (made unattended; recorded in the PR)

- **A screen-space touch radius, not a bigger 3D pick volume.** A 3D radius is the wrong size at
  every zoom but one (1 cm is about 30 px in portrait at the start view, 12 px in landscape). A touch
  press instead tries the exact ray, then rays in rings out to 22 px (half the 44 px touch target),
  nearest first, about 5 px apart (`src/render/touch-pick.ts`, pure and unit tested). A mouse or
  pen keeps the one exact ray.
- **Exact hits win.** A finger right on something picks what a mouse would; the extra rays only run
  when it hits nothing. A finger on a pickable stick (the builder) selects that stick rather than a
  press point nearby, and a finger on another stick selects it rather than grabbing a nearby
  gizmo ring. A ring found by an extra ray is skipped when a stick is in front of it on that ray.
- **Cheap**: the extra rays are cast only at the press points' pick capsules and the gizmo's
  knobs, rings and arrow (a few meshes), never at every stick, and only on a touch press (and tap).
- **Scope**: tap-to-release press points and grabbing gizmo handles. The poke tool's stick hit is
  unchanged (sticks are big targets).
- **Zoomed far out**, a finger within 22 px of the gizmo's centre on screen does not grab a ring by
  the extra rays (its angle about the centre would jump); it can still grab the arrow.
- **Debug overlay Close**: a 44×44 px "Close debug overlay" button inside the overlay (top-right
  corner of it, after the readout in the DOM), shown on compact screens only (`mobile.css`;
  hidden on desktop, where the toggle and the D shortcut are at hand). It unticks the Playback tab's "Show debug overlay" checkbox and
  fires `change`, so the checkbox stays the one source of truth, then moves focus to the 3D view
  (the button disappears with the overlay).

## Phase 1 — Touch hit areas

- [x] Plan
- [x] `src/render/touch-pick.ts`: offsets and `pickNear`
- [x] `src/render/scene.ts`: press point picking by touch uses it
- [x] `src/render/gizmo.ts`: handle grabbing by touch uses it

## Phase 2 — Debug overlay close

- [x] `src/ui/debug-overlay.ts`: optional `onClose` adds the button
- [x] `src/main.ts`: wire it to the toggle; `src/mobile.css`: show it on compact screens

## Phase 3 — Tests

- [x] Unit (Vitest): `touch-pick.test.ts`: the offsets (exact for mouse/pen, rings out to 22 px for
      touch, no gap wider than 5 px), `pickNear` (hits within the radius in any direction, misses
      beyond, the nearer target first)
- [x] E2E (`e2e/mobile.spec.ts`, both mobile projects):
  - a tap just outside a press point's pick volume releases it (fails without the change)
  - a touch drag that starts just outside the turn ring turns the stick and leaves the camera
    still (fails without the change)
  - the debug overlay's Close is ≥ 44 px, in view, clear of the Help button and quick bar; tapping
    it hides the overlay and unticks the toggle
- [x] E2E desktop: the overlay's Close is not shown

## Phase 4 — Review

- [x] Independent review by a separate agent (fresh context): correctness, a11y, perf, security
- [x] Address significant findings (or record why not, here)

## Phase 5 — Verification

- [x] `npm run verify`
- [x] `npm run test:e2e`
- [x] PR (Closes #117), CI green

Both hit-area e2e tests fail with the touch offsets turned off (checked by forcing the exact ray),
and pass with them.

## Review findings (separate agent) and what was done

No blocking bugs. Findings:

1. The two hit-area e2e tests estimated a target's screen reach with a per-axis max, which can
   underestimate it, so the tap might land on the target and pass without the new code: the reach
   is now a vector length, and the press point test first mouse-clicks the same spot and checks
   that nothing is released (the exact ray misses). Both tests fail without the change (checked).
2. A second finger during a gizmo touch drag rotates the camera instead of pinching (the gizmo
   turns OrbitControls off, as Poke did before #116): pre-existing, **filed as #127**.
3. A ring grabbed by a nearby finger when zoomed far out could leave the finger near the gizmo's
   centre, where the turn/tilt angle jumps: a finger within 22 px of the gizmo's centre on screen
   grabs no ring by the extra rays (the arrow still).
4. A gizmo handle grabbed near (not on) a finger, then released without moving, also counted as a
   tap on what was under the finger: such a press now never also clicks.
5. Nits: Close is after the readout in the DOM (reading/focus order matches the screen); the
   `change` event bubbles, like the quick bar's; doc comment width; the press point test waits for
   the camera to settle before aiming.

## Also fixed: a flaky #116 test

A full e2e run failed once in #116's "one-finger drag from a stick aims a poke" test (already on
main): no poke within 15 s, so the finger missed the stick. Under load the demo stick can still be
settling when the test aims; `pokeOnAndAim` now waits until the stick rests (kinetic energy under
1e-3, as `controls.spec.ts` does) before aiming. Test-only, in the file this PR already changes.

## Out of scope, filed

- #127 Touch: a second finger during a builder gizmo drag rotates the camera instead of pinching.
