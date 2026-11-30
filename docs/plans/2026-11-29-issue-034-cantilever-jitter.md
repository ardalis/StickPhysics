# Issue #34: The steady jitter floor of long (150 mm) sticks in the zero-g cantilever

Issue: [#34](https://github.com/ardalis/StickPhysics/issues/34) (part of story #1; found in #21).

## Problem

In the zero-gravity cantilever test (`src/sim/stick-validation.test.ts`: segment 0 kinematic, a
ramped tip load on the last segment, ζ = 0.5), the jumbo stick keeps a steady residual kinetic
energy of about 1e-10 J (up to 2.6e-7 of the load's work) and never comes to rest. The standard
and mini sticks reach about 4e-10. #21 set the jumbo bound to 1e-6 instead of
`RESIDUAL_KE_RATIO` (1e-8) and opened this issue to find the cause.

## Outcome

**Found and fixed.** Jolt skips a body's rotation step whenever |ω|·h ≤ 1e-6 rad
(`Body::AddRotationStep`), while its linear velocity still integrates. At 3840 Hz that drops
every spin under 3.84 mrad/s, and a resting stick's segments turn relative to each other at
1–2.6 mrad/s. `PhysicsWorld.step` now applies the skipped rotation itself after each substep. The
jumbo cantilever comes to rest (KE ratio at most 2.5e-12, was up to 2.6e-7), the test goes back
to `RESIDUAL_KE_RATIO` for every preset, and it gains a check that the tip stops moving (under
1 µm in 0.5 s; measured at most 0.03 µm).

How the cutoff produced each symptom the issue lists:

1. **Velocity that never becomes motion.** At rest, the segments keep a small relative spin about
   the hinge axis. Its rotation is dropped, but the matching linear velocity still moves the
   segment centres, so every substep the joints open a little (spin × half-segment × h ≈
   1.6 mrad/s × 0.83 cm × 2.6e-4 s = 0.0035 µm) and the position (Baumgarte) solve closes them
   again. Often the two cancel **bit for bit**: the positions stay the same from frame to frame
   while `linearVelocity()` reads 0.1 mm/s. That velocity was the whole residual of the standard
   and mini sticks (≈ 4e-10). Hinge damping cannot remove it, because the hinge angles it would
   act on never change.
2. **A µm-scale limit cycle on long sticks.** When the cancellation is not exact (jumbo, or a
   standard-section stick lengthened to 150 mm), the leftover drives the first bending mode: the
   tip moves about 5 µm peak to peak at about 20 Hz, indefinitely. The cutoff is a dead zone, a
   nonlinearity that can sustain small oscillations a linear damper would remove, and the
   amplitude is about the same for any load, ζ (0.05–1) and N (7–11).
3. **Growth with the substep rate.** The cutoff in angular velocity is 1e-6/h: 1.92 mrad/s at
   1920 Hz (mostly below the segments' spin, so it integrates and the stick is quiet),
   3.84 mrad/s at 3840 Hz, 7.68 mrad/s at 7680 Hz (more of the spin dropped, more jitter).
4. **Not float position precision.** Moving the setup to x + 1000 cm changes nothing, because the
   cutoff is on ω·h, not on position.

Why long sticks: the same per-joint opening, summed over a longer lever, moves the tip further.
Not the stiffness: a standard stick widened or thinned stays quiet, as the issue found.

Did it matter for gameplay? The motion did not: 5 µm at the tip is a fraction of a pixel at any
zoom that shows the whole stick (about 0.1–0.3 mm per pixel). But the cutoff applies to every
body, not only cantilevers: before the fix, any body turning slower than 3.84 mrad/s did not turn
at all, which matters for slow creep and settling. It also matters for sleeping (#13): Jolt's
default `mPointVelocitySleepThreshold` is 0.03, which in sim units is 0.3 mm/s, and settled jumbo
sticks read 0.1–0.5 mm/s at the tip before the fix.

The independent review found the cutoff (see Phase 3). The first version of this plan concluded
"a solver tug of war with no robust fix"; its measurements below are right, but they show the
effect, not the cause.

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
| standard (114 mm)        | 4.2e-10           | 4.2e-10        | 4.2e-10 | 0               | 0           | frozen (unintegrated spin only) |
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

(y + 100 cm changes the pattern, 135 of 360 frames frozen, but not the size.)

**The clamp: ruled out.** A dynamic clamp segment with 1e9× the mass and inertia instead of a
kinematic one: mean 7.5e-8, max 2.5e-7, 7.7 µm range. Same as the kinematic clamp.

**The load: ruled out.** No load at all, with the stick bent by giving each hinge a target angle
of −0.005 rad instead: 3.8e-11 J mean, 5.7 µm range, the same absolute energy. With no load and
a straight stick (target 0) everything is exactly 0.

**The inertia scale: changes it, not the cause.** Bend inertia × 20: 5.9e-9, frozen.

**Velocity iterations: ruled out.** 10, 20 and 40 velocity steps give the same numbers (mean
8.2e-8, 8.0e-8, 8.0e-8), so it is not an unconverged velocity solve.

**Substep rate:**

| Substeps     | mean    | max     | tip path | tip y range |
| ------------ | ------- | ------- | -------- | ----------- |
| 8 (1920 Hz)  | 7.3e-10 | 7.3e-10 | 0        | 0 (frozen)  |
| 16 (3840 Hz) | 8.0e-8  | 2.6e-7  | 299 µm   | 5.1 µm      |
| 32 (7680 Hz) | 5.8e-7  | 1.4e-6  | 847 µm   | 8.0 µm      |

**Position correction.** Baumgarte β and the position-step count decide whether the dropped
rotation and the position solve cancel exactly (frozen) or leak into the limit cycle:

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

The frozen rows still have a KE ratio of 3e-9 to 6e-8: velocity the position solve undoes every
substep.

With 16 position steps (frozen state), switching the position steps off for one frame moves the
tip 1.011 µm against the v·dt = 1.010 µm its velocity implies, and the joint gaps grow from
0.07–0.13 µm to 0.13–0.26 µm. The anchors' relative velocity across every joint is under
0.005 µm/s while the hinges spin relative to each other at 0.2–1.7 mrad/s, and the hinge angles do
not change at all. So integration opens the joints even though the velocities satisfy them: the
spin is not being integrated.

### The cause: Jolt's rotation cutoff

A free box in zero gravity, given a spin ω about z and stepped for 1 s, then its rotation angle
read back:

| Substep rate | ω (mrad/s) | ω·h       | angle after 1 s |
| ------------ | ---------- | --------- | --------------- |
| 1920 Hz      | 1.0, 1.8   | ≤ 9.4e-7  | 0               |
| 1920 Hz      | 3.6–8.0    | ≥ 1.9e-6  | ω·t (correct)   |
| 3840 Hz      | 1.0–3.6    | ≤ 9.4e-7  | 0               |
| 3840 Hz      | 4.0–8.0    | ≥ 1.04e-6 | ω·t             |
| 7680 Hz      | 1.0–7.5    | ≤ 9.8e-7  | 0               |
| 7680 Hz      | 8.0        | 1.04e-6   | ω·t             |

The angular velocity is unchanged after 1 s: Jolt keeps reporting the spin and never applies it.

### The fix, and its effect

After each substep, `PhysicsWorld.step` rotates every dynamic body with 0 < |ω|·h ≤ 1e-6 by
ω·h, as Jolt's `AddRotationStep` would (`q ← Δq·q`, renormalized), through
`BodyInterface.SetRotation`. Faster bodies are left to Jolt, with a 1e-5 relative margin below
the cutoff so float rounding of |ω| cannot apply a rotation twice. It runs after that substep's
position solve instead of before it, which makes no measurable difference at under a µrad per
substep.

Cantilever, default settings (jumbo unless named), with the fix:

| Variant                 | KE ratio mean | max     | tip y range |
| ----------------------- | ------------- | ------- | ----------- |
| baseline (was 8.0e-8)   | 9.0e-13       | 2.5e-12 | 0.02 µm     |
| N = 7                   | 2.3e-14       | 1.2e-13 | 0           |
| N = 11                  | 7.3e-12       | 1.6e-11 | 0.02 µm     |
| ζ = 0.05                | 6.8e-13       | 2.0e-12 | 0.02 µm     |
| ζ = 1                   | 1.0e-12       | 2.9e-12 | 0.01 µm     |
| 0.1 N load              | 1.3e-12       | 3.3e-12 | 0           |
| no load, −0.02 rad bend | 3.5e-13       | 3.5e-13 | 0           |
| 1920 Hz                 | 9.3e-12       | 2.1e-11 | 0.03 µm     |
| 7680 Hz (was 5.8e-7)    | 4.4e-14       | 4.4e-14 | 0           |
| standard (was 4.2e-10)  | 7.3e-12       | 1.6e-11 | 0.02 µm     |
| mini (was 3.3e-10)      | 1.9e-12       | 4.8e-12 | 0.01 µm     |

Doubling the rotation of every slow body (the harness's own copy on top of the world's) made
the mini stick blow up; the 1e-6 relative margin below the cutoff makes sure the boundary can
never double it.

Jolt's position solve drops rotation corrections under 1e-6 rad the same way
(`SubRotationStep`). The fix leaves that alone, and the results above show it does not matter
here.

**The weave flutter (#61) has the same cause.** The 3 × 3 basket weave (#13, ADR 004), settled at
ζ = 0.5 and then held 5 s at ζ = 0.05: without the fix the largest stick KE jumps to 3e-6 J and
segments move 1.4 mm; with it the KE stays under 1.3e-12 J and nothing moves more than 0.3 µm (the
same at ζ = 0.15). Switching `weave.test.ts` to play damping and checking releases (#15) are #61's
own tasks, so this PR only reports it there.

Cost: with 10 standard sticks stacked on a slab, one simulated second took 5.4–5.6 s wall with
the fix and 5.1–5.4 s without (Node, single thread), about 5%, mostly the `SetRotation` call for
each resting body every substep.

### Solver-setting fixes tried first (rejected)

Each was run on the jumbo cantilever with N = 7 and 11, ζ = 0.05 and 1, a 0.1 N load, a no-load
bend of −0.02 rad per hinge, and at 7680 Hz:

| Fix               | Result                                                                          | Why not                                                                                                                                                                                                                         |
| ----------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| β = 0.1 globally  | frozen in 5 of 7, but **10 µm** with the −0.02 rad bend                         | not robust, and β also corrects every contact                                                                                                                                                                                   |
| β = 0.05 globally | quiet in 6 of 7, but **18 µm** at ζ = 0.05 (the play setting); 18 µm at 7680 Hz | not robust; slower contact correction                                                                                                                                                                                           |
| 8 position steps  | frozen in 6 of 8, 4.8 µm at N = 11 and 6.0 µm at 7680 Hz                        | not robust                                                                                                                                                                                                                      |
| 16 position steps | frozen in all 8                                                                 | 8× the position iterations for every island (contacts included, since a constraint's override applies to its whole island); the KE ratio stays at 3e-8 to 1.8e-7 (the dropped spin), so the test bound could not tighten anyway |
| Bend inertia × 20 | frozen at the default settings                                                  | already ADR 002's ceiling for stiff sticks; adds spin inertia to every stick                                                                                                                                                    |
| 1920 Hz substeps  | frozen                                                                          | ADR 001/002 need 3840 Hz for the stiff joints                                                                                                                                                                                   |

None of these removes the dropped spin, so none let the KE bound go back to 1e-8. 16 position
steps stop the motion in every case tried but cost far more than the fix above.

## Decision

- Apply the rotation Jolt skips (`JOLT_MIN_ROTATION_STEP`, `integrateSkippedRotations` in
  `world.ts`) for every dynamic body, since the cutoff is not specific to sticks.
- `stick-validation.test.ts`: drop the per-preset `cantileverResidualKe` (jumbo 1e-6) and use
  `RESIDUAL_KE_RATIO` for every preset; add `CANTILEVER_REST_MOTION`: the tip's y range over
  0.5 s after settling stays under 1 µm, as in the drop-and-rest test. Measured at most 0.03 µm;
  before the fix the jumbo stick measured 5 µm, which fails it.
- `world.test.ts`: a free box spinning at 1, 3, 5 and 100 mrad/s turns by ω·t in 1 s, either side
  of the 3.84 mrad/s cutoff. Without the fix, 1 and 3 mrad/s fail (no rotation at all).
- ADR 001: a "Negative" consequence noting the cutoff and the workaround, so an engine upgrade
  re-checks it.
- Comment on #13: the cutoff, and that settled sticks no longer report a spurious 0.1–0.5 mm/s.

## Assumptions

- Jolt's cutoff is 1e-6 on |ω·h| (`Body::AddRotationStep`, `jolt-physics` 1.1.2). It was measured
  above rather than read from the source, since the package ships only the WASM. If an upgrade
  removes the cutoff, the fix would rotate slow bodies twice: `world.test.ts` then fails (a
  doubled rotation misses ω·t by 100%).
- No `stick-body.ts` change (coordination with #13).

## Phases

### Phase 1: Investigate

- [x] Build a scratch harness (cantilever setup, many variants) and measure each candidate from
      the issue.
- [x] Separate actual motion (position changes) from solver velocity.
- [x] Find the stage that cancels the velocity (position steps off for one frame).
- [x] Try solver-setting fixes across N, ζ, load, bend and substep rate.
- [x] Find the cause: Jolt's rotation cutoff (from the review), confirmed with a free box.

### Phase 2: Fix and test

- [x] `world.ts`: apply the skipped rotation after every substep.
- [x] `world.test.ts`: slow-rotation test either side of the cutoff (fails without the fix).
- [x] `stick-validation.test.ts`: every preset back to `RESIDUAL_KE_RATIO`; add the tip-motion
      check (jumbo fails it without the fix).
- [x] ADR 001: consequence bullet.
- [x] Measure the cost (≈ 5% with 10 stacked sticks).
- [x] Delete the scratch harness.

### Automated tests

- Unit/physics (Vitest): `src/sim/world.test.ts` (slow rotation, 4 cases) and
  `src/sim/stick-validation.test.ts` (cantilever KE back to 1e-8 for every preset, plus tip motion
  under 1 µm). The rest of the suite (rest stability, incline creep, release energy, press points,
  builder settle) runs unchanged and passes with the fix. No e2e: nothing in the UI changes.

### Phase 3: Independent review

- [x] A separate agent (fresh context) reviewed the first version (documentation only). It found
      that Jolt skips rotation steps under 1e-6 rad, confirmed it with a probe, and showed it
      explained every measurement better than the float-precision story. Its other findings (the
      16-position-step wording, the pixel claims, the weak failure example for the motion check)
      applied to text this version replaces.
- [x] A second review of the fix: no blocking problems; it confirmed the quaternion order, the
      #61 result, the cost (≈ 4%: 49 µs on a 1168 µs substep with 10 sticks, 44 µs of it
      `SetRotation`) and that the new tests fail without the fix.
- [x] Addressed: a tilted-start case in the slow-rotation test (an upright start cannot tell
      Δq·q from q·Δq); the #61 measurement above and a comment on #61; the margin cut to 1e-6
      relative and the band inside it documented; the position-solve cutoff noted.
- [x] Recorded, not changed: `SetRotation` turns a body about its origin, not its centre of mass.
      Every body is a centred box or capsule, so the doc comment states the assumption instead of
      adding a `SetPositionAndRotation` call. `SetRotation` may also reset Jolt's sleep timer;
      sleeping is off, so this goes to #13 in the comment there. No cheaper approach: skipping
      inactive bodies saves nothing with sleeping off.

### Phase 4: Verify and ship

- [x] `npm run verify` passes.
- [x] Merge `origin/main`, push `fix/34-cantilever-jitter`, open a PR with `Closes #34`.
- [ ] Comment on #13 and #61 with the finding.
