# Issue #154: stick panel overlaps the debug overlay on desktop

Issue: https://github.com/ardalis/StickPhysics/issues/154 (relates to #152, #137, #115)

## Problem

On desktop windows (≥ 40.0625rem) with the debug overlay shown, the stick panel (top right) caps
its height with a fixed 16rem reserve for the overlay (bottom right, above the Help button). The
overlay is about 14.5rem tall plus its `1rem + 44px + 0.5rem` bottom offset, so the reserve is
about 3rem short and the panels overlap (8 px at 1024×480). On very short windows the overlay has
no cap: at 240 px it runs off the top, and at 320 px it covers a 24 px stick panel.

## Approach

- Measure, don't estimate (as #115 does for the simulation panel): `src/ui/panel-layout.ts` also
  observes `#debug-overlay` and keeps its height in `--debug-overlay-height` on the stick panel.
  The stick panel's max-height (overlay shown, desktop) subtracts the top margin, the Help button
  and its offsets, the measured overlay, the 0.5rem gap and its own 1.5rem padding. The fallback
  before the first measurement is the measured typical height (14.5rem).
- Cap the overlay on short windows like #137 caps the simulation panel: it scrolls, and leaves the
  stick panel an 8rem floor, or half the column once that floor would take more than half.
- Phones/drawer layout (mobile.css) keep their own overlay layout; reset the cap there.

Assumption: the 8rem floor and the half split match #137, so the two columns behave the same.

## Phase 1: layout

- [x] `panel-layout.ts`: observe the debug overlay, set `--debug-overlay-height` on the stick panel.
- [x] `style.css`: stick-panel max-height with the overlay shown subtracts the measured height.
- [x] `style.css`: debug overlay max-height + `overflow-y: auto` on wide screens (floor split).
- [x] `mobile.css`: the drawer layout's overlay is uncapped as before.

## Phase 2: tests

- [x] `e2e/layout.spec.ts`: with the overlay shown at 1280×720, 1024×480, 1024×320 and 1024×240,
      the stick panel ends at least the 0.5rem gap above the overlay, the overlay stays inside
      the window and above the Help button, and the stick panel keeps its floor (or half); on
      the short windows the overlay scrolls; hiding it gives the stick panel its room back.
- [x] Run the layout and mobile e2e specs.

## Phase 3: independent review

- [x] Separate agent reviews the full diff (correctness, a11y, perf, security, test gaps).
- [x] Address significant findings (or record why not). Nothing blocking was found. Addressed:
      skip identical ResizeObserver writes, assert the overlay scrolls at 320/240, and check that
      hiding the overlay gives the stick panel its room back. Not addressed:
  - The capped overlay has no focusable child on desktop. Chrome and Firefox make scroll boxes
    keyboard-focusable on their own; Safari does not. This only happens on very short windows
    and the overlay holds read-only debug numbers, so I did not add a permanent tab stop to it.
  - A possible horizontal scrollbar from always-visible scrollbars squeezing the readout was
    not seen in testing.

## Phase 4: verification

- [x] `npm run verify` passes.
- [x] `npm run test:e2e` (layout, mobile, help, stick-panel specs) passes.
