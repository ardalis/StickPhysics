# Issue #166: Woven stick moves refused in the T band; Duplicate refused for steep bends

Issue: https://github.com/ardalis/StickPhysics/issues/166 (story #3, follow-up to #160)
Branch: `fix/166-woven-t-band-moves`

## Problem

Moving a woven stick past another stick's end crosses a band (~0.45 cm in `crowdedWeave()`)
where the two sticks lap without crossing, which `planWeave` (physics worker) refuses. The
refusal arrives asynchronously and takes back the whole coalesced edit:

- a gizmo drag released in the band is taken back whole;
- a timed rebuild during a run of arrow-key nudges (or typing) that lands in the band takes back
  the whole run.

## Decisions

The lap rule (`lapsWithoutCrossing`) is pure and already in the main bundle (#160), so the
builder can see the band before asking the worker.

1. **Gizmo release**: when a drag in a woven scene is released with the dragged stick lapping
   another, the release moves to the nearest clear spot instead: for Move, the nearest point on
   the drag grid (10 mm snapped, 0.5 mm free) within 2 cm, ties going on in the direction of the
   drag; for Turn, the nearest angle on the drag grid (15° snapped, 0.5° free) within 30°. The
   status line says it was moved clear. If nothing within reach is clear, the field-run rule (2)
   applies.
2. **Field runs (nudges, typing, and a drag with no clear spot nearby)**: a step that lands in
   the band is still recorded (the field shows the typed value), but the timed rebuild waits
   while the scene laps. If the run ends in the band (Enter/blur, selecting another stick, any
   other action, Settle), only the steps since the last clear one are taken back, with a status
   message naming the two sticks; the world then rebuilds the last clear description.
3. **Duplicate for steep bends (part 2)**: not fixed here. Every preset already plans every
   Duplicate and Add stick; the remaining case needs either a crossing-spacing heuristic that
   may disagree with `planWeave`'s bend check or a round trip to the worker. The pinned test in
   `scene-crossings.test.ts` stays; recorded in the PR and a comment on the issue.

## Phase 1: Pure helpers (headless)

- [x] `sceneLap(scene)` / `stickLaps(scene, id)` in `src/sim/scene-crossings.ts`: the first
      pair lapping without crossing in a woven scene (none in a plain one).
- [x] `clearDragRelease(...)` in `src/ui/gizmo-drag.ts`: the nearest clear move or turn.

## Phase 2: Builder wiring (`src/ui/builder.ts`)

- [x] Field runs remember their last clear description; timed rebuilds wait while the present
      laps; ending the run falls back to the last clear one.
- [x] Every path that ends a run (field done, select, discrete commit, Settle, drag) goes through
      the fallback.
- [x] Gizmo release snaps clear before rebuilding.

## Phase 3: Tests

- [x] Vitest: `sceneLap`/`stickLaps` on `crowdedWeave()` (in band 6.0 cm laps, 5.7/6.2 do not,
      plain scene never laps).
- [x] Vitest: `clearDragRelease` — snapped release at 6.0 cm goes to 7.0 when dragged rightward
      and 5.0 leftward; free release lands just outside the band; clear release unchanged;
      turn case; nothing clear within reach → undefined.
- [x] E2E (`e2e/builder.spec.ts`): in the crowded weave, arrow-nudging stick 5's X across the
      band ends past it (not taken back), and a field run that ends in the band keeps the last
      clear value.

## Phase 4: Independent review

- [ ] Separate review agent (fresh context) reviews the full diff: correctness, missed
      requirements, tests, regressions, security, performance, accessibility.
- [ ] Address significant findings (or record why not).

## Phase 5: Verification

- [ ] `npm run verify` passes; affected e2e specs pass.
