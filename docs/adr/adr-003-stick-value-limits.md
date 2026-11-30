---
title: ADR 003 - Stick Value Limits and a Stiffness Ceiling for Custom Sticks
weight: 3
---

- **Date:** 2026-11-29
- **Status:** Proposed

## Context

Since [#24](https://github.com/ardalis/StickPhysics/issues/24) the stick panel lets a user type
any custom stick, and `stickDefinitionErrors` in `src/sim/stick-definition.ts` checked only signs
and a few relations (thickness ≤ width, μk ≤ μs, restitution 0–1). A length of `1e9` mm, a
Young's modulus of `1e9` GPa or a 0.01 mm thickness went straight to Jolt, and a stick the fixed
3840 Hz substep ([ADR 001](adr-001-jolt-segmented-stick-bending.md)) cannot resolve stops the app
in `failPhysics` ([#41](https://github.com/ardalis/StickPhysics/issues/41)).

[ADR 002](adr-002-per-stick-segment-tuning.md) keeps every stick's hinge frequency
ω = √(k/I_z) at or below the standard stick's (`MAX_JOINT_FREQUENCY`) by picking fewer segments,
then more bend inertia (capped at × 20). Its rule 3 covered sticks that need more than × 20 even
at N = 3 by falling back to N = 3 with whatever scale it took. ADR 002 never measured that
fallback.

### Measurements

Headless, at 3840 Hz with 20 velocity steps, using the two scenarios from
`src/sim/stick-validation.test.ts`: a tilted drop, 2 s to settle and then 5 s at rest (pass:
drift < 1 µm, speed < 10 µm/s), and the release (press mid-span down by 5% of a 0.88 L span, hold,
remove one roller; pass: peak kinetic energy minus gravity's work ≤ 1.05× the stored Σ½kθ²).

Rule 3's fallback, for a 40 × 30 mm stick with E = 30 GPa and ρ = 100 kg/m³:

| Thickness | Tuning  | Rest                          | Release peak / stored |
| --------- | ------- | ----------------------------- | --------------------- |
| 0.77 mm   | 3 × 20  | settled                       | 0.39                  |
| 1.09 mm   | 3 × 40  | settled                       | 0.63                  |
| 1.55 mm   | 3 × 80  | settled                       | **1.40**              |
| 2.2 mm    | 3 × 160 | settled                       | **1.77**              |
| 5 mm      | 3 × 743 | **2.3 mm off flat, 4.8 cm/s** | **2.6**               |

Corners of the field ranges chosen below all settled and released at 0.39–0.78× (300 × 30 × 5 mm
at E = 30, ρ = 1200; 300 × 10 × 0.5 mm at E = 2, ρ = 1200; 40 × 3 × 0.5 mm at ρ = 100; the
standard stick with ζ = 0, ζ = 10, μ = 2). Two cases just outside them did not:

- 300 × 3 × 0.5 mm at E = 1 GPa and ρ = 1500 flopped about on the rollers during the hold
  (kinetic energy 460× the stored energy). E = 1 at ρ = 650, or E = 3 at ρ = 1500, was fine.
- Restitution 1 never settles: with ζ = 0 or ζ = 10 the standard stick was still bouncing at
  90 cm/s after 7 s. Restitution 0.9 settled with ζ = 0, ζ = 10 and μ = 2.

The full table is in the plan,
[`docs/plans/2026-11-29-issue-041-stick-value-bounds.md`](../plans/2026-11-29-issue-041-stick-value-bounds.md).

## Problem Statement

Which custom sticks should the app accept, so that every accepted stick runs stably at the one
global 3840 Hz substep rate, and the user learns the limits before applying?

## Decision

1. **Field ranges.** `STICK_LIMITS` in `src/sim/stick-definition.ts` gives each numeric field a
   range, which `stickDefinitionErrors` enforces with messages that state it (with units):

   | Field               | Range              |
   | ------------------- | ------------------ |
   | Length              | 40–300 mm          |
   | Width               | 3–30 mm            |
   | Thickness           | 0.5–5 mm, ≤ width  |
   | End radius          | 0–15 mm, ≤ width/2 |
   | Density             | 100–1200 kg/m³     |
   | Young's modulus     | 2–30 GPa           |
   | Damping ratio ζ     | 0–10               |
   | Static friction μs  | 0–2                |
   | Kinetic friction μk | 0–2, ≤ μs          |
   | Restitution         | 0–0.9              |

2. **Stiffness ceiling.** A stick is accepted only if ADR 002's rule finds a tuning within
   N ≥ 3 and bend inertia ≤ × 20. This replaces ADR 002's rule 3: `simTuningFor` in
   `src/sim/stick-mapping.ts` throws a `RangeError` instead of falling back.
   `stickSimulationErrors(def)` (the definition errors, plus this rule whenever length,
   thickness, Young's modulus and density are in range) is what the stick panel checks. Its
   message gives the thickest stick allowed for the other values, from `maxThicknessFor(def)`:
   with ℓ = L/3, t_max = ℓ²·√(C·ρ / (E − C·ρ·ℓ²)), where C = 20·ω_max². The value is rounded
   down to the panel's 0.1 mm step.
3. **The panel shows them.** Each input of the stick panel (`src/ui/stick-form.ts`,
   `src/ui/stick-panel.ts`) carries its range as `min`/`max`. The form is `novalidate`, so the
   panel's own messages report out-of-range values.

## Options Considered

### Option 1: A "may be unstable" warning that still applies the stick

The issue suggested this as an alternative. **Rejected because:** past the ceiling the release
gains energy, and at the far end the stick never comes to rest, so "may" understates it. An
explosion that releases more energy than it stored is wrong in a way the user cannot see.

### Option 2: Field ranges only, narrow enough that every corner is stable

**Rejected because:** the stiffness limit depends on four fields together
(ω² ∝ E·t²/(ρ·ℓ²·(ℓ² + t²))). A box that keeps its stiffest corner (shortest, thickest, stiffest,
lightest) under the ceiling would cap thickness at 0.77 mm for every stick, ruling out the
standard 2 mm stick at 40 mm with any E/ρ, or would force a much narrower material range.

### Option 3: Put the stiffness rule in `stickDefinitionErrors`

**Rejected because:** it needs `MAX_JOINT_FREQUENCY` and `STICK_SIM_TUNING`, which live in
`stick-mapping.ts`, and that module imports `stick-definition.ts` (and computes
`MAX_JOINT_FREQUENCY` at load from `STICK_PRESETS`). Calling back into it would be a circular
import, and duplicating the constants would let the two drift. The definition keeps the field
rules; the mapping adds the one that depends on the simulation tuning.

### Option 4: Field ranges plus a stiffness ceiling from ADR 002's cap (chosen)

The ranges cover plausible craft sticks widened for "what if" play, with each edge measured.
The ceiling reuses the cap ADR 002 already validated (mini runs at 7 × 19.45), with about 2×
margin before the first failure at × 80.

## Rationale

The fallback is where custom sticks broke, so the ceiling sits at ADR 002's cap. The field ranges
keep the materials and contacts to values a real stick could have: balsa to dense hardwood,
stirrer to past a tongue depressor, and 0.5 mm thick at the least, 5× the world's 0.1 mm
penetration slop. The two measured failures inside the old checks (a very soft and dense stick,
restitution 1) set the Young's modulus, density and restitution limits.

## Consequences

### Positive

- Sticks at the limits run stably at 3840 Hz in the drop and release scenarios.
  `src/sim/stick-bounds.test.ts` checks six sticks at the edges (the stiffness ceiling, the size
  and material corners, the contact extremes): each settles and holds for 5 s, and releases from
  a 5%-of-span press without gaining energy.
- The user sees each limit on the input and in the message, including the thickest stick the
  current length and material allow.
- A too-stiff stick cannot reach Jolt by another path: `mapStickToSim` throws through
  `simTuningFor`.

### Negative

- **Some real sticks are refused.** A rubber-like stick (E < 2 GPa) and a perfectly elastic one
  are out. The limits are a policy for this simulator, not a physical law.
- **Two error lists.** `stickDefinitionErrors` no longer means "can be simulated";
  callers must use `stickSimulationErrors`. Mitigation: `simTuningFor` throws, so a missed check
  fails loudly instead of blowing up the solver.
- **The ceiling is anchored to ADR 001's settings.** If the substep rate or the standard preset
  changes, `MAX_JOINT_FREQUENCY` and so the ceiling move with it, and the edges need measuring
  again (the bound tests catch a regression).
- **The endRadius ≤ length/2 relation can no longer fail** within these ranges (15 mm ≤ 40/2).
  It stays as a guard in case the ranges change.
- **Scenes must scale sensibly too.** The limits do not make every scene sensible for every
  accepted stick. The three-point-bend scene presses to a fixed strain (δ ∝ span²/t), which for
  the longest, thinnest sticks is more than half the span and pushes the stick through its
  supports. [#50](https://github.com/ardalis/StickPhysics/issues/50) caps that depth at 10% of
  the span (`BEND_MAX_DEPTH_FRACTION` in `src/sim/demo-scene.ts`), and
  `src/sim/bend-limits.test.ts` checks the bend scene at the size corners. μ = 0 is the friction
  corner: a frictionless stick twists off the rollers (turning lowers its stored energy), so
  [#55](https://github.com/ardalis/StickPhysics/issues/55) makes the centre press a guide that
  holds the stick's centre against sliding and turning until the bend is released, and the same
  test file checks μ = 0.

## Future Considerations

- If #17 raises the substep rate or wires in the 1920 Hz large-scene setting, re-measure the
  ceiling and the corners at that rate.
- A real modulus of rupture could add a "this would snap" warning; that is not a stability limit.
- An explicit `segmentCount` option to `mapStickToSim` skips the ceiling, and its inertia scale
  is unbounded. The app never passes one today. If #17 wires in `largeSceneSegmentCount`, it
  needs the same ceiling, measured at its rate.

## Related Links

- Issue [#41](https://github.com/ardalis/StickPhysics/issues/41), plan
  [`docs/plans/2026-11-29-issue-041-stick-value-bounds.md`](../plans/2026-11-29-issue-041-stick-value-bounds.md)
- [ADR 002](adr-002-per-stick-segment-tuning.md) (rule 3 replaced),
  [ADR 001](adr-001-jolt-segmented-stick-bending.md) (the 3840 Hz substep)
- [#24](https://github.com/ardalis/StickPhysics/issues/24) (stick panel),
  [#21](https://github.com/ardalis/StickPhysics/issues/21) (preset validation)
