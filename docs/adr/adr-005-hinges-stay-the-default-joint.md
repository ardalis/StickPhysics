---
title: ADR 005 - Hinges Stay the Default Joint, Twisting Joints Only for Woven and Bent Sticks
weight: 5
---

- **Date:** 2026-11-29
- **Status:** Proposed
- **Amends:** [ADR 001](adr-001-jolt-segmented-stick-bending.md) §2 (the joint model), and
  settles [ADR 004](adr-004-twisting-joints-for-woven-sticks.md)'s Option 2
- **Amended:** 2026-11-30, [#86](https://github.com/ardalis/StickPhysics/issues/86): sticks with
  fewer than 5 segments get hinges even where twisting joints are asked for (see the
  [Amendment](#amendment-twisting-joints-need-five-segments-86))

## Context

[ADR 001](adr-001-jolt-segmented-stick-bending.md) §2 joins a stick's segments with
`HingeConstraint`s that bend about the width axis and lock twist.
[ADR 004](adr-004-twisting-joints-for-woven-sticks.md) added an opt-in alternative,
`StickSimOptions.torsion` (`src/sim/stick-mapping.ts`). It builds each joint as a
`SixDOFConstraint` (`createTwistJoint` in `src/sim/stick-body.ts`) with a bend spring (k = EI/ℓ)
and a twist spring (k_t = GJ/ℓ, G = E/16), and gives each segment × 10 long-axis inertia. Woven
sticks need it: on hinges every weave rolled apart. It is on in `buildWeave` (`src/sim/weave.ts`)
and for the builder's bent sticks (`buildDescription` in `src/sim/demo-scene.ts`, through
`createStickOnProfile`). Everything else uses hinges, and so does every validated test.

ADR 004 rejected twisting joints as the default "for now", because the change would alter the
model behind ADR 001's release numbers, ADR 002's tuning rule and the #9 / #21 / #41 / #70
validation tests. [#62](https://github.com/ardalis/StickPhysics/issues/62) asks for those to be
re-measured. One joint model would also be simpler than two code paths.

### Measurements

All headless in Vitest, at the world defaults (3840 Hz, 20 velocity steps). For the full-suite
run, `mapStickToSim` was edited to default `torsion` to true; the edit was reverted afterwards.
That edit also showed `MAX_JOINT_FREQUENCY` and `bendInertiaScaleFor` mapping through the twist
branch, which reads `MAX_JOINT_FREQUENCY` while it is being defined, so the module failed to
load. Both now map with `torsion: false` explicitly. The bend frequency does not depend on twist.

**The `src/sim` suite with twist joints as the default** (run on this branch after merging #85's
explosion triggers, before #81 and #88): 441 of 454 tests pass, 13 fail. One failure is #85's small-poke test timing
out at 5 s in the loaded full run; run alone, `explosion.test.ts` passes 9 of 9 with twist joints
as the default, the poke taking 2.3–2.5 s on either model. Five
of the failures only check the default or the mapping's numbers (long-axis inertia × 10, the
default is hinges, damping set on the hinge, ½kθ² without the twist term), so they would change
by definition. The other seven are behaviour changes:

| Check (test file)                                         | Hinges (default)      | Twist joints                | Bound      |
| --------------------------------------------------------- | --------------------- | --------------------------- | ---------- |
| 3-point bend deflection vs. theory, standard / mini (#21) | −2.0% / −3.8%         | −2.0% / −3.8%               | 10%        |
| 3-point bend left/right sag difference, standard          | 0.52% of mid sag      | **1.27%**                   | 1%         |
| 3-point bend left/right sag difference, mini              | 0.08%                 | **2.2%**                    | 1%         |
| Twist in that planar bend (should be 0)                   | ≤ 0.01 mrad           | 0.01–0.4 mrad               | none       |
| Stored energy at the press depth, standard / jumbo        | 452 / 463 (sim units) | 457 / 472 (+1.2% / +2.0%)   | none       |
| #70 off-centre bend, N = 9, u = 6 mm: sim vs. closed form | ≤ 0.11 pp             | **1.1 pp** (−3.2% vs −4.2%) | 0.3 pp     |
| Twist in the off-centre bend                              | ≤ 0.01 mrad           | 1.2–3.7 mrad                | none       |
| #70 control: 6 mm off centre at μ_eff = 0.008             | thrown off            | **held** (moved 0.07 mm)    | slides out |
| Centre-press launch, peak segment spin in 3 s (#10)       | ≈ 300 rad/s (test)    | **49 rad/s**                | > 50       |
| Edge stick release, stiffest allowed (#41)                | 0.39 of stored        | **0.07**                    | > 0.1      |
| Edge stick release, shortest/narrowest/thinnest (#41)     | 0.15                  | **0.09**                    | > 0.1      |

These pass unchanged with twist joints: the cantilever for every preset, the 5 s rest drop, the
incline, bend limits, the prebent sticks, the weave, the demo and builder scenes, equilibrium,
restitution and the contact-force readout.

**Release.** The standard stick's centre-press release in the press-point scene is about the same:
peak (KE + gravity change) / stored is 0.38 on hinges and 0.37 on twist joints, and the stick
rises 118 cm against 115. It spins differently, though. In the table, peak spin is the fastest
segment's |ω| at any time in the 3 s after release, landing included (the test's comment records
≈ 300 rad/s on hinges). In the flight itself, without the ground (a separate probe), each
segment's peak spin about its own long axis falls from 16 to 5 rad/s (the × 10 long-axis
inertia), while its spin about the bend axis is unchanged at 15 rad/s.

In #41's release setup (span 88% of the length, pressed 5% of the span, one roller removed),
the presets' peak KE / stored is about the same (standard 0.58 against 0.58, jumbo 0.54 against
0.52, mini 0.42 against 0.38). The two N = 3 edge sticks are not: on twist joints most of their
energy is gone within 2 substeps of the release. The standard stick forced to N = 3 does not
lose it (0.227 against 0.226), so N = 3 alone is not the cause. That defect also affects twist
joints where they are used now:
[#86](https://github.com/ardalis/StickPhysics/issues/86).

**Cost** (`src/sim/stick-joints.bench.ts`, `npm run bench`; one frame is 1/240 s, 16 substeps).
The machine was loaded by other worktrees (≈ 46% CPU), so the numbers are noisy. Mean time per
frame, range over four to six bench runs (one run hit a load spike of over 300 ms per frame and is
left out):

| Scene                                                  | Hinges     | Twist joints |
| ------------------------------------------------------ | ---------- | ------------ |
| 40 free sticks, no contacts (320 joints)               | 48–53 ms   | 46–52 ms     |
| A pile: 40 sticks dropped onto the ground, after 1 s   | 77–88 ms   | 74–83 ms     |
| Basket weave on the ground (six sticks), while loading | 7.3–9.7 ms | 7.2–8.5 ms   |

In every bench run the two joints are within the noise (±5%) of each other. A separate probe of
the free-stick scene, the best of 8 interleaved runs of 30 frames each, put twist joints 11–66%
slower per substep (hinges 1.87–2.77 ms, twist joints 2.65–3.11 ms over five probes). The whole
`src/sim` suite took 116 s with twist joints against 109 s with hinges. So cost does not decide
this either way. In a scene of joints only, a six-DOF joint costs up to about two thirds more
than a hinge; in a bomb, contacts dominate. (On hinges the weave rolls apart, so its contacts
differ from the twist-joint weave's; the weave row compares whole scenes, not joints.)

## Problem Statement

Should every stick use twisting joints, so there is one joint model, or should twisting joints
stay limited to the sticks that need them?

## Decision

1. **Hinges stay the default** (`StickSimOptions.torsion` defaults to false). ADR 001 §2's hinge,
   ADR 002's tuning rule and every validated test keep the model they were measured with.
2. **Twisting joints are used only for woven and bent sticks**: in `buildWeave` (unless the
   caller passes `torsion: false`) and for the builder's bent sticks, which are laid to be woven
   (`buildDescription` → `createStickOnProfile`), whether or not they end up crossing anything.
   A straight stick stays on hinges even where it lies across a weave. Straight sticks, the
   press-point scenes and the presets use hinges. `StickSimOptions.torsion`'s comment says so.
   Since #86, only for sticks with at least 5 segments (`MIN_TWIST_SEGMENT_COUNT`; see the
   [Amendment](#amendment-twisting-joints-need-five-segments-86)).
3. **Both code paths stay.** `SegmentedStick` keeps its two branches (`setDampingRatio`,
   `setRestAngles`, `jointDampings`, `jointEnergies`) and `createStick` its two constraint
   builders.
4. **The joint-frequency ceiling is a hinge quantity.** `MAX_JOINT_FREQUENCY` and
   `bendInertiaScaleFor` map with `torsion: false` explicitly, whatever the default.

## Options Considered

### Option 1: Twisting joints for every stick, with the tests updated

**Rejected because:** the changes it makes are model artefacts, not better physics. A centred
three-point bend is planar and should not twist at all. On twist joints it twists by up to
0.4 mrad, its mirror symmetry breaks (2.2% for mini; the cause is not pinned down, see Open
Issues), and it adds 1–2% to the energy stored at
a given press depth. Off centre it twists by up to 3.7 mrad, which changes #70's off-centre
energy curve so the measured mechanism no longer matches its closed form, and the stick holds
where the model says it must slide. The × 10 long-axis inertia that ADR 004 needs for weaves
cuts a released stick's roll by about 3×. The edge sticks' release loses most of its energy
(#86). Single sticks gain nothing: nothing in a single-stick scene makes a stick twist.

### Option 2: Twisting joints for every stick in the builder

**Rejected because:** it has the same artefacts as Option 1 for the builder's straight sticks,
which do not cross anything until a user weaves them, and the builder's bent sticks already get
twisting joints.

### Option 3: One six-DOF constraint type for every stick, with twist locked unless woven

This would remove the dual code path (a `SixDOFConstraint` with RotationX fixed instead of a
`HingeConstraint`).

**Not chosen now because:** Jolt solves a six-DOF constraint's locked rotation with different
constraint parts from a hinge's, so it is a new model too, and it would need the same full
re-validation, which #62 did not cover. The duplication it removes is five small branches in
`stick-body.ts`. It remains possible later
(Future Considerations).

### Option 4: Hinges by default, twisting joints for woven and bent sticks (chosen)

As in the Decision. Every validated number stays valid, and weaves keep what they need.

## Rationale

The full-suite run separates what twist joints change from what they leave alone. Bending
accuracy, rest and the weave hold are the same on both models. What changes is what a planar
single stick does: it twists and rolls where it should not. That is fine for a woven stick, whose
crossings make it twist anyway, but not for a stick ADR 001 and ADR 002 validated without twist.
One model would be simpler, but it would mean accepting worse single-stick behaviour and a known
release defect (#86) to remove three branches of code.

## Consequences

### Positive

- No behaviour change: the presets, ADR 001's release numbers, ADR 002's rule and the #9, #10,
  #21, #41 and #70 tests keep the model they were measured with. Work in progress on other
  branches (#14 presets, #15 explosion, #67 settle) is unaffected.
- `MAX_JOINT_FREQUENCY` no longer depends on the twist default, so a later change to it cannot
  break the module.
- `src/sim/stick-joints.bench.ts` makes the cost comparison repeatable.

### Negative

- **Two joint models stay**, and every new joint feature needs both branches. Mitigation:
  `stick-body.test.ts` covers both for damping, rest angles and energy.
- **A scene with woven and straight sticks mixes models.** A straight stick dropped onto a weave
  stays on hinges and cannot twist to lie flat on a sloped stick. Mitigation: the builder's bent
  sticks already use twist joints. Revisit if straight sticks are woven in (#14).
- **Twist joints are validated by the weave tests only.** The planar-bend twist and #86 are
  known defects of the opt-in path, not just reasons it is not the default.

## Open Issues

- ~~[#86](https://github.com/ardalis/StickPhysics/issues/86): stiff N = 3 sticks lose most of their
  release energy on twist joints, which the builder can create.~~ Resolved: such sticks get hinges
  (see the [Amendment](#amendment-twisting-joints-need-five-segments-86)).
- Where the spurious twist in a planar bend comes from: the six-DOF constraint solving its
  locked width-wise bend (RotationY) and its bend (RotationZ) together, or its swing-twist split.
  It is a few mrad and stores < 0.2% of the bend energy, so no issue is filed for it.

## Future Considerations

- Revisit with Option 3 if the two code paths start to diverge in more than damping and rest
  angles, or once #86 is fixed and the planar-bend twist is understood. The full-suite run with
  the default flipped is the test: everything except the five definition checks should pass.
- Re-run `stick-joints.bench.ts` on a quiet machine, or in the browser (#17), before relying on
  the cost numbers.

## Amendment: Twisting Joints Need Five Segments (#86)

**The defect.** In #41's release (`stick-bounds.test.ts`), the two edge sticks the default
tuning gives three segments released 0.07 and 0.09 of their stored energy on twisting joints,
against 0.39 and 0.15 on hinges. The builder lays every bent stick on twisting joints, whatever
its definition, so a short, stiff custom stick released there exploded far more weakly than its
stored energy says.

**Cause.** Measured headless at the world defaults, as peak (KE − gravity's work) / stored,
sampled every substep. The plan
[`docs/plans/2026-11-30-issue-086-twist-release-energy.md`](../plans/2026-11-30-issue-086-twist-release-energy.md)
has every run.

- _Not the twist frequency._ `twistInertiaScale` keeps every twist axis at or below
  `MAX_JOINT_FREQUENCY` (h·ω 1.0–4.4 for the sticks tried), and the bend frequency is the same on
  both joints.
- _Not the six-DOF joint's springs or damping._ Released with no contacts at all (press and both
  rollers removed), hinges, hinges with × 10 long-axis inertia and twisting joints give the same
  peak to three digits, at 3840 Hz and at 256 substeps. ζ = 0 changes nothing, and a six-DOF joint
  with twist locked loses the energy too (0.106).
- _The long-axis inertia, through the contacts._ For the stiffest allowed stick, hinges given the
  twisting joints' long-axis inertia lose the energy the same way (× 1: 0.482, × 3: 0.143,
  × 10: 0.104), and twisting joints given the hinges' (× 1) keep it (0.443). The press and the
  roller touch the stick at points across its width, which have a lever arm about the long axis,
  so this inertia changes the contact impulses.
- _Why only at N = 3._ The default tuning gives a stick three segments only when it is stiff, so
  its joints run at h·ω ≈ 2.5–4.4. With two joints the release mode is near that frequency, and the
  stick springs free within one or two substeps. Its launch is whatever one substep's contact
  impulses give it, and that depends on solver details. Neither joint gets it right at 3840 Hz.
  Converged at 256 substeps, both give 0.16–0.17 (stiffest allowed) and 0.32 (narrowest). At
  3840 Hz hinges give 0.48 (their solver-inertia energy overshoots to 1.2 × stored) and 0.18,
  and twisting joints 0.08 and 0.09. More velocity steps make twisting joints lose more (80
  steps: 0.02).

| Stick                                   | N   | h·ω         | Hinges        | Twisting joints |
| --------------------------------------- | --- | ----------- | ------------- | --------------- |
| Standard forced to N = 3, t = 2 / 5 mm  | 3   | 0.49 / 1.21 | 0.227 / 0.138 | 0.226 / 0.130   |
| Sticks the default tuning puts at N = 3 | 3   | 2.5–4.4     | 0.18–0.51     | **0.069–0.143** |
| N = 5 at the ceiling, 10 / 30 mm wide   | 5   | 4.36        | 0.420 / 0.436 | 0.308 / 0.300   |
| Mini (default)                          | 7   | 4.36        | 0.495         | 0.460           |
| Standard (default)                      | 9   | 4.36        | 0.690         | 0.688           |

The 14 default-tuned N = 3 sticks were 40–120 mm long, 3–30 mm wide and at 30–100% of the
thickness the stiffness ceiling allows. The inertia cannot simply be lowered for them. ADR 004's
× 10 floor keeps the weave at rest, and narrow sticks need more than the floor for the twist
ceiling alone (× 14.6 for the narrowest edge stick).

**Decision.** `mapStickToSim` builds hinges for a stick with fewer than `MIN_TWIST_SEGMENT_COUNT`
(5) segments even when `torsion: true` is asked, and `StickSimParameters.torsion` reports what was
built. This covers `buildWeave` and the builder's bent sticks. The rule is on N rather than on
h·ω, because the default tuning only gives N = 3 to stiff sticks (h·ω ≳ 2.2 by ADR 002's rule,
since N = 5 would need more than × 20; the 2.5–4.4 above is the measured range), and only tests
set N explicitly. Every preset (N = 7 or 9) is unchanged. At N = 5 at the ceiling twisting joints
still release about 30% less than hinges (0.30 against 0.43); that is accepted, since it is well
above #41's bound and a stick needs to be long, wide and at the stiffness ceiling to get there.

**Consequences.** A woven or builder-bent stick with three segments cannot twist. Where it crosses
another stick it meets it edge to face, and a weave of such sticks may roll apart, as every weave
did on hinges (ADR 004). That costs less than a stick that loses most of its energy when it is
released: these are 40–120 mm custom sticks at or near the stiffness ceiling, and none of the
presets. `stick-bounds.test.ts` now runs #41's release on twisting joints for every edge stick
(0.15–0.74; the N ≥ 5 ones keep twisting joints and give 0.47–0.74), and for a stick at the
ceiling with N = 5 (0.17 on twisting joints against 0.22 on hinges, sampled once per frame).

**Not changed.** The N = 3 release is under-resolved on hinges too (0.48 against the converged
0.16 for the stiffest allowed stick). It stays within #41's bounds on the physical kinetic energy
that the energy accounting uses (ADR 001), so ADR 002's rule stays as it is.

## Related Links

- Issue [#62](https://github.com/ardalis/StickPhysics/issues/62), plan
  [`docs/plans/2026-11-29-issue-062-twist-joint-default.md`](../plans/2026-11-29-issue-062-twist-joint-default.md)
- [ADR 001](adr-001-jolt-segmented-stick-bending.md) §2 (the hinge model),
  [ADR 002](adr-002-per-stick-segment-tuning.md) (the joint frequency ceiling),
  [ADR 004](adr-004-twisting-joints-for-woven-sticks.md) (twisting joints, Option 2)
- [#86](https://github.com/ardalis/StickPhysics/issues/86) (twist-joint release defect), plan
  [`docs/plans/2026-11-30-issue-086-twist-release-energy.md`](../plans/2026-11-30-issue-086-twist-release-energy.md),
  [#70](https://github.com/ardalis/StickPhysics/issues/70) (off-centre bend)
