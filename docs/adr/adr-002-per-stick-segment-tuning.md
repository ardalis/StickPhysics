---
title: ADR 002 - Per-Stick Segment Count and Bend Inertia From a Joint-Frequency Limit
weight: 2
---

- **Date:** 2026-11-29
- **Status:** Proposed

## Context

[ADR 001](adr-001-jolt-segmented-stick-bending.md) §2 and §4 set every stick to N = 9 segments,
bend-axis inertia × 10, and a fixed 3840 Hz substep rate (`FRAME_DT = 1/240`, `SUBSTEPS = 16` in
`src/sim/world.ts`). Those numbers were measured only for the **standard** stick
(114 × 10 × 2 mm). [#21](https://github.com/ardalis/StickPhysics/issues/21) asked whether they
hold for the other presets in `STICK_PRESETS` (`src/sim/stick-definition.ts`): jumbo
(150 × 18 × 1.8 mm) and mini (65 × 6 × 1.5 mm).

The substep is limited by the stiffest mode, one hinge's natural frequency ω = √(k/I_z), with
k = EI/ℓ and I_z a box segment's bend-axis inertia times the scale s:

```text
ω² = E·t² / (s·ρ·ℓ²·(ℓ² + t²))   ⇒   ω ∝ t·N² / (L²·√s)   (width cancels)
```

At N = 9 × 10, jumbo's joints run at 0.52× the standard stick's ω, and mini's at **2.29×**. ADR 001
found that Jolt goes unstable abruptly below a threshold rate, so mini at the ADR 001 defaults was
expected to fail at 3840 Hz.

Since #8, `mapStickToSim(def, options)` in `src/sim/stick-mapping.ts` takes `segmentCount` and
`bendInertiaScale` from `STICK_SIM_TUNING` unless the caller overrides them. Before this change,
every preset therefore got 9 × 10.

### Measurements

The scenarios were the three-point bend (span ≈ 0.88 L, load scaled to δ ≈ 2.6% of the span,
ζ = 0.5, 1.5 s), the release (press mid-span down by 5% of the span, hold, remove one roller, ζ =
0.05), and a drop followed by 5 s of rest on the ground. They ran headless in Vitest through
`createStick` and the fixtures in `src/sim/testing/stick-fixtures.ts`, with 20 velocity steps.
"Unstable" means the stick was still moving after settling (solver KE above 1e-4 of the load's
work, against ~1e-11 when stable).

**Three-point bend** (error vs. F·L³/(48·EI); ω/ω_std is the joint frequency relative to the
standard stick at 9 × 10):

| Preset   | Config      | ω/ω_std | 3840 Hz  | 1920 Hz  |
| -------- | ----------- | ------- | -------- | -------- |
| Standard | N = 5, × 10 | 0.31    | −5.3%    | −5.2%    |
| Standard | N = 7, × 10 | 0.61    | −3.0%    | −3.0%    |
| Standard | N = 9, × 10 | 1.00    | −2.0%    | unstable |
| Standard | N = 11, ×10 | 1.48    | unstable | unstable |
| Jumbo    | N = 9, × 10 | 0.52    | −2.6%    | −1.9%    |
| Jumbo    | N = 11, ×10 | 0.78    | −1.8%    | unstable |
| Jumbo    | N = 13, ×10 | 1.08    | −1.2%    | unstable |
| Mini     | N = 5, × 10 | 0.72    | −5.7%    | −5.7%    |
| Mini     | N = 7, × 10 | 1.39    | −3.5%    | −3.5%    |
| Mini     | N = 9, × 10 | 2.29    | unstable | unstable |
| Mini     | N = 7, × 20 | 0.99    | −3.5%    | –        |
| Mini     | N = 9, × 50 | 1.02    | −2.5%    | –        |

The validation tests use round spans (100, 130 and 55 mm) and measure −2.0%, −2.5% and −3.8% at
the shipped tunings (mini at 7 × 19.45). Static deflection does not depend on the inertia scale.

**Release** at 3840 Hz: stored energy (the model's Σ½kθ²) against beam theory 24·EI·δ²/L³ at the
**commanded** press depth, and peak kinetic energy minus the work gravity did as the stick fell,
relative to the stored energy:

| Preset   | Config      | Stored / theory | Peak KE / stored |
| -------- | ----------- | --------------- | ---------------- |
| Standard | N = 9, × 10 | 45.2 / 48.0 mJ  | 58%              |
| Jumbo    | N = 9, × 10 | 46.3 / 47.7 mJ  | 54%              |
| Mini     | N = 7, × 20 | 19.2 / 21.3 mJ  | 41%              |
| Mini     | N = 5, × 10 | 19.7 / 21.3 mJ  | 25%              |
| Mini     | N = 9, × 10 | 19.0 / 21.3 mJ  | 63%              |

Most of the stored-energy shortfall is contact slop, not the model. The press and both rollers
sink in, so the held deflection is 0.11–0.16 mm short of the commanded depth. Against the
**measured** deflection, the shipped tunings store +0.4% (standard), +0.4% (jumbo) and +1.7%
(mini) of beam theory, and that is what the validation test checks. At those tunings the peak KE
is 58%, 54% and 43% of the stored energy.

Every unstable bend configuration also overshot on release: 115–500% of the stored energy at
1920 Hz, or with N ≥ 11. ADR 001's 100.1% for the standard stick is the raw KE peak. Raw KE
includes gravity's work, which for the 3.2 g jumbo stick falling for 0.5 s is as large as the
stored energy (a raw "153%"), so release tests subtract it.

**Rest:** every configuration with ω/ω_std ≤ 1 settled flat and then moved less than 1 µm, and
slower than 10 µm/s, over 5 s.

The measurements also turned up a fixture bug. The old `addRoundedSupport`, a 45° box with a
3 mm convex radius, sat 1.24 mm above its nominal top. Jolt collides a box by its sharp corners
once a contact penetrates, which resting contacts do within the slop. The fixture is now a real
capsule roller, and with it the standard stick reproduces ADR 001's numbers (−2.0%, 45.2 mJ).

## Problem Statement

What segment count and bend-inertia scale should each stick get, so that every preset, and any
custom stick, stays stable at the one global 3840 Hz substep rate and within 10% of beam theory?

## Decision

`simTuningFor(def)` in `src/sim/stick-mapping.ts` picks a stick's default segment count and
bend-inertia scale. `mapStickToSim` uses it whenever the caller gives no override.

1. **Joint-frequency ceiling.** `MAX_JOINT_FREQUENCY` is the joint frequency of the standard
   stick at N = 9 × 10 (≈ 1.67e4 rad/s, h·ω ≈ 4.4 at 3840 Hz), the configuration ADR 001
   validated. Every stick's default tuning keeps `jointFrequency(params)` = √(k/I_z) at or below
   it.
2. **Prefer segments, then inertia.** Start from the largest odd N ≤ `STICK_SIM_TUNING.segmentCount`
   (9). For each N, `bendInertiaScaleFor(def, N)` is the scale that brings ω down to the ceiling,
   and never less than 10. Take the first N, going down by 2, whose scale is at most
   `STICK_SIM_TUNING.maxBendInertiaScale` (20). N stays odd so that one segment sits at mid-span
   under a centred load or press.
3. **Fallback.** If even N = 3 needs more than × 20 (very short, thick custom sticks), use
   N = 3 with whatever scale it needs. Stability comes before spin fidelity.
   Replaced by [ADR 003](adr-003-stick-value-limits.md): past × 80 this fallback released more
   energy than it stored, so a stick that needs it is now rejected.
4. **Overrides.** An explicit `segmentCount` and/or `bendInertiaScale` option still wins. Given
   only `segmentCount`, the scale follows rule 2 for that N.

Results: standard and jumbo get **N = 9 × 10** (unchanged), and mini gets **N = 7 × 19.45**. The
3840 Hz substep rate, the world settings and `STICK_SIM_TUNING.largeSceneSegmentCount` do not
change. This amends ADR 001 §2's "N = 9 segments by default" for sticks other than the standard
and jumbo presets.

## Options Considered

### Option 1: Per-scene substep rate set by the stiffest stick

Raise `SUBSTEPS` for any scene that contains a mini stick, so that h·ω stays at the standard
stick's value: 2.3 × 3840 ≈ 8.8 kHz for mini at 9 × 10, more with margin, since the stability
threshold is abrupt.

**Rejected because:** the substep rate is global to a `PhysicsWorld`, so a single mini stick would
slow every other body in the scene by 2.3× or more. ADR 001 already puts a 5-stick bomb at about
0.3× real time. It would also make the scene's cost depend on its stiffest stick, and the loop
(#7) and simulation controls (#11) assume one fixed rate.

### Option 2: Per-preset segment count only (inertia fixed at × 10)

The largest odd N with ω ≤ ω_max at × 10. Mini gets N = 5 (ω/ω_std = 0.72).

**Rejected because:** at N = 5 the mini stick is the least accurate preset (bend −5.7% vs. −3.5%),
and it released the least energy (25% vs. 41%). It is no better for spin: × 10 at N = 5 adds
(s − 1)/N² = 36% to the stick's spin inertia, against 38% for 7 × 19.45. A custom stick that needs
fewer than 3 segments would also be left with no rule.

### Option 3: Per-stick inertia scale only (N fixed at 9)

Mini at N = 9 with × ≈ 52.

**Rejected because:** it adds (52 − 1)/81 ≈ 63% to the mini stick's spin inertia about its width
axis, so a released mini stick would spin far slower than a real one. ADR 001 accepted 11% for the
standard stick. ADR 001 also left large scales (× 30, × 100) with unmeasured release behaviour.

### Option 4: Joint-frequency ceiling, segments first, inertia capped at × 20 (chosen)

Rules 1–4 above. The rule covers every preset and any custom stick from one measured reference,
keeps the global rate, and leaves the two presets that were already stable unchanged.

## Rationale

The measurements show that the joint frequency predicts stability well. Every configuration at
or below ω_std was stable at 3840 Hz, in bend, release and rest. Standard N = 11 at 1.48× was not.
The threshold is not exact (mini N = 7 × 10 at 1.39× and jumbo N = 13 at 1.08× still passed the
bend), so the ceiling is set at the one configuration ADR 001 fully validated rather than at
the edge.

Within the ceiling, more segments mean better accuracy: −3.5% at N = 7 vs. −5.7% at N = 5 for
mini. They also give a smoother release. The inertia scale is the cheaper lever, but each × adds
(s − 1)/N² to the stick's spin inertia, so it is capped at 20, about the same spin cost as N = 5
× 10. Deflection under a static load does not depend on the inertia scale, so accuracy depends on
N alone.

## Consequences

### Positive

- Every preset is validated in `src/sim/stick-validation.test.ts` at its default tuning, at
  3840 Hz. Three-point bend and cantilever within 10% of beam theory (actual: 0.4–3.8%), release with
  peak KE ≤ 1.05× stored, and 5 s at rest.
- No change for the standard or jumbo sticks, the world timestep, or any scene that uses them.
- Custom sticks from `createStickDefinition` get a stable tuning automatically.
- Fewer segments make mini sticks cheaper (7 bodies instead of 9).

### Negative

- **Mini sticks spin slower than real after release.** × 19.45 at N = 7 adds about 38% to the
  stick's moment of inertia about its width axis (standard: 11%). The mitigation is the cap of
  × 20. If this matters for #15 (launch), raise the global rate for mini-only scenes instead.
- **Mini is less accurate than standard** (bend −3.8% vs. −2.0%; stored energy +1.7% vs. +0.4%).
  Both are well inside the tolerances.
- **The rule is anchored to one measured configuration.** If ADR 001's settings change
  (substeps, velocity steps, the standard preset), `MAX_JOINT_FREQUENCY` changes with them
  and the presets need to be re-measured. The validation tests catch a regression, not a better
  setting.
- **Long-stick jitter floor.** In the zero-g cantilever the jumbo stick keeps about 1e-10 J of
  steady jitter (up to 2.6e-7 of the load's work, tip ≈ 0.3 mm/s), whatever the load, ζ or N, so
  the test bounds its residual KE
  at 1e-6 of the load's work instead of 1e-8. It grows with the substep rate, and it does not
  appear in contact scenarios. Tracked in [#34](https://github.com/ardalis/StickPhysics/issues/34).

## Future Considerations

- Woven sticks may get fewer segments than this rule picks, so that a crossing fits on one
  segment ([ADR 004's #99 amendment](adr-004-twisting-joints-for-woven-sticks.md#amendment-crossings-fit-on-one-segment-99)):
  jumbo sticks are woven on N = 7. Fewer segments only lower the joint frequency, so the ceiling
  still holds.

- `largeSceneSegmentCount` (N = 7 at 1920 Hz) has the same problem at half the rate. When #17
  wires it in, apply the same ceiling with the reference measured at 1920 Hz.
- If #17 moves physics to a worker with more headroom, a higher global rate would let mini use
  N = 9 × 10 again. Re-measure with the validation tests.

## Related Links

- Issue [#21](https://github.com/ardalis/StickPhysics/issues/21), plan
  [`docs/plans/2026-11-29-issue-021-preset-validation.md`](../plans/2026-11-29-issue-021-preset-validation.md)
- [ADR 001](adr-001-jolt-segmented-stick-bending.md) (amended §2 default N)
- [#8](https://github.com/ardalis/StickPhysics/issues/8) (stick definition and mapping),
  [#9](https://github.com/ardalis/StickPhysics/issues/9) (flexible stick and validation tests),
  [#34](https://github.com/ardalis/StickPhysics/issues/34) (long-stick jitter floor)
