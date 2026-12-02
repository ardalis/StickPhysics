# Issue #152: on very short desktop windows the Help button overlaps the stick panel

Issue: https://github.com/ardalis/StickPhysics/issues/152

## Cause

The wide-screen rule in `src/style.css` already tries to keep the stick panel above the Help
button: `max-height: calc(100% - 2rem - 44px - 0.5rem)`. But `.panel` uses content-box sizing
with `padding: 0.75rem`, so `max-height` caps the _content_, and the box is 1.5rem taller. Its
bottom edge lands at `100% - 44px`, 1rem below the Help button's top edge
(`100% - 1rem - 44px`). At normal heights the panel's content is shorter than the cap, so this
only shows once the window is short enough for the cap to apply (at 1024×240 a 16 px overlap;
at 1024×320 the edges just touch).
The #137 rules for the settings and simulation panels already subtract their padding; this one
was missed.

## Fix

Subtract the panel's 1.5rem vertical padding in both wide-screen stick panel rules (with and
without the debug overlay shown), so the box ends 0.5rem above the Help button. Pure CSS; no
change at normal window heights. Phones are unaffected (`mobile.css` lays the panels out in a
drawer).

## Phases

### Phase 1: test first (`e2e/layout.spec.ts`, desktop project)

- [x] At 1024×240 and 1024×320: the stick panel's box ends at least 0.5rem (8 px, −1 tolerance)
      above the Help button's top, and the Help button's centre hit-tests to the button.
      At 240 the stick panel is capped and scrolls (else the test checks nothing).
- [x] Confirm it fails at 1024×240 before the CSS change.

### Phase 2: CSS

- [x] `src/style.css`: subtract 1.5rem padding in the `@media (min-width: 40.0625rem)`
      `.stick-panel` max-heights; add a comment pointing at #152.

### Phase 3: independent review

- [x] A separate agent (fresh context) reviews the diff for correctness, regressions,
      accessibility, and test quality; address significant findings.

### Phase 4: verification

- [x] `npm run verify` passes.
- [x] `npm run test:e2e` passes (at least `layout.spec.ts`, `help.spec.ts`,
      `stick-panel.spec.ts`, `mobile.spec.ts`).

## Review outcome

- Root cause and fix confirmed; no regressions at 600/720/800 px tall, narrow widths or phones.
- The stick panel overlapping the **debug overlay** is a separate, older problem: the 16rem
  estimate is short of the overlay's real height, and the overlay itself has no cap on short
  windows. It is out of scope here and is filed as #154. The padding correction applied here
  shrinks that overlap from 32 px to 8 px.
- Nit addressed: the test now checks that the panel scrolls at both heights (it is capped at 320
  too).
- Nit not addressed: one `boundingBox()` read instead of `expect.poll`. The cap fixes the panel's
  size, so there is nothing to wait for.
