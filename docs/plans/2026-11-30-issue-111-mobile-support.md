# Issue #111: Mobile support (collapsible panels, touch controls, phone layout)

https://github.com/ardalis/StickPhysics/issues/111

## Problem

On a phone the settings, stick and simulation panels cover the screen, cannot be closed, and leave
no visible way to use the 3D view.

## Decisions (made unattended; recorded in the PR)

- **Compact layout breakpoint**: `(max-width: 47.9375rem), (max-height: 31.25rem) and (pointer: coarse)`
  — phones in portrait (under 768 px wide) and phones in landscape (a coarse pointer and under
  500 px tall). At 1024 px and wider, and on any fine-pointer screen at least 768 px wide, nothing
  changes. The old under-640 px "stacked column" layout is replaced by the compact layout.
  The query lives in one place in TS (`COMPACT_QUERY` in `src/ui/panel-drawer.ts`) and is repeated
  in `src/mobile.css` (CSS cannot import it), with a comment tying the two.
- **Drawer, not separate sheets**: the three panels (scene settings, stick, simulation) show in
  one drawer, opened and closed from a bottom quick bar. The panels are not wrapped (that
  re-indented ~380 lines of `index.html`, a merge hazard for #112): the drawer is its header
  (`#panel-drawer`) plus the selected panel, both positioned into the same sheet by `mobile.css`. The drawer has a sticky
  header with three tab buttons (Scene / Stick / Playback, `aria-pressed`) and a 44×44 px Close
  button, so the close control is always visible while open. Portrait: a bottom sheet over the
  lower part of the view (the top of the scene stays visible). Landscape: a side sheet on the left.
  Closed by default on load; closing it leaves the canvas filling the viewport.
  On desktop the header and quick bar are hidden and the panels keep their positions as before.
- **Quick bar** (compact only): Controls (opens the drawer), Play/Pause, Slow motion, Poke,
  Lower μ, Reset, Release. Each is ≥ 44×44 px. The bar drives the existing controls (clicks
  their buttons, toggles their checkbox, sets their sliders and fires `input`) instead of
  duplicating logic, and mirrors their state (text, disabled, pressed) — one source of truth.
  - Slow motion toggles the time scale between 1× and 0.25×.
  - Lower μ halves the trigger panel's friction slider (for its current target), floored at its min.
  - Release removes the next press point still in place (hidden when the scene has none).
- **Touch**: OrbitControls already does one-finger orbit and two-finger dolly/pan and the canvas
  has `touch-action: none`. Taps already pick press points / sticks and poke (pointer events). Fix:
  a second finger landing cancels a pending tap-pick and a pending poke, so a pinch never releases a
  press point or pokes a stick.
- **No zoom on focus**: inputs, selects and buttons in the drawer use 16 px text in compact mode.
- **Separate files for the #112 merge**: `src/ui/panel-drawer.ts`, `src/ui/quick-bar.ts`,
  `src/mobile.css`, a small wrapper/markup change in `index.html` and one bind call in `main.ts`.
  #112's help overlay should sit above the drawer (z-index note in `mobile.css`).

## Phase 1 — Layout

- [x] Plan
- [x] `index.html`: the drawer header (tabs + Close) before the panels; ids on the panels; the quick
      bar; second stylesheet `src/mobile.css`; add `viewport-fit=cover` to the viewport meta
- [x] `src/mobile.css`: compact layout, sheet (portrait) / side sheet (landscape), 44 px targets,
      16 px inputs, safe-area padding, no horizontal overflow
- [x] `src/ui/panel-drawer.ts`: open/close/tab state, Escape closes, focus moves to the drawer
      and back to the toggle, `inert` on the closed drawer in compact mode
- [x] Remove the old narrow-screen `.panel-stack` column rules from `style.css`

## Phase 2 — Quick actions and touch

- [x] `src/ui/quick-bar.ts` + wiring in `main.ts`
- [x] Multi-touch guard in `src/render/scene.ts` (pinch never picks or pokes)

## Phase 3 — Tests

- [x] Unit (Vitest, node environment): the pure helpers (`nextSlowMotionScale`, `lowerFriction`)
- [x] Playwright `mobile` project (`devices['Pixel 7']`, `devices['iPhone 13']` landscape via
      Chromium) running only `e2e/mobile.spec.ts` (tagged `@mobile`); desktop project ignores it:
  - load: no horizontal scroll, drawer closed, canvas covers most of the viewport
  - open drawer → close control visible and ≥ 44 px, panels visible; close → canvas uncovered
  - tabs switch panels
  - quick bar: Release by tap releases a press point; Poke tool + tap on the bomb sets it off
  - inputs ≥ 16 px
- [x] Desktop regression: existing suite passes; a test that the drawer chrome is hidden at 1280 px
- [x] Look at the screenshots (portrait, landscape, open, closed)

## Phase 4 — Review

- [x] Independent review by a separate agent (fresh context): correctness, a11y, perf, security
- [x] Address significant findings (or record why not, here)

## Phase 5 — Verification

- [x] `npm run verify`
- [x] `npm run test:e2e`
- [x] PR (Closes #111), CI green

## Review findings (separate agent) and what was done

1. A finger could stay "down" forever (an ended poke releases its capture, so the lift can land
   elsewhere), silently disabling taps: fingers are now forgotten on window `pointerup`/`cancel`.
   E2E: a pinch that starts on a stick never pokes, and a later tap still does (fails without the
   guard; checked).
2. The builder gizmo ignored the second finger: it is now blocked while two fingers are down, and a
   second finger ends a handle drag (committing it, as `pointercancel` does).
3. Pinch starting on a stick with Poke on rotates instead of zooming: **deferred** to #116
   (OrbitControls never saw the first finger; needs a different poke/camera hand-off).
4. Live regions inside the closed drawer were never announced: the quick bar relays `#status`,
   `#sim-announcer`, `#trigger-status` and `#stick-status` to its own `role=status` region while
   their panel is not rendered.
5. Escape in the drawer pre-empted the replay's Escape: the drawer's listener is now on `document`,
   after the replay's, and skips handled events.
6. The debug overlay's stick panel `max-height` leaked into the phone layout: overridden there.
7. `index.html` re-indent (merge risk with #112): removed the wrapper; see Decisions.
8. Poke e2e could tap the quick bar in landscape: the test now checks the target is above it.
9. More e2e: Escape/focus return, Lower μ, panel aligned under the header.
10. Lower μ acts on the selected friction target: **kept** (same as the slider it drives).
11. Comment about what the observers cover: corrected.
12. ARIA: drawer tabs stay `aria-pressed` toggle buttons (one panel at a time, no tabpanel roles on
    desktop); **kept**. Lower μ's accessible name now matches its visible text.
13. Debug overlay close control on phones: **deferred** to #117 (with larger touch hit areas).

## Merge with #112 (first-time help)

- The Help button sits top-right of the view on compact screens (z-index 11), clear of the quick
  bar and of the sheet; the debug overlay moves top-left. "Build your own" opens the drawer on a
  phone, where the builder lives. The welcome `<dialog>` is modal (top layer) and fits the phone.
- The mobile projects inherit the config's `storageState` (welcome already seen); the mobile
  spec's first-visit test clears it.

## Out of scope, filed

- #115 Desktop: simulation controls overlap the scene settings panel at 1280×720 (on main already).
- #116 Touch: with Poke on, a pinch that starts on a stick rotates instead of zooming.
- #117 Phone polish: bigger touch hit areas for press points and gizmo handles; debug overlay close.
