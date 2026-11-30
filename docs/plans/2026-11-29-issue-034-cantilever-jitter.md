# Issue #34: The steady jitter floor of long (150 mm) sticks in the zero-g cantilever

Issue: [#34](https://github.com/ardalis/StickPhysics/issues/34) (part of story #1; found in #21).

## Problem

In the zero-gravity cantilever test (`src/sim/stick-validation.test.ts`: segment 0 kinematic, a
ramped tip load on the last segment, ζ = 0.5), the jumbo stick keeps a steady residual kinetic
energy of about 1e-10 J (up to 2.6e-7 of the load's work) and never comes to rest. The standard
and mini sticks reach about 4e-10. #21 set the jumbo bound to 1e-6 instead of
`RESIDUAL_KE_RATIO` (1e-8) and opened this issue to find the cause.

## Outcome

**The residual comes from the solver, there is no robust fix, and it does not matter for
gameplay.** The jumbo bound stays at 1e-6, now with the mechanism documented, and the test gains
a check on how much the stick actually moves.

The leftover "kinetic energy" has two parts:

1. **Phantom velocity: velocity that never becomes motion.** At rest, Jolt's velocity solve hands
   the segments a steady velocity (about 1–2.6 mrad/s of relative spin at each hinge, tip
   0.01–0.05 cm/s). The joints' anchor velocities agree with each other to under 0.005 µm/s, so it
   satisfies the velocity constraints. But integrating it opens the joints by about 0.004 µm per
   substep, roughly one float32 ulp of the segments' positions (4.8e-7 cm at 4–8 cm), and the
   position solve (Baumgarte) then moves the bodies back. In many configurations the two cancel
   **bit for bit**: the positions do not change at all from frame to frame while
   `linearVelocity()` reads 0.1 mm/s. Turning the position steps off for one frame moves the tip
   by exactly v·dt (1.010 µm expected, 1.011 µm measured), which shows the position solve is what
   cancels it. The phantom part is present for every preset (it is the standard stick's whole
   4e-10 ratio) and does not decay, since the hinge damping only sees it as a constant velocity
   the position solve keeps undoing.
2. **A µm-scale limit cycle on long sticks.** When the cancellation is not exact (jumbo, or a
   standard-section stick lengthened to 150 mm, at 3840 Hz with 2 position steps), the leftover
   drives the first bending mode: the tip moves about 5 µm peak to peak at about 20 Hz,
   indefinitely, with the same amplitude for any load, ζ (0.05–1) and N (7–11). It is a fixed
   absolute size (set by the per-substep error, not by the load), so its share of the load's work
   grows as the load shrinks. As the issue measured, it grows with the substep rate: the tip's
   peak displacement per substep is about the same at both rates (peak speed × h = 0.12 µm at
   3840 Hz, 0.15 µm at 7680 Hz), so the velocity it implies grows as 1/h.

Why long sticks: the same per-joint error, summed over a longer lever, moves the tip further,
and the per-joint rotation errors add up along the chain. Not the stiffness: a standard stick
widened or thinned stays quiet, as the issue found.

Does it matter for gameplay? No. 5 µm at the tip of a 150 mm stick is 3e-5 of its length,
hundreds of times smaller than a screen pixel at any zoom that shows the whole stick (about
0.1–0.3 mm per pixel). A held bomb does not visibly jitter. Sleeping (#13) would also stop it once
a bomb settles, but #13 should know that a kinetic-energy or velocity threshold sees the phantom
velocity: a settled jumbo stick reads 0.1–0.5 mm/s at the tip. Jolt's default
`mPointVelocitySleepThreshold` is 0.03, which in our sim units is 0.03 cm/s = 0.3 mm/s, right in
that range, so with the default a settled jumbo stick might never sleep.

## Experiments

Scratch harness (not committed): the cantilever test's setup (jumbo, 0.35 N ramped over 0.25 s,
ζ = 0.5, segment 0 kinematic, no gravity), settle 1.5 s, then 1.5 s more while recording the
solver-inertia KE ratio (KE / load work, as the test computes it), the tip's speed, its path
length and its range of position. "Frozen" means the tip position did not change at all from
frame to frame. Defaults: 3840 Hz (16 substeps of a 240 Hz frame), 20 velocity steps, 2 position
steps, Baumgarte β = 0.2 (Jolt's default).

### Candidates from the issue

| Variant                  | KE ratio at 1.5 s | mean (1.5–3 s) | max     | tip path, 1.5 s | tip y range | verdict                         |
| ------------------------ | ----------------- | -------------- | ------- | --------------- | ----------- | ------------------------------- |
| **baseline jumbo**       | 9.3e-8            | 8.0e-8         | 2.6e-7  | 299 µm          | 5.1 µm      | jitters                         |
| standard (114 mm)        | 4.2e-10           | 4.2e-10        | 4.2e-10 | 0               | 0           | frozen (phantom only)           |
| standard section, 150 mm | 1.4e-7            | 6.2e-8         | 2.0e-7  | 270 µm          | 5.4 µm      | jitters (length, not stiffness) |
| mini                     | 3.3e-10           | 3.3e-10        | 3.3e-10 | 0               | 0           | frozen                          |

**Float32 position far from the origin: ruled out.** Moving the whole setup does not change it,
although the ulp at x = 1000 cm is 128× the ulp at the stick's own coordinates:

| Origin                           | mean   | max    | tip y range |
| -------------------------------- | ------ | ------ | ----------- |
| centred at 0 (baseline)          | 8.0e-8 | 2.6e-7 | 5.1 µm      |
| clamp at 0 (stick spans 0–15 cm) | 8.2e-8 | 3.0e-7 | 5.7 µm      |
| x + 100 cm                       | 7.9e-8 | 2.4e-7 | 5.6 µm      |
| x + 1000 cm                      | 7.8e-8 | 2.6e-7 | 5.6 µm      |

(y + 100 cm changes the pattern, 135 of 360 frames frozen, but not the size: the motion is in y,
so that offset coarsens the coordinate that moves.)

**The clamp: ruled out.** A dynamic clamp segment with 1e9× the mass and inertia instead of a
kinematic one: mean 7.5e-8, max 2.5e-7, 7.7 µm range. Same as the kinematic clamp.

**The load: ruled out.** No load at all, with the stick bent by giving each hinge a target angle
of −0.005 rad instead: 3.8e-11 J mean, 5.7 µm range, the same absolute energy. With no load and
a straight stick (target 0) everything is exactly 0: there is nothing to round.

**The inertia scale: changes it, not the cause.** Bend inertia × 20: 5.9e-9, frozen. Like the
substep rate, it changes the per-substep velocity a given position error implies.

**Velocity iterations: ruled out.** 10, 20 and 40 velocity steps give the same numbers (mean
8.2e-8, 8.0e-8, 8.0e-8), so it is not an unconverged velocity solve.

**Substep rate:**

| Substeps     | mean    | max     | tip path | tip y range |
| ------------ | ------- | ------- | -------- | ----------- |
| 8 (1920 Hz)  | 7.3e-10 | 7.3e-10 | 0        | 0 (frozen)  |
| 16 (3840 Hz) | 8.0e-8  | 2.6e-7  | 299 µm   | 5.1 µm      |
| 32 (7680 Hz) | 5.8e-7  | 1.4e-6  | 847 µm   | 8.0 µm      |

**Position correction: the mechanism.** Baumgarte β and the position-step count decide whether
the velocity and position solves cancel exactly (frozen) or leak into the limit cycle:

| β (3840 Hz, 2 position steps) | mean   | tip path                          | tip y range |
| ----------------------------- | ------ | --------------------------------- | ----------- |
| 0.02                          | 1.8e-9 | 22 µm (still settling: net 21 µm) | 21 µm       |
| 0.05                          | 4.2e-9 | 0.2 µm                            | 0.2 µm      |
| 0.1                           | 2.8e-9 | 0                                 | 0 (frozen)  |
| 0.15                          | 5.8e-8 | 247 µm                            | 7.0 µm      |
| 0.2 (default)                 | 8.0e-8 | 299 µm                            | 5.1 µm      |
| 0.3                           | 1.1e-7 | 357 µm                            | 4.1 µm      |
| 0.8                           | 1.9e-7 | 476 µm                            | 3.4 µm      |

| Position steps | mean   | tip path | tip y range                                  |
| -------------- | ------ | -------- | -------------------------------------------- |
| 0              | 2.9e-8 | 145 µm   | 145 µm (joints drift apart, deflection −10%) |
| 1              | 8.6e-8 | 323 µm   | 6.1 µm                                       |
| 2 (default)    | 8.0e-8 | 299 µm   | 5.1 µm                                       |
| 4              | 7.2e-8 | 266 µm   | 5.0 µm                                       |
| 8              | 5.5e-8 | 0        | 0 (frozen)                                   |
| 16             | 2.9e-8 | 0        | 0 (frozen)                                   |

Note that the frozen rows still have a KE ratio of 3e-9 to 6e-8: that is the phantom velocity,
which the position solve undoes every substep.

The decisive check (16 position steps, frozen state): with the position steps switched off for one
frame, the tip moves 1.011 µm against the v·dt = 1.010 µm its velocity implies, and the joint
gaps grow from 0.07–0.13 µm to 0.13–0.26 µm. With them on, nothing moves. At the same time the
anchors' relative velocity across every joint is under 0.005 µm/s, while the hinges spin
relative to each other at 0.2–1.7 mrad/s. So the integration itself opens the joints by about
0.004 µm per substep, about one float32 ulp of the segment positions, and the position solve
closes them again.

### Candidate fixes, and why none is applied

Each was run on the jumbo cantilever with N = 7 and 11, ζ = 0.05 and 1, a 0.1 N load, a no-load
bend of −0.02 rad per hinge, and at 7680 Hz:

| Fix               | Result                                                                          | Why not                                                                                                                                                                                                                |
| ----------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| β = 0.1 globally  | frozen in 5 of 7, but **10 µm** with the −0.02 rad bend                         | not robust, and β also corrects every contact                                                                                                                                                                          |
| β = 0.05 globally | quiet in 6 of 7, but **18 µm** at ζ = 0.05 (the play setting); 18 µm at 7680 Hz | not robust; slower contact correction                                                                                                                                                                                  |
| 8 position steps  | frozen in 6 of 8, 4.8 µm at N = 11 and 6.0 µm at 7680 Hz                        | not robust                                                                                                                                                                                                             |
| 16 position steps | frozen in all 8                                                                 | 8× the position iterations for every island (contacts included, since a constraint's override applies to its whole island); the KE ratio stays at 3e-8 to 1.8e-7 (phantom), so the test bound could not tighten anyway |
| Bend inertia × 20 | frozen at the default settings                                                  | already ADR 002's ceiling for stiff sticks; adds spin inertia to every stick                                                                                                                                           |
| 1920 Hz substeps  | frozen                                                                          | ADR 001/002 need 3840 Hz for the stiff joints                                                                                                                                                                          |

None removes the phantom velocity, so none would let the KE bound go back to 1e-8, and the ones
that stop the real motion everywhere cost performance for a 5 µm effect. The double-precision
Jolt build would be the clean test of the precision part, but `jolt-physics` 1.1.2 does not ship
one.

## Decision

- Keep the jumbo cantilever's KE bound at 1e-6 (≈ 4× over the 2.6e-7 peak) and rewrite its
  comment to state the mechanism.
- Add what gameplay cares about to the cantilever test: after it settles, the tip moves less
  than 25 µm (0.0025 cm) over another 0.5 s, for every preset. Measured: 5.1 µm (jumbo), 0
  (standard, mini). 25 µm leaves about 5× margin and is still several times below anything
  visible. It fails for a stick that is still moving or drifting: with the position steps off, the
  tip drifts 145 µm in 1.5 s.
- Record the finding in ADR 001's consequences (next to the penetration-slop floor) and next to
  the position-step setting in `world.ts`.
- Comment on #13 that a settled jumbo stick reports a phantom tip velocity of 0.1–0.5 mm/s, which
  straddles Jolt's default sleep threshold in sim units (0.3 mm/s), so its sleep threshold needs
  to sit above it.

## Assumptions

- "Does it matter for gameplay" is judged by visible motion. Under 25 µm on screen is far
  below a pixel. Rendering reads positions only, never velocities.
- No `stick-body.ts` change (coordination with #13).

## Phases

### Phase 1: Investigate

- [x] Build a scratch harness (cantilever setup, many variants) and measure each candidate from
      the issue.
- [x] Separate actual motion (position changes) from solver velocity.
- [x] Find the stage that cancels the phantom velocity (position steps off for one frame).
- [x] Try the candidate fixes across N, ζ, load, bend and substep rate.

### Phase 2: Document and test

- [x] `stick-validation.test.ts`: rewrite the jumbo `cantileverResidualKe` comment with the
      mechanism; add the tip-motion check (`CANTILEVER_REST_MOTION`) for every preset.
- [x] `world.ts`: a comment by `numPositionSteps` on why it stays at 2 (#34).
- [x] ADR 001: a "Negative" consequence on the rest-jitter floor of long sticks.
- [x] Delete the scratch harness.

### Automated tests

- Unit/physics (Vitest, `src/sim/stick-validation.test.ts`): the cantilever test checks that
  the tip moves less than 25 µm in 0.5 s after settling, for standard, jumbo and mini, in addition
  to the existing deflection and KE checks. No e2e: nothing in the UI changes.

### Phase 3: Independent review

- [ ] A separate agent (fresh context) reviews the full diff against #34's tasks: are the
      conclusions supported by the numbers, is the new check meaningful and not flaky, any
      security, performance or accessibility concerns.
- [ ] Address all significant findings, or record here why not.

### Phase 4: Verify and ship

- [ ] `npm run verify` passes.
- [ ] Merge `origin/main`, push `fix/34-cantilever-jitter`, open a PR with `Closes #34`.
- [ ] Comment on #13 with the phantom-velocity finding.
