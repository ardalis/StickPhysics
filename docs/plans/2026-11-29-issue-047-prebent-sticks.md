# Issue #47: Builder — start sticks pre-bent so they can be woven over and under

Issue: https://github.com/ardalis/StickPhysics/issues/47 (part of story #3, found in #12)
Branch: `feat/47-prebent-sticks`.

## Context gathered

- The builder (#12) places straight sticks from a `SceneDescription`; over/under comes only from
  height and tilt. Spawning straight sticks that overlap makes the contact solver push them apart.
- #13 (`src/sim/weave.ts`) already builds bent, twisting-joint sticks: it plans a degree-5
  centreline polynomial per stick (least Σ∫h''²), lays segments on it (`posesOnProfile`), and
  loads the weave by ramping rest angles from the built shape to straight (`Weave.tension`).
  ADR 004: woven sticks need twisting joints (`torsion: true`); the hold is proven at ζ = 0.5;
  holding at play damping is #61.
- `scene-file.ts` is at version 1 with an empty migration table built for this.
- #14 (presets) and #61 (flutter) touch `weave.ts` in parallel: changes there stay additive.

## Decisions

- **Bend description:** `StickPose.bend?: readonly BendPoint[]`, each `{ at, offset }` in sim
  units (cm): `at` along the stick from its centre, `offset` along the stick frame's +y
  (thickness axis; up for an untilted stick). Absent or empty = straight. Optional so code that
  builds poses (presets, tests) keeps compiling.
- **Shape:** the least-bending degree-5 polynomial through the points (weave.ts's bending
  measure and penalty). Three or more points bend the stick; with fewer it stays straight on its
  pose and is built with hinges (the points are kept for the next edit; see review below). New module
  `src/sim/bend-profile.ts` (Jolt-free, so the UI can use it); its profile has `WeaveProfile`'s
  shape and is laid out with weave.ts's `posesOnProfile`.
- **Validation:** at most 6 points, |at| ≤ L/2, points ≥ 5 mm apart, |offset| ≤ 50 mm, slope
  ≤ 30° everywhere (the height-function model), peak bending stress σ = E·κ·t/2 ≤ birch's
  modulus of rupture (`MODULUS_OF_RUPTURE_PA`). The ground check uses the bent outline.
- **Spawning:** a bent stick is built straight, then moved onto the shape (weave.ts's approach)
  with joint targets 0, so it stores ≈ EI·κ²·L/2 and straightens if free. Bent sticks use
  twisting joints (ADR 004); straight sticks keep hinges, so existing builder scenes are unchanged.
- **Settle loads bent sticks gently:** for each stick held and bent at build, Settle sets the rest
  angles to the built shape and ramps them to straight over 0.5 s (weave.ts's smoothstep), and
  settling lasts at least ramp + 1.5 s (ADR 004's settle time). Reset/restore re-apply the ramp
  state like damping and held.
- **Save files:** version 2 writes `pose.bend`; migration 1 → 2 adds `bend: []`.
- **UI:** a "Bend" group in the stick editor: up to 6 rows of "Along" and "Offset" (mm) number
  fields with arrow-key nudges, a remove button per row, and "Add bend point" (placed in the
  largest gap, at the current shape's offset so the shape does not jump).

## Phase 1 — Bend model (headless)

- [x] `bend-profile.ts`: `fitBendProfile`, `bendHeightAt/SlopeAt/CurvatureAt`, `bendErrors`,
      `bentMinimumHeight`
- [x] `StickPose.bend` + validation in `poseErrors`; `minimumHeight` accounts for the bend
- [x] Unit tests: interpolation, straight for ≤ 2 points, stress / slope / spacing errors

## Phase 2 — Spawning bent sticks

- [x] weave.ts (additive): export `posesOnProfile`, `placeSegments`; add `createStickOnProfile`
- [x] `DemoScene` builder builds bent sticks with twisting joints
- [x] `SceneSettler` ramps held bent sticks' rest angles during settling
- [x] Vitest: stored energy of a spawned arc vs EI·κ²·L/2 (documented tolerance); a held bent stick
      stays bent; released alone it straightens
- [x] Vitest: a 3 × 3 basket weave described through the builder's `SceneDescription` settles via
      `SceneSettler` and holds for 5 s

## Phase 3 — Save/load v2

- [x] `SCENE_FILE_VERSION = 2`, read/write `pose.bend`, migration 1 → 2
- [x] Tests: round trip with a bend, v1 file loads straight, bad bends rejected

## Phase 4 — Builder UI

- [x] `builder-format.ts`: bend field specs, display/patch helpers (unit tested)
- [x] `builder-panel.ts` + `index.html`: Bend group, nudges, add/remove
- [x] `builder.ts`: callbacks, undo coalescing per field
- [x] e2e: add bend points to a stick, the description records them

## Phase 5 — Independent review

- [x] Fresh-context agent reviews the full diff (correctness, AC, tests, security, performance,
      accessibility)
- [x] Address significant findings (or record why not)

Review findings and what was done:

1. _Medium — 1–2 point bends skipped the slope check, moved/tilted the stick rigidly (up to an
   84° line, 51 cm off the ground with Lift 0) and silently switched it to twisting joints._
   Fixed: fewer than 3 points leave the stick straight on its pose with hinges
   (`isStraight`), "Add bend point" puts new points on the straight line until the stick bends;
   test added.
2. _Low — the builder weave hold runs at settling damping; the app returns to play damping after
   Settle._ Not changed: ADR 004's hold is proven at ζ = 0.5 and play-damping flutter is #61.
   Stated in the test and the PR.
3. _Low — the Settle ramp's interaction with Reset/snapshots was untested._ Fixed: a test resets
   to a mid-ramp save and to the initial state, plus a no-ramp control.
4. _Low — bends could crowd share links._ Fixed: a straight stick writes no `bend`, points are
   written to 1 µm, and the largest-scene share test now bends all 40 sticks through 6 points
   (4 194 of 8 000 characters).
5. _Low — curve math duplicated from weave.ts._ Not changed: weave.ts imports Jolt and
   `scene-description.ts` must not; folding weave.ts onto `bend-profile.ts` is a refactor of a file
   other branches are editing. Noted in the PR.

- Minor a11y, inherited from the pose fields: a bend rejected by validation is announced in the
  status line but its input is not marked `aria-invalid`. Left as the existing fields behave.

## Phase 6 — Verification

- [ ] `npm run verify` clean
- [ ] `npm run test:e2e` clean
- [ ] Merge origin/main, re-verify, open PR `Closes #47`
