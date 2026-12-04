# Issue #160: Builder Duplicate and Add stick land on another stick in woven scenes

Issue: https://github.com/ardalis/StickPhysics/issues/160 (story #3, follow-up to #149)
Branch: `fix/160-builder-duplicate-add-placement`

## Problem

Since #149, `planWeave` refuses a woven layout where two sticks overlap in plan view without
crossing. Two builder actions land there on their own:

- **Duplicate** (`duplicateStick`) always offsets the copy along +z, so a copy of a stick along z
  (a basket-weave column) lies along its original.
- **Add stick** (`addStick`) puts the new stick at x = 0, z = last stick's z + width + 1 cm, which
  in `crowdedWeave()` and a 2×2 basket lands on an existing stick.

## Decisions / assumptions

- **Duplicate** offsets the copy at right angles to the source's heading (its stick-frame z axis
  in plan: `(sin yaw, cos yaw)`), by the same width + 1 cm as before. For an unturned stick that
  is +z, as now, so plain-scene behaviour for sticks along x is unchanged.
- **In a woven scene only**, both actions then search for a clear spot: a candidate is clear when
  it overlaps no other stick in plan view without crossing it (the exact #149 test:
  `planOverlap` > `OVERLAP_TOLERANCE` for a pair that does not cross within both sticks).
  Duplicate tries 1, −1, 2, −2, … offsets beside the original; Add stick keeps stepping along
  +z from its usual spot. Candidates stay within `MAX_HORIZONTAL_OFFSET`; if none is clear, the
  first candidate is used and the builder refuses it as today.
- Plain scenes keep Add stick's placement unchanged (heights and the #49 overlap warning handle
  them).
- The search is pure data in `src/sim` (no Jolt, no DOM), so the UI can use it.
- **The drag/nudge band (3rd bullet)**: out of scope for this PR. It needs a UI design decision
  (snap a release out of the band vs. rebuild nudges only on release) and touches the gizmo and
  field-edit paths, not placement. Filed as a follow-up issue.

## Phase 1: Placement (sim, pure)

- [ ] `duplicateStick`: offset at right angles to the heading.
- [ ] A clear-placement search for woven scenes, used by `duplicateStick` and `addStick` (when no
      pose is given).
- [ ] Update doc comments.

## Phase 2: Tests (Vitest, headless)

- [ ] Unit: Duplicate of a turned stick lands beside it (perpendicular offset), plain scene.
- [ ] Builder-level: for each woven preset layout (3×3 and 2×2 basket with standard, jumbo and
      mini sticks; `crowdedWeave`), Duplicate of **every** stick and Add stick, after
      `syncCrossings`, pass `planWeave` (via `weaveDesignFromDescription`).
- [ ] Replace the #149 test that expected a column's Duplicate to be refused.
- [ ] Existing Add stick tests (basket checkerboard continuation) still hold.

## Phase 3: Follow-up issue

- [ ] File the drag/nudge band as a new `task`, `ui` issue linked to story #3.

## Phase 4: Independent review

- [ ] Separate review agent (fresh context) reviews the full diff against #160: correctness,
      missed requirements, test gaps, regressions, security, performance, accessibility.
- [ ] Address all significant findings (or record why not, below).

## Phase 5: Verification

- [ ] `npm run verify` passes (typecheck, lint, format, unit tests, build).
- [ ] `npm run bake:settled` not needed (no physics change); `settled-states.test.ts` passes.

## Review notes

(filled in after review)
