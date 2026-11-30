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

- [ ] `src/sim/scene-overlaps.ts`: stick boxes, box–box SAT depth, `sceneOverlaps`, `raiseClear`
- [ ] `src/sim/scene-overlaps.test.ts`: crossing (overlap), touching (no overlap), separated,
      parallel on top of each other, tilted through another, bent stick over a neighbour (clear)
      and through it (overlap), woven crossings ignored but stacked woven sticks found,
      `raiseClear` result clears and is near the analytic height; duplicate of a turned stick
      overlaps; a 40-stick scene runs fast enough

## Phase 2: Builder UI

- [ ] `builder.ts`: memoised overlaps, Raise action, Settle confirmation, 3D warning colour,
      relaxed hint; hook gets `overlaps`
- [ ] `builder-panel.ts`, `index.html`, `style.css`: overlap group, top view highlight,
      "Settle anyway"
- [ ] `main.ts`: warning colour for the 3D views
- [ ] `settle-format.ts` (+ test): relaxed hint

## Phase 3: E2E (lean)

- [ ] `e2e/builder.spec.ts`: two sticks crossed at the same lift → warning lists the pair;
      Settle warns and becomes "Settle anyway"; Raise clears the warning; Settle runs

## Phase 4: Independent review

- [ ] Fresh-context review agent on the full diff: correctness, missed requirements, tests,
      security, performance, accessibility
- [ ] Address significant findings (or record why not, below)

## Phase 5: Verification

- [ ] Merge `origin/main`
- [ ] `npm run verify`
- [ ] `npm run test:e2e`

## Review findings

(filled in after the review)
