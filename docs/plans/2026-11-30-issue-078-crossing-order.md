# Issue #78: Builder: choose which stick goes over at each crossing of a woven scene

Issue: <https://github.com/ardalis/StickPhysics/issues/78> (part of story #3). Branch:
`feat/78-crossing-order`.

## Context

#14 (PR #81) added woven scene descriptions: `SceneDescription.crossings` lists, for every pair
of sticks that cross in plan view, which one goes over, and `DemoScene` builds such a scene as a
weave (`buildWeave`). Nothing edits the crossings, so in a woven scene Add stick, Duplicate and
moves that change which sticks cross all fail ("… cross, but the weave does not say which is
over"), and the user cannot choose over/under at all: story #3's "which side of a neighbour it
sits on" does not hold for woven scenes.

Today a woven scene reaches the builder only through a save file or share link (version 3; #81
dropped "Edit in builder"). No schema change is needed: version 3 already stores crossings.

## Decisions and assumptions

- **A Jolt-free crossing model** in a new module `src/sim/scene-crossings.ts`, separate from
  settling (#67 and #84 touch the settling path on other branches; this work does not touch
  `scene-settler.ts` or `weave-loader.ts`):
  - `planCrossing` (plan-view geometry, the one `planWeave` also uses, so the builder and the
    weave agree on which pairs cross);
  - `sceneCrossingPairs(scene)` → every pair that crosses, with where along each stick;
  - `syncCrossings(scene)`: keeps the listed pairs that still cross (with their order), drops
    those that no longer cross, and gives each new one a default order;
  - `flipCrossing(scene, a, b)`; `weaveScene(scene)` (plain → woven) and `unweaveScene(scene)`.
- **Default order:** alternate along each stick. New crossings are decided in order along their
  sticks; each looks at its nearest already-decided crossing on each of its two sticks and asks
  for the opposite (a stick that was over there goes under here). Votes are summed; a tie puts
  the stick with the lower index (the older one) over. Extending a basket weave continues its
  checkerboard.
- **The builder syncs crossings on every commit of a woven scene** (add, duplicate, move, turn,
  delete, load leaves them as loaded). A woven scene whose edits leave no crossing becomes plain
  (`isWoven` is "lists crossings"), as before; this is recorded in the PR.
- **Plain → woven:** a "Weave crossing sticks" checkbox in a new Crossings group makes a plain
  scene with crossing sticks woven (default orders) and back (drops the crossings; heights and
  tilts from the poses again). One undo step each. Without it, a woven scene could only come
  from a file.
- **UI:** the Crossings group lists every crossing ("Stick 1 over Stick 4") with a Flip button
  (keyboard accessible; the label names the pair and who is over). The top view draws each
  crossing's upper stick over the lower one and puts a clickable marker on it; clicking a
  crossing flips it (the top view stays `aria-hidden`, the list is the accessible route). In a
  woven scene the Lift and Tilt fields are read-only (with a hint) and Add bend point is
  unavailable; the top view draws woven sticks at full length (tilt ignored).
- **Settle is unchanged here.** #67 (merged while this was in progress) ends Settle at
  equilibrium or reports it `unsettled` after `MAX_SETTLE_SECONDS`; the #78 tests use that
  outcome, so a flipped weave either settles and holds or is reported unsettled.

## Phase 1: Crossing model (Vitest first)

- [x] `src/sim/scene-crossings.ts`: geometry, pairs, sync with default order, flip, weave/unweave
- [x] `weave.ts`'s `planWeave` uses the shared plan-view geometry
- [x] `src/sim/scene-crossings.test.ts`: pairs of the basket weave; sync keeps orders, drops
      uncrossed pairs, adds new ones; default order continues the checkerboard for an added row
      and a duplicated row; flip; weave/unweave; each synced description builds as a weave
      (`planWeave` accepts it)

## Phase 2: Builder

- [x] `builder.ts`: sync on commit of woven scenes; `onFlip`, `onWeave` callbacks; hook gets
      `crossings` and `woven`
- [x] `builder-panel.ts` + `index.html` + `style.css`: Crossings group (checkbox, list with Flip
      buttons), top-view over/under and click-to-flip, read-only Lift/Tilt and no bend points
      in a woven scene
- [x] `test-hook.ts`: `BuilderTestHook.crossings`, `woven`

## Phase 3: Flip-and-settle check (headless)

- [x] `woven-scene.test.ts`: flip the centre crossing of the basket weave, Settle through
      `SceneSettler` with a cap; the outcome is either "settled" (then it holds at play damping)
      or "did not settle" within the cap; measured outcome recorded below
- [x] Add a row to the basket weave (default orders) and Settle: same classification

## Phase 4: E2E (lean)

- [x] `e2e/builder.spec.ts`: import the basket weave file, add a stick (no failure; new crossings
      listed), flip a crossing from the list and from the top view, Settle starts

## Phase 5: Independent review

- [x] Fresh-context review agent on the full diff: correctness, missed requirements, tests,
      security, performance, accessibility
- [x] Address significant findings (or record why not, below)

## Phase 6: Verification

- [x] Merge `origin/main`
- [x] `npm run verify`
- [x] `npm run test:e2e`

## Measurements

Headless (`woven-scene.test.ts` set-up: `DemoScene` + `SceneSettler`, Node 24), 3 × 3 basket
weave of standard sticks; "rest" = the settler's equilibrium detector, then a 5 s hold at play
damping:

| Edit                                  | Settled after | Stored after settling | Hold peak speed |
| ------------------------------------- | ------------- | --------------------- | --------------- |
| Centre crossing (2 × 5) flipped       | 1.07 s        | < 0.1 mJ (relaxed)    | 5e-6 cm/s       |
| Corner crossing (1 × 4) flipped       | 1.40 s        | < 0.1 mJ (relaxed)    | 3e-3 cm/s       |
| Edge crossing (1 × 5) flipped         | 2.04 s        | < 0.1 mJ (relaxed)    | 2e-3 cm/s       |
| Add stick (a 4th row, default orders) | 1.27 s        | 185 mJ                | 4e-3 cm/s       |
| Duplicate stick 1 (default orders)    | 1.44 s        | 183 mJ                | 4e-3 cm/s       |

Flipping any one crossing of the 3 × 3 checkerboard lets the weave relax: it comes to rest,
but holds no tension (ADR 004: without the full checkerboard a relaxed solution exists). Adding
a row or duplicating one keeps a checkerboard (the default orders continue it), and those settle
tensioned and hold.

## Review findings

A fresh-context agent reviewed the full diff. It confirmed `weave.ts`'s numerics are
bit-identical (the shared `planCrossing` is the old `intersect` operation for operation) and found
no security problem (loaded ids are renumbered to `stick-N`, so no id reaches a selector or
`split` unescaped).

Addressed:

1. **Significant — typing in a field lost flips or silently un-wove the scene.** Each keystroke
   synced against the previous keystroke's scene. Now a run of field edits syncs against the
   description from before the run (`syncCrossings(scene, listed)`), so a value typed on the way
   (turning through parallel, moving past an end) keeps the run's orders and re-weaves; a change
   of woven state is announced even for field edits. Tests: "a run of edits".
2. **Significant — O(pairs × crossings) per render.** `crossingViews` now looks crossings up in a
   `Map` by `crossingKey`.
3. Un-weaving keeps poses, so crossing sticks can start inside each other: the status now says to
   raise them.
4. Deleting the last crossing's stick now says the scene is no longer woven (news compares woven
   state, not object identity).
5. Crossing news counts added and dropped pairs (`crossingChanges`), not the net change.
6. The woven hint is in Lift/Tilt's `aria-describedby` only while they are read-only.
7. "Did not settle" is exercised: a test caps a weave inside its loading ramp and gets that
   outcome. The app's woven Settle still has no time limit (#84; #67 works on settling) — said in
   the PR, not changed here, to keep the crossing model separate from settling.
8. More model tests: tie-break, a crossing between two on one stick, a diagonal layout,
   `crossingChanges`. The builder's DOM wiring is covered by the e2e flow.
9. A failed action re-renders, so a toggled checkbox shows the real state again.

Not changed:

- Read-only Lift shows the pose's height, which the weave ignores (the hint says so). Showing the
  planned height needs the weave's plan in the UI layer; not worth it here.
- New crossings are appended after the kept ones in `crossings`; order there has no meaning.
- Plain scenes keep their labels with their sticks (restored after the review noted the change).
