# Issue #49: Builder: warn when placed sticks overlap before Settle

Issue: <https://github.com/ardalis/StickPhysics/issues/49> (part of story #3, found in the review
of #12). Branch: `feat/49-overlap-warning`.

## Context

Held builder sticks are kinematic and do not collide with each other, so a typed pose can put
one stick inside another. Settle then releases them and Jolt pushes the overlap apart violently.
Add stick and Duplicate offset the new stick along +z, but pose edits do not (and Duplicate of a
stick turned 90° still lands inside the original, since +z is then along its length).

## Decisions and assumptions

- **Headless overlap model** in a new `src/sim/scene-overlaps.ts` (no Jolt, no DOM):
  - each stick is a list of oriented boxes, the shapes the builder builds: a straight stick is
    one box L × t × w (its segment chain, end to end); a bent stick (#47) is its segment boxes
    laid on its bend profile the way `posesOnProfile` lays them; then tilt, turn and the centre;
  - box against box by the separating-axis test (15 axes), which gives the penetration depth;
    a pair overlaps when the depth exceeds `OVERLAP_TOLERANCE` (0.1 mm), so touching sticks
    (one resting on another) do not warn;
  - a bounding-sphere check per stick and per box keeps 40 bent sticks cheap; the builder
    memoises the result per description (descriptions are immutable).
- **Woven scenes:** the weave sets heights, tilts and bends, and its plan leaves a clearance at
  every listed crossing, so listed crossings are never overlaps (#78's `crossingKey`). Other pairs
  of a woven scene are checked lying flat (resting height, no tilt or bend), a fair stand-in for
  the weave's near-ground layout: two parallel sticks placed on top of each other still warn.
- **Every stick is checked**, held or not: the description's poses are where Settle starts.
- **UI:** an "Overlapping sticks" group in the Build panel lists each pair ("Stick 1 and Stick 3
  overlap by 1.2 mm") with a "Raise Stick 3" button (plain scenes: raises the upper stick, or the
  later one on a tie, just clear of every stick it would overlap, one undo step). Woven scenes get
  no Raise (the weave ignores lift) and the hint says to move one apart. Overlapping sticks are
  drawn with a warning outline in the top view and a warning colour in the 3D view (the selected
  stick keeps its selection colour).
- **Settle warns first:** with overlaps, the first Settle press does not settle; the status says
  which sticks overlap and the button becomes "Settle anyway". A second press settles. Any edit
  clears the confirmation.
- **Relaxed hint (#78's note):** when a woven scene settles with under 1 mJ stored, the outcome
  message adds "This layout relaxed: the sticks hold no tension, so it will not explode." Pure
  function in `settle-format.ts`; small.

## Phase 1: Overlap model (Vitest first)

- [x] `src/sim/scene-overlaps.ts`: stick boxes, box–box SAT depth, `sceneOverlaps`, `raiseClear`
- [x] `src/sim/scene-overlaps.test.ts`: crossing (overlap), touching (no overlap), separated,
      parallel on top of each other, tilted through another, bent stick over a neighbour (clear)
      and through it (overlap), woven crossings ignored but stacked woven sticks found,
      `raiseClear` result clears and is near the analytic height (also bent, and giving up above
      the highest start); duplicate of a turned stick overlaps; all 780 pairs of a 40-stick
      scene; bent boxes match `posesOnProfile`

## Phase 2: Builder UI

- [x] `builder.ts`: memoised overlaps, Raise action, Settle confirmation, 3D warning colour,
      relaxed hint; hook gets `overlaps`
- [x] `builder-panel.ts`, `index.html`, `style.css`: overlap group, top view highlight,
      "Settle anyway"
- [x] `main.ts`: warning colour for the 3D views
- [x] `settle-format.ts` (+ test): relaxed hint

## Phase 3: E2E (lean)

- [x] `e2e/builder.spec.ts`: two sticks crossed at the same lift → warning lists the pair;
      Settle warns and becomes "Settle anyway"; Raise clears the warning; Settle runs

## Phase 4: Independent review

- [x] Fresh-context review agent on the full diff: correctness, missed requirements, tests,
      security, performance, accessibility
- [x] Address significant findings (or record why not, below)

## Phase 5: Verification

- [x] Merge `origin/main`
- [x] `npm run verify`
- [x] `npm run test:e2e`

## Review findings

A fresh-context agent reviewed the full diff. It found no significant bugs: bent-stick boxes
match `posesOnProfile` exactly, the SAT test is correct, `raiseClear` always ends (33 repeated
raises cleared a scattered 40-stick scene), and there is no injection path. Measured: 40 stacked
bent sticks (780 overlapping pairs) take about 18.5 ms per `sceneOverlaps`; 40 scattered straight
sticks about 1 ms.

Addressed:

1. Overlaps were computed up to three times per edit (one-entry memo): now a `WeakMap` per
   description.
2. The warning stayed up (and sticks stayed magenta) while settling after "Settle anyway": the
   group, the top-view outline and the 3D colour now show only while building.
3. Focus fell to the page after Raise removed its button: it moves to the next Raise, else Settle.
4. A field edit that made the first overlap was silent: the status says so once.
5. Top-view outline and group border contrast: darker magenta (lighter in dark mode), ≥ 3:1
   against the top view's ground.
6. Tests: raising a bent stick, giving up above `MAX_START_HEIGHT`, and `stickBoxes` against
   `posesOnProfile` (the layout is repeated because `weave.ts` imports Jolt).
7. Comments: `createStickOnProfile`'s ground lift, shallow woven crossings trusted to the weave,
   and why `raiseClear`'s passes suffice for bent sticks.

Not changed:

- No timing assertion for 40 sticks (machine-speed dependent; the skill keeps timings out of
  the gate). Measured above instead.
- The relaxed hint is tested in `settle-format.test.ts` only; the builder passes it the weave's
  `elasticEnergy()`, a one-line wiring.
- The selected stick shows the selection colour in 3D even when it overlaps; its partner, the
  top view outline and the list still flag it.
- An unheld stick may be pushed out of a held one while the world plays during building; the
  warning still shows the description's overlap, which is where Settle starts.
