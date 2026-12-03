# Issue #149: overlapping collinear sticks in a weave

https://github.com/ardalis/StickPhysics/issues/149

The Spear attempt (#123) put two sticks on one line, one each side of a shared bar, overlapping
each other lengthwise by 1.4–5 cm. `planWeave` plans crossings only (`planCrossing` treats
parallel lines as never meeting), so nothing planned that lap, and some of those layouts released
up to 1.16× the energy they stored.

## Confirming the cause (headless, scratch test, not kept)

Rebuilt the Spear as #123 describes it (the Arrowhead plus the X-Wing's first four sticks, the
Arrowhead's bottom bar shared as the X-Wing's top bar) and read the planned heights of the two
centre sticks along their overlap:

| Layout                                          | Overlap | Least vertical gap between the two (plan, at build) | Release peak KE / stored |
| ----------------------------------------------- | ------- | --------------------------------------------------- | ------------------------ |
| Shipped Arrowhead + shipped X-Wing              | 5.2 cm  | 2.7 mm                                              | 0.71                     |
| Arrowhead centre 2.0 cm from the apex, X at 30° | 3.1 cm  | 4.8 mm                                              | 0.84                     |
| As above, bottom bar 3.8 cm                     | 3.1 cm  | 4.8 mm                                              | did not arm              |

So the sticks do **not** start inside each other: the planned bends keep them a few millimetres
apart at build. The lap is an unplanned contact that only appears as the sticks straighten under
tension, two planks pressed face to face along their length. The two layouts I measured stayed
under budget; #149's numbers (6 of 13 layouts over 1.0) came from the hold-and-release harness
over more variants. Either way the pair is one the weave plan knows nothing about, which is the
thing to stop.

The new check also found a second unplanned contact in the Spear: the Arrowhead's left fan stick
and the X-Wing's left X stick do not cross (as #123 says), but their ends overlap in plan view
near the shared bar. And in the builder, Duplicate of a basket-weave column (offset along its
length, #12) laps the original, and Duplicate of the last row lands just past the columns' ends,
a T with each: the #49 overlap warning already flagged all of these.

## Decision

Refuse such layouts in `planWeave` with a clear error (the issue's second option), as it refuses
over-steep weaves (#119/#129). A lap constraint (planning one stick over the other along the
overlap) is new physics design with no working bomb that needs it yet; the Spear (#123) failed for
other reasons too (friction-limit slips). Out of scope; can be its own issue if a design needs it.

Rule: two sticks whose centrelines do **not** cross within both sticks must not overlap in plan
view (their L × w footprints) by more than `OVERLAP_TOLERANCE` (0.1 mm, #49's tolerance). That
covers collinear and near-parallel laps, and a stick whose end pokes into another's side without
reaching its centreline (a T): neither is planned, and in both the sticks are built on top of or
inside each other. It matches what the builder already warns about for woven scenes (#49
`sceneOverlaps` checks a woven scene's non-crossing pairs lying flat), so the builder now refuses
the edit ("Not applied: …", taken back) instead of building it.

## Phase 1: geometry

- [x] `planOverlap` in `scene-crossings.ts`: how deep two plan-view rectangles (centre, heading,
      length, width) overlap, by the separating-axis theorem over their four edge axes. Pure.

## Phase 2: refuse in `planWeave`

- [x] For each pair that does not cross within both sticks, throw a `RangeError` naming both when
      their footprints overlap past the tolerance, saying how to fix it.
- [x] Doc comments: `planWeave`, the module comment.

## Phase 3: tests (Vitest, headless)

- [x] `scene-crossings.test.ts`: `planOverlap` on collinear laps, side-by-side parallels (apart,
      touching), a T, a cross, rotated pairs, symmetry.
- [x] `weave.test.ts`: a collinear lap is refused naming both sticks; parallel sticks a gap apart
      still plan; a T is refused.
- [x] A Spear-like design (Arrowhead + X-Wing sharing a bar, centre sticks lapping) is refused;
      the shipped bombs (basket weave in every stick preset, Arrowhead, X-Wing, perturbed layouts)
      still plan (existing tests cover building them).
- [x] Builder: Duplicate of a turned stick in a woven scene lapped its original and is now
      refused; covered by a unit test on the description (`scene-crossings.test.ts`).

## Phase 4: independent review

- [x] Review of the full diff by a separate agent (correctness, regressions in the builder, test
      gaps, security, performance, accessibility); address significant findings.

Review outcome (no defects in the geometry; shipped and perturbed layouts measured ≥ 0.45 cm
clear of the tolerance):

- Addressed: the `planWeave` doc comment no longer claims the lap caused the energy gain (not
  confirmed); tests now cover every stick preset × every `WEAVE_PERTURBATIONS` layout of the
  three shipped bombs, and the tolerance boundary (0.009 vs 0.011 cm).
- Filed, out of scope: #160 (builder: Duplicate of a column and Add stick in crowded weaves now
  land on a stick and are refused; a 0.45 cm refused band past stick ends for drags and nudges)
  and #161 (the energy gain's root cause, and a lap constraint if a design ever needs one).
- Noted in the PR: woven files with laps or T's that loaded before (with the #49 warning) are now
  refused on import.
- The release-energy test the issue asks for already exists for every shipped bomb
  (`peakKe ≤ stored + gravityWork` in `arrowhead-bomb.test.ts`, `explosion.test.ts`, and
  `weave.test.ts`); a lapping layout can no longer be built to test.

## Phase 5: verification

- [x] `npm run verify` clean.
- [x] `npm run test:e2e` (builder specs touch woven scenes).
