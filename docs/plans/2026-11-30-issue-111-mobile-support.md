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
- **Drawer, not separate sheets**: the three panels (scene settings, stick, simulation) move into
  one drawer (`#panel-drawer`), opened and closed from a bottom quick bar. The drawer has a sticky
  header with three tab buttons (Scene / Stick / Playback, `aria-pressed`) and a 44×44 px Close
  button, so the close control is always visible while open. Portrait: a bottom sheet over the
  lower part of the view (the top of the scene stays visible). Landscape: a side sheet on the left.
  Closed by default on load; closing it leaves the canvas filling the viewport.
  On desktop the drawer wrapper is `display: contents` and its header is hidden, so the panels keep
  their absolute positions exactly as before.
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
- [ ] `index.html`: wrap the panels in `#panel-drawer` with a header (tabs + Close); add the quick
      bar; second stylesheet `src/mobile.css`; add `viewport-fit=cover` to the viewport meta
- [ ] `src/mobile.css`: compact layout, sheet (portrait) / side sheet (landscape), 44 px targets,
      16 px inputs, safe-area padding, no horizontal overflow
- [ ] `src/ui/panel-drawer.ts`: open/close/tab state, Escape closes, focus moves to the drawer
      and back to the toggle, `inert` on the closed drawer in compact mode
- [ ] Remove the old narrow-screen `.panel-stack` column rules from `style.css`

## Phase 2 — Quick actions and touch

- [ ] `src/ui/quick-bar.ts` + wiring in `main.ts`
- [ ] Multi-touch guard in `src/render/scene.ts` (pinch never picks or pokes)

## Phase 3 — Tests

- [ ] Unit (Vitest, jsdom-free logic): the pure helpers (`nextSlowMotionScale`, `lowerFriction`)
- [ ] Playwright `mobile` project (`devices['Pixel 7']`, `devices['iPhone 13']` landscape via
      Chromium) running only `e2e/mobile.spec.ts` (tagged `@mobile`); desktop project ignores it:
  - load: no horizontal scroll, drawer closed, canvas covers most of the viewport
  - open drawer → close control visible and ≥ 44 px, panels visible; close → canvas uncovered
  - tabs switch panels
  - quick bar: Release by tap releases a press point; Poke tool + tap on the bomb sets it off
  - inputs ≥ 16 px
- [ ] Desktop regression: existing suite passes; a test that the drawer chrome is hidden at 1280 px
- [ ] Look at the screenshots (portrait, landscape, open, closed)

## Phase 4 — Review

- [ ] Independent review by a separate agent (fresh context): correctness, a11y, perf, security
- [ ] Address significant findings (or record why not, here)

## Phase 5 — Verification

- [ ] `npm run verify`
- [ ] `npm run test:e2e`
- [ ] PR (Closes #111), CI green
