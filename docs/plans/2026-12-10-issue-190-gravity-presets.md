# Issue #190 — Moon as a gravity preset, Earth as the default's label

Issue: https://github.com/ardalis/StickPhysics/issues/190

The issue has no body. Assumptions:

- A "Gravity" preset select next to the m/s² input with Earth (9.81, the default), Moon (1.62)
  and Custom. Picking Earth or Moon sets the number and applies it like typing it.
- Typing a value updates the select: 9.81 shows Earth, 1.62 shows Moon, anything else Custom.
  Loading a saved scene does the same. Custom cannot be picked to change the value; it only
  labels a typed value.
- Gravity is still saved as a number; scene files do not change.

## Phase 1 — Presets

- [x] `src/sim/units.ts`: `MOON_GRAVITY_SI = 1.62`.
- [x] `src/ui/gravity-presets.ts`: the preset list and `gravityPresetFor(value)` (pure).
- [x] `index.html`: a `#gravity-preset` select labelled "Gravity", disabled until the engine
      loads, like the input. (Not "Gravity preset": Playwright's `name: 'Preset'` substring match
      for the stick preset would find both.)
- [x] `src/ui/controls.ts`: fill the select, apply a picked preset, sync it on typing,
      `setSettings`, enable and disable.

## Phase 2 — Tests

- [x] Unit: `src/ui/gravity-presets.test.ts` — the mapping for Earth, Moon and other values.
- [x] E2E: `e2e/controls.spec.ts` — Earth shows by default; picking Moon sets 1.62 m/s² in the
      sim; typing 5 shows Custom; picking Earth goes back to 9.81.
- [x] Run the layout, mobile and save-load e2e specs (the panel gets one more row).

## Phase 3 — Review

- [x] A separate review agent reviews the diff (correctness, accessibility, regressions).
- [x] Address significant findings:
  - Fixed: the label "Gravity preset" collided with the stick "Preset" select in six e2e tests.
  - Fixed: an invalid entry now shows Custom, so re-picking the shown preset recovers from it.
  - Fixed: presets match exactly, so 9.814 shows Custom, not Earth.
  - Added: a refused import of a Moon-gravity scene rolls the preset back to Earth.
  - Not changed: Custom stays a pickable no-op (a disabled option is less clear in a native
    select); no DOM unit test for `controls.ts` (e2e covers it, as for the other panels).

## Phase 4 — Verification

- [x] `npm run verify` passes, and the full e2e suite passes (149).
