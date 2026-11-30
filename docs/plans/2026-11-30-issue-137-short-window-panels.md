# Issue #137: on very short desktop windows the simulation panel covers the scene settings

Issue: https://github.com/ardalis/StickPhysics/issues/137

Since #115 the scene settings panel (top left) has a max-height that subtracts the measured
height of the simulation controls (bottom left), so the two panels don't overlap at normal sizes.
The simulation panel has no max-height of its own: it is about 300 px tall, more in replay mode.
On a desktop window shorter than about 364 px, the settings panel's max-height drops to 0 and
the simulation panel still covers it.

## Design decision (made unattended; the issue asks for one)

There were three options:

1. **Collapse the simulation panel to a compact bar below a height threshold.** This needs new
   UI (a toggle, its state, keyboard and screen reader handling) and hides controls behind a click
   when space is short. Too much for this bug.
2. **Put both panels in one scrolling column below a threshold.** This restructures the DOM or
   positioning (`.panel-stack`, `panel-layout.ts`) for a corner case. It also moves Play/Pause
   away from its fixed bottom-left place, so it can scroll out of view.
3. **Chosen: the simulation panel gets a max-height and scrolls internally, and that max-height
   leaves the settings panel a floor.** This is pure CSS. Nothing changes at normal window
   heights. Both panels keep their corners, and neither ever covers the other.

The rule. Here `100%` is the view's height, the margins are 1rem at the top and bottom, and the
gap between the panels is 0.5rem.

- **The simulation panel's box** is at most the larger of:
  - `100% − 2.5rem − 8rem`: everything except the margins, the gap, and an 8rem settings-panel
    floor. The floor is the 8rem box (its title and the Scene picker plus a bit), so whatever the
    settings panel holds, it is always reachable by scrolling it.
  - `50% − 1.25rem`: an even split. This applies only below 18.5rem (≈ 296 px). There the
    floor would take more than half the height and the simulation panel would keep shrinking
    towards nothing, so the two share the height equally instead.
- **When capped**, the simulation panel scrolls (`overflow-y: auto`,
  `overscroll-behavior: contain`, like the settings panel).
- **The settings panel's existing #115 rule is unchanged.** It subtracts the measured simulation
  panel height, which is now capped, so it gets the rest: at least the floor, or half below
  ≈ 296 px.
- The cap only applies below about `8rem + 2.5rem + 300 px ≈ 470 px` (a little more in replay
  mode). Larger windows look exactly as before.
- **Phones keep the drawer.** `mobile.css` sets `max-height: none` with a more specific selector,
  so the cap doesn't apply there.

## Phases

### Phase 1: CSS

- [x] `src/style.css`: give `.sim-panel` a `max-height` (`max()` of the two terms, minus its
      own 1.5rem vertical padding, because max-height is the content height),
      `overflow-y: auto` and `overscroll-behavior: contain`. Add a comment saying why and
      pointing at #137.
- [x] Update the #115 comments in `style.css` and `src/ui/panel-layout.ts`, which say the sim
      panel's height is free.

### Tests (`e2e/layout.spec.ts`, desktop project)

- [x] At 1024×320 and 1024×240:
  - the panels don't overlap (gap ≥ 7 px);
  - the settings panel shows at least the floor (box ≥ 8rem at 320, half the height at 240);
  - the simulation panel scrolls;
  - its last controls and the settings panel's last control can be scrolled to and clicked
    (a trial click fails if anything covers them).
- [x] The existing 1280×720 and 1024×600 tests and the replay test still pass, so nothing
      changes at normal sizes.
- No unit test: this is layout, which only a browser computes.

### Review

- [x] Independent review by a separate agent (fresh context), including accessibility (keyboard
      reach of controls in a scrolled panel).
- [x] Address significant findings. The review found none. What was done with the minor findings:
  - **Fixed:** the switch point to the even split was given as about 21rem. It is 18.5rem
    (≈ 296 px), where both terms equal 8rem. The CSS comment and this plan are corrected.
  - **Checked by hand:** real (not overlay) scrollbars. Headless Chromium was launched without
    `--hide-scrollbars` at 1024×320. The sim panel shows a vertical scrollbar, and
    `scrollWidth === clientWidth` (393 px), so it has no horizontal overflow.
  - **Not changed:**
    - Keyboard users can't scroll the multi-line hint below the panel's last checkbox fully into
      view, because the panel itself isn't a tab stop. The settings panel already behaves this
      way (since #115), and screen readers get the text through `aria-describedby`.
    - Before the first ResizeObserver measurement, the 19rem fallback for
      `--sim-panel-height` is an estimate. ResizeObserver reports before the first paint, so
      it never shows.
  - **Seen while testing, filed separately:** at 1024×240 the Help button overlaps the bottom
    of the stick panel (the right-hand side, not part of this change): #152.

### Verification

- [x] `npm run verify`
- [x] `npm run test:e2e` (`--workers=2`)
