# Issue #62: Decide whether twisting joints become the default stick model

Issue: [#62](https://github.com/ardalis/StickPhysics/issues/62) (task, physics; story #1).
Found during #13 / [ADR 004](../adr/adr-004-twisting-joints-for-woven-sticks.md), whose Option 2
deferred this decision here.

## Scope and assumptions

- The issue asks for measurements, a decision and an ADR that amends ADR 001 §2. Changing the
  default only happens if twist joints pass every existing validation at acceptable cost.
- "Pass" means the existing tests pass unchanged with `torsion` defaulting to true, except tests
  that check the default itself or the mapping's numbers (those change by definition).
- Measurements run headless in Vitest at the world defaults (3840 Hz, 20 velocity steps). Cost is
  measured on this machine with other worktrees running, so it is reported as best-of-N
  interleaved runs, not a single run.

## Phase 1: Measure (done before writing code)

- [x] Run the whole `src/sim` suite with `torsion` defaulting to true (temporary edit in
      `mapStickToSim`, reverted). This needed `MAX_JOINT_FREQUENCY` and `bendInertiaScaleFor` to
      map with `torsion: false`, or the module does not load (the twist branch reads
      `MAX_JOINT_FREQUENCY` while it is being defined).
- [x] Beam theory (`stick-validation.test.ts`): three-point bend and cantilever, every preset.
- [x] Release (`press-points.test.ts`, `stick-bounds.test.ts`): peak KE / stored, launch.
- [x] Rest, incline, presets, bend limits, prebent sticks, weave, demo and builder scenes.
- [x] #70 off-centre bend (`axial-offset.test.ts`).
- [x] Cost per substep: a joint-dominated scene (40 free standard sticks, 320 joints) and
      contact-dominated ones (basket weave, a 10- and 40-stick pile).

## Phase 2: Decide and record

- [x] Decision: **keep hinges as the default**; twist joints stay opt in where ADR 004 uses them
      (weaves and builder-bent sticks). Reasons in ADR 005.
- [x] Write ADR 005 (amends ADR 001 §2, resolves ADR 004 Option 2 / Open Issue), add it to the
      ADR index, and point ADR 001 and ADR 004 at it.
- [x] Document precisely where each joint is used in `StickSimOptions.torsion`'s comment.
- [x] Update the `stick-physics-domain` skill's joint-model note.
- [x] File the one real defect found (stiff N = 3 sticks lose most of their release energy on
      twist joints, which the builder can create) as a `task` + `physics` issue under story #3.

## Phase 3: Automated tests

The decision keeps behaviour unchanged, so no existing test changes. Added:

- [x] Unit (`stick-mapping.test.ts`, "is a bend frequency, the same for twisting joints"): a
      twisting joint's bend frequency equals the hinge's for every preset at its tuning, and
      equals `MAX_JOINT_FREQUENCY` for the standard stick, so ADR 002's rule holds for both.
- [x] Benchmark `src/sim/stick-joints.bench.ts` (`npm run bench`, not part of verify): hinge vs.
      twist joint cost per frame on 40 free sticks, a 40-stick pile and the basket weave, so the cost
      numbers in ADR 005 can be reproduced.
- [x] The default is hinges: already pinned by `stick-body.test.ts` ("maps k_t = G·J/ℓ and
      scales the long-axis inertia only when asked"); no new test needed.

## Phase 4: Independent review

- [x] Review of the full diff by a separate agent (fresh context): correctness of the ADR's
      claims against the code, missed requirements, test gaps, security, performance and
      accessibility. It found no significant problems and spot-checked the three-point bend and
      edge-stick release numbers (they matched). No security, performance or accessibility
      concerns.
- [x] Addressed every finding:
  - The issue's many-stick pile was missing from the cost table: added a 40-stick pile scene to
    the bench and its numbers to ADR 005.
  - The centre-press spin row said "passes" for hinges: now ≈ 300 rad/s (the test's record),
    and the ADR says which spin measure each figure is.
  - The full-suite count predated the #85 merge: re-ran on the merged branch (441 of 454; the
    one new failure, #85's small poke, was a 5 s timeout under load and passes alone with twist
    joints as the default).
  - The new unit test now also checks the twist mode's own frequency against the ceiling.
  - `stick-bounds.test.ts`'s release comment said 0.39–0.74; the measured range is 0.15–0.74.
  - Wording: the sag asymmetry is not attributed to the twist; five branches, not three;
    "woven and bent sticks" rather than "where sticks cross" (title, Decision, skill, ADR 001);
    the cost table no longer mixes measures; long prose lines rewrapped.
  - The bench tests get an explicit 600 s timeout (the pile setup takes about a minute on a
    loaded machine, and one run hit the default limit).

## Phase 5: Verification

- [ ] `npm run verify` (typecheck, lint, format check, unit tests, build) passes.
- [ ] `npm run test:e2e` passes.
- [ ] Push `feat/62-twist-joint-default`, open a PR with `Closes #62`.
