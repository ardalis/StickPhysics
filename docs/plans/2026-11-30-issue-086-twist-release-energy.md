# Issue #86: stiff edge sticks lose most of their release energy on twisting joints

Issue: https://github.com/ardalis/StickPhysics/issues/86 (labels `task`, `physics`; found in #62,
ADR 005). GitHub closed it by mistake when #90 merged (#90's body mentions #86 next to a closing
keyword), so it was reopened.

## Findings (reproduced before any code change)

All headless, at the world defaults (3840 Hz, 20 velocity steps), with `stick-bounds.test.ts`'s
release (span 88% of the length, press 5% of the span, +x roller removed after 1 s). "Peak" is
peak KE (physical inertia) less gravity's work, over stored Σ½kθ², sampled every substep.

**Reproduced.** Stiffest allowed stick: hinges 0.48, twist joints 0.080. Shortest, narrowest,
thinnest and lightest: 0.177 against 0.094. Standard stick forced to N = 3: 0.227 against 0.226.

**The issue's candidates:**

- _Twist-joint frequency against the substep._ Ruled out. `twistInertiaScale` already keeps
  √(k_t/I_x) at or below `MAX_JOINT_FREQUENCY` (h·ω_twist 1.0–4.4 for the sticks tried), and the
  bend frequency is the same on both joints.
- _Motor/spring formulation of the six-DOF joint._ Ruled out. Released with no contacts at all
  (press and both rollers removed), hinges, hinges with × 10 long-axis inertia and twist joints give
  the same peak to three digits (stiffest 0.005, narrow 0.022, standard 0.296), at 3840 Hz and at
  256 substeps. A six-DOF joint with twist locked loses the energy as well (0.106).
- _Damping on more axes._ Ruled out: ζ = 0 gives the same numbers (0.080).

**The mechanism: the twist joint's long-axis inertia, through the contacts.**

| Stiffest allowed stick (N = 3)         | Peak / stored |
| -------------------------------------- | ------------- |
| Hinges (long-axis inertia × 1)         | 0.482         |
| Hinges, long-axis inertia × 3          | 0.143         |
| Hinges, long-axis inertia × 10         | 0.104         |
| Twist joints, long-axis inertia × 1    | 0.443         |
| Twist joints, long-axis inertia × 3    | 0.143         |
| Twist joints (× 10, the ADR 004 floor) | 0.080         |

At equal inertia the two joints give the same release. The long-axis inertia does not enter a
planar bend, but it does enter the contacts: the press and the roller touch the stick at points
across its width, and an off-centre contact point has a lever arm about the long axis.

It only matters at N = 3 because there the release is under-resolved. The default tuning gives
a stick three segments only when it is stiff, so its joints run at h·ω ≈ 2.5–4.4. With two joints,
the mode that carries the release is near that frequency, and the stick springs free within one
or two substeps, so the launch is whatever one substep's contact impulses give it. That result
depends on solver details: 80 velocity steps give the stiffest stick 0.022 on twist joints, and
the hinge's 0.48 is an overshoot (its solver-inertia energy reaches 1.2 × stored). Converged at
256 substeps, both joints give 0.164–0.169 (stiffest) and 0.315–0.316 (narrow). At N ≥ 5 or at low
h·ω, the release takes several substeps and twist joints come close to hinges (within 1–7% at
N = 7–9 and at low h·ω, about 30% lower at N = 5 at the ceiling):

| Stick                                  | N   | h·ω         | Hinges        | Twist           |
| -------------------------------------- | --- | ----------- | ------------- | --------------- |
| Standard forced to N = 3, t = 2 / 5 mm | 3   | 0.49 / 1.21 | 0.227 / 0.138 | 0.226 / 0.130   |
| Default-tuned N = 3 sticks (14 tried)  | 3   | 2.5–4.4     | 0.18–0.51     | **0.069–0.143** |
| N = 5 at the ceiling, 10 / 30 mm wide  | 5   | 4.36        | 0.420 / 0.436 | 0.308 / 0.300   |
| Mini (default)                         | 7   | 4.36        | 0.495         | 0.460           |
| Standard (default)                     | 9   | 4.36        | 0.690         | 0.688           |

The inertia cannot be lowered for N = 3 sticks instead. ADR 004's × 10 floor keeps the weave at
rest, and narrow sticks need more than the floor for the twist ceiling (× 14.6 for the narrow edge
stick, × 78 for a 3 mm wide stick at the thickness limit).

## Decision

Restrict twisting joints to sticks with at least 5 segments (`MIN_TWIST_SEGMENT_COUNT`): with
fewer, `mapStickToSim` builds hinges even when `torsion: true` is asked, and `params.torsion`
reports `false`. The default tuning gives N = 3 only to stiff sticks (h·ω ≳ 2.2 by ADR 002's
rule), and every one tried loses its release on twist joints. An explicit `segmentCount: 3`
override at low h·ω would be fine on twist joints, but nothing outside tests uses one, and a
rule on N alone is easier to state and check than one on h·ω. Every preset (N = 7 or 9) is
unaffected.

Trade-off: a woven or builder-bent stick with N = 3 (very short or very stiff custom sticks)
cannot twist, so it meets crossings edge to face and a weave of such sticks may roll apart
(ADR 004). That is preferred over a stick that loses most of its stored energy when it is
released.

## Phases

### 1. Claim and plan

- [x] Reopen #86 (closed in error by #90), assign, `agent-assigned` label, ownership comment
- [x] Reproduce and find the mechanism (above)
- [x] This plan

### 2. Implement

- [x] `MIN_TWIST_SEGMENT_COUNT = 5` in `src/sim/stick-mapping.ts`; `mapStickToSim` turns
      `torsion` off below it. Update the `StickSimOptions.torsion` and `StickSimParameters.torsion`
      comments.
- [x] Update the comments that say bent and woven sticks always get twisting joints
      (`demo-scene.ts`, `weave.ts`).

### 3. Tests (Vitest, headless)

- [x] `stick-mapping.test.ts`: `torsion: true` on N = 3 (the stiffest allowed stick, and an
      explicit `segmentCount: 3` / `4`) maps to hinges with no twist values; N = 5 keeps
      twisting joints.
- [x] `stick-bounds.test.ts`: twist-joint variants of #41's release check for every edge stick
      (`sim: { torsion: true }`), including the stiffest allowed stick, with the same bounds
      (0.1 < peak / stored < 1.05), and a check of which joint each one got.
- [x] `stick-bounds.test.ts`: release on twisting joints of a stick at the joint-frequency
      ceiling with the fewest segments that keeps them (N = 5).
- [x] `demo-scene` / builder: a bent custom stick that tunes to N = 3 is built on hinges; a bent
      preset stick keeps twisting joints.

### 4. Docs

- [x] ADR 005 amendment (#86): the measurements and the N ≥ 5 rule; ADR 004's Open Issues line.
- [x] `stick-physics-domain` skill: the joint model line.

### 5. Independent review

- [x] Review of the full diff by a separate agent (fresh context): correctness, missed
      requirements, test gaps, regressions, security, performance, accessibility.
- [x] Address significant findings (or record why not, below).

### 6. Verify

- [x] Merge `origin/main`; `npm run verify` passes.
- [ ] Push, open the PR with `Closes #86`.

## Review notes

A separate agent reviewed the full diff and found no correctness problems: the fallback sits in
`mapStickToSim`, which every path (`createStick`, `buildWeave`, `createStickOnProfile`) goes
through, every `SegmentedStick` branch reads `params.torsion` rather than the option, nothing
persists `torsion`, and the refactored #41 release check asserts what it did before. Addressed:

- The edge sticks' twist-joint release now asserts which joint each stick got, and its title
  says twisting joints are asked for (the two N = 3 sticks release on hinges).
- The N = 5 ceiling stick is checked with `stickSimulationErrors`.
- The plan said twist joints "match" hinges at N ≥ 5; it now gives the numbers (about 30% lower
  at N = 5 at the ceiling), and ADR 005's amendment says that residual loss is accepted.
- The `MIN_TWIST_SEGMENT_COUNT` comment says its numbers were sampled every substep, unlike the
  test; ADR 005 says h·ω ≳ 2.2 is the bound and 2.5–4.4 the measured range.

Not addressed: the reviewer suggested a follow-up issue for weaves of three-segment custom sticks,
which now get hinges and may roll apart. No weave of such sticks was observed to fail, so per the
instructions (new issues only for real defects) it is recorded in ADR 005's consequences and the
PR description instead.
