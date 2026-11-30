# Issue #35: Place press points on a stick from the UI

Issue: https://github.com/ardalis/StickPhysics/issues/35 (part of story #2, follow-up from #10).
Branch: `feat/35-place-press-points`.

Story #2's criterion: "The user can add three opposing press points/forces and see the stick bend
in real time", with the press "in the middle (or user-placed)". Today the app has only the fixed
three-point-bend preset (`threePointBendFor`).

## Decisions

- **Layout model** (`src/sim/press-layout.ts`, Jolt-free so the UI and the save-file parser can
  use it): a list of `{ name, x, side, depth }`, sim units (cm), 3 to 9 points (9 = the number-key
  limit). `undefined` means "the default layout scaled to the stick" (`threePointBendFor`), so
  the default keeps following the Stick panel (#24) as it does now. Names are ids shown in the
  UI: the default layout keeps "Left support", "Right support", "Centre press"; added points get
  "Point N" (next unused number). Names do not change when a point is moved.
- **Validation** (`pressLayoutErrors(layout, definition)`), readable sentences in mm:
  - 3–9 points, unique names, finite numbers;
  - no point farther from the centre than the default layout's supports (`pressReach`): their
    6% overhang keeps an end on its support as the bend draws it in (1.2% of the span at #50's
    cap). A fixed `R + 1.2%·L` margin was the first idea, but it refuses the default layout on
    sticks under 61 mm (the 40 mm minimum's supports are 2.5 mm from the ends);
  - neighbours at least `max(2R, segment length)` apart: the capsules do not overlap and a
    joint lies between them, so the stick can bend between them;
  - at least one point above and one below;
  - at least one point with depth > 0 (otherwise nothing bends);
  - every point with depth > 0 lies between two points on the other side (otherwise it levers
    the stick off its other points), and its depth is under the **generalised #50 cap**
    (`maxPressDepth`): #50's `δ ≤ 0.1·span` keeps the chord from a centred press to each support
    under 0.2 rad. Every press is held to that against its nearest opposite-side neighbours,
    counting their own depth (they press the other way): `δ ≤ 0.2·Δx − δₙ` on each side. Exactly
    #50's cap for a centred press, stricter than #50's 0.3 rad support tangent off centre, and a
    zig-zag of presses cannot chain their caps. (The first version capped the tangent per point
    with fixed neighbours; the review showed a zig-zag passing at 0.4 rad chords.)
  - Limits have 5 µm of slack, half the 0.01 mm the fields show, so a shown value can be retyped
    (a support at the edge of its reach shows rounded up).
  - No rupture-strain cap: Young's modulus ranges 2–30 GPa, and the default layout's 0.6%
    strain is over 100 MPa / E for stiff custom sticks, so it would refuse the default layout.
    The stress ratio stays visible in the stats as before.
- **Guide (#55)**: exactly one guide, on the layout's _main press_: the deepest point (ties: the
  one nearest the stick's centre, then the first). Two guides would both fix the stick along
  its length and fight the bend's draw-in. For the default layout that is the Centre press, as
  before. A stick with friction is not changed by it in the held bend (the guided point does not
  slide); a frictionless one needs it; it lets go at any release as before.
- **Saved state (#11)**: editing the layout rebuilds the scene (a new world and controller),
  as applying a stick does, so the saved state is cleared. Documented in the panel hint.
- **Stick changes**: a custom layout that does not fit a newly applied stick is dropped for the
  default layout of that stick, with a status message, in whichever scene the stick is applied
  (so a saved file never pairs a stick with a layout that does not fit it); one that fits is
  kept.
- **Save files**: format version 4 adds top-level `pressLayout` (`null` = default, or the list,
  cm on the layout's 0.1 µm grid, which the editor also snaps typed values to, so a layout reads
  back exactly as it was checked); migration 3 → 4 sets `null`. Parse validates shape (count
  checked before reading) and `pressLayoutErrors` against the file's stick.
- **UI**: in the Press points section, an "Edit layout" group with one row per point: Along
  (mm), Side (above/below select), Depth (mm), Delete; plus "Add point" and "Reset layout". Arrow
  keys nudge (Shift: coarse). Each edit is checked at once; a valid one rebuilds the scene (the
  stick ramps in again, so the user sees the bend) at once for buttons and the side, on leaving
  a number field or Enter, and otherwise 250 ms after typing or nudging pauses. An invalid one
  shows the problems in a live region and keeps the running scene. Rows are re-created only when the point count changes, so a re-render never
  replaces a field being typed in. Click-on-stick placement is left out (optional per the brief;
  noted in the PR).

## Phase 1: Layout model and validation (sim)

- [x] `src/sim/press-layout.ts`: types, `THREE_POINT_BEND`/`BEND_MAX_DEPTH_FRACTION`/
      `threePointBendFor` moved here (re-exported from `demo-scene.ts`), `defaultPressLayout`,
      `pressLayoutSpecs` (guide on the main press), `maxPressDepth`, `pressLayoutErrors`,
      `addPressPoint`, `PRESS_POINT_RADIUS` moved here (re-exported by `press-points.ts`)
- [x] `DemoSceneOptions.pressLayout`; invalid layouts throw a `RangeError`
- [x] Unit tests `press-layout.test.ts`: default layouts valid for every preset and the
      `STICK_LIMITS` extremes; each rule's error; cap reduces to #50's; main press choice;
      `addPressPoint` placement and limits

## Phase 2: Physics test

- [x] Headless test: a user-defined asymmetric layout bends (stored energy), holds ≥ 5 s
      (KE and displacement small), releases (stick leaves), and peak KE ≤ 1.05 × stored

## Phase 3: Save files

- [x] Version 4, `pressLayout`, migration 3 → 4; parse + serialize; tests (round trip, v3
      upgrade, invalid layout refused, too many points refused before reading)

## Phase 4: UI

- [x] `src/ui/press-layout-editor.ts` + markup in `index.html` + styles
- [x] Minimal `main.ts` wiring: layout into `DemoScene`, configuration current/apply,
      commit after a build, show only in the bend scene, disable on failure
- [x] Test hook reports `x` and `depth` per press point
- [x] Lean e2e: move the centre press and add a point, the stick holds the new layout; remove
      one and the stick launches

## Phase 5: Independent review

- [x] Separate-agent review of the full diff (correctness, AC, tests, security, performance,
      accessibility)
- [x] Address significant findings (or record why not)

Findings and what was done:

1. Saving rounded layouts to 1 µm, so an edited layout on any stick but the standard one could
   save a file that does not load (a support at the edge of its reach rounded past it). Fixed:
   layouts are saved on the 0.1 µm grid the defaults use, the editor snaps typed values to it,
   limits have 5 µm of slack; round-trip test for every preset, the limits' extremes and four
   awkward lengths.
2. A non-fitting layout was kept when the stick changed outside the bend, and saving then made
   an unloadable file. Fixed: dropped after any scene build.
3. Zig-zag presses could chain their per-point caps. Fixed with the neighbour-aware chord rule.
4. Every keystroke rebuilt the scene. Fixed: rebuild 250 ms after typing pauses, at once on
   leaving the field.
5. Rebuild used the select's preset, not the running scene's. Fixed in `main.ts`.
6. Test gaps: added the frictionless off-centre hold (the guide's case) and the round trips.
   Not added: e2e for Delete, nudges and stick changes (kept e2e lean as asked; the logic they
   would exercise is in the unit-tested `press-layout.ts`).
7. Error region toggled `hidden`, so its first message could be missed. Fixed: always
   rendered, hidden by `:empty` CSS like the status line.

Not changed (nits, noted in the PR): the 9th point never fits the standard stick (8 at most at
its 12.7 mm spacing; Add still adds one and the error says to move points apart);
`aria-invalid` marks only out-of-range fields, not layout problems; on 250–300 mm sticks the
default press is at the cap, so moving it off centre at once asks for less depth.

## Phase 6: Verification

- [x] `npm run verify` clean
- [x] `npm run test:e2e` clean (save-load spec updated for format version 4)
- [x] Merge origin/main, push, open PR with `Closes #35`
