# Plan: Issue #21 — Segment count and substep rate for the jumbo and mini presets

Issue: https://github.com/ardalis/StickPhysics/issues/21
Branch: `feat/21-preset-validation`
Story: #1

## Context

ADR 001 validated N = 9 segments, bend inertia × 10 and 3840 Hz substeps for the **standard**
stick only. A joint's natural frequency is ω = √(k/I_z) with k = EI/ℓ. For a box segment that
works out to ω² = E·t² / (s·ρ·ℓ²·(ℓ² + t²)), so ω ∝ t·N²/(L²·√s). Width cancels.

| Preset (L × w × t, mm) | ω / ω_standard at N = 9, × 10 |
| ---------------------- | ----------------------------- |
| Standard 114 × 10 × 2  | 1.00                          |
| Jumbo 150 × 18 × 1.8   | 0.52                          |
| Mini 65 × 6 × 1.5      | 2.29                          |

Issue comments: put the rule in `stick-mapping.ts` as the default (e.g. `segmentCountFor(def)`),
not in the presets. Reuse the validation fixtures with `it.each` over presets. Scope: `src/sim/`
stick mapping, definition and tests, plus docs. `src/main.ts` and `src/render/` are off limits
(#10 and #11 run in parallel).

## Phase 1 — Measure (temporary Vitest harness, not committed)

- [x] Run three-point bend, release (press, hold, remove one roller) and drop-then-5 s-rest for
      every preset × N ∈ {5, 7, 9, 11, 13} × {3840, 1920} Hz at × 10, plus mini at × 20/30/50/100
      with N = 7 and 9.
- [x] Found and fixed a fixture bug: `addRoundedSupport` (a 45° box with a big convex radius)
      collided by its **sharp** corner under contact penetration, so its top sat 1.24 mm above
      `topY`. Replaced with a real capsule roller. With the fix, the harness reproduces ADR 001
      (standard: bend −2.0%, stored 45.2 mJ).
- [x] Record the results in ADR 002.

Findings (3840 Hz, × 10 unless noted): the three-point bend is stable whenever
ω ≤ ω_standard. It failed at 1.48 (standard N = 11), passed at 1.08 (jumbo N = 13) and 1.39 (mini
N = 7). Mini at N = 9 × 10 (2.29) is unstable, as predicted. Mini at N = 7 × 20 (0.99): bend
−3.5%, stable. Jumbo at N = 9: −2.6%, stable. Release peak KE needs the gravity work subtracted:
the heavy jumbo falls 0.5 s after release, which shows up as a "153%" raw KE peak.

## Decisions and assumptions

- **Rule: a joint-frequency ceiling.** ω_max is the joint frequency of the standard stick at
  N = 9, × 10, which is what ADR 001 validated at 3840 Hz. Per stick definition:
  1. Choose the largest odd N ≤ 9 whose bend-inertia scale needed to reach ω ≤ ω_max is at most
     `maxBendInertiaScale` (20).
  2. Set the scale to max(10, needed).
  3. If even N = 3 needs more than 20, use N = 3 with the needed scale. Stability comes before
     spin fidelity.
  - Odd N keeps a segment at mid-span (three-point bend and the press).
  - Results: standard 9 × 10, jumbo 9 × 10, mini 7 × 19.45.
- The global 3840 Hz substep rate is unchanged, so no scene's timestep changes.
- Explicit `segmentCount` or `bendInertiaScale` options still win. When only `segmentCount` is
  given, the scale defaults to the rule's scale for that N.
- `STICK_SIM_TUNING.segmentCount` (9) is now the **maximum** default N, with a new
  `maxBendInertiaScale` (20). `largeSceneSegmentCount` stays as is; large scenes are #17.
- Changes ADR 001's "N = 9 by default" for non-standard sticks, so write **ADR 002** (follow-up,
  amends ADR 001 §2) and link it from the index.

## Phase 2 — Implement

- [x] `stick-mapping.ts`: `jointFrequency(params)`, `MAX_JOINT_FREQUENCY`, `simTuningFor(def)`
      (N and scale), and use it as the `mapStickToSim` default.
- [x] `stick-definition.ts`: doc pointer to the rule (N is a sim choice, not a preset field).
- [x] `testing/stick-fixtures.ts`: capsule rollers (`addRoundedSupport`), plus `addPress` /
      `drivePress` for the release scenario.

## Phase 3 — Automated tests (Vitest, `src/sim/`)

- [x] `stick-mapping.test.ts`: the rule picks standard 9 × 10, jumbo 9 × 10, mini 7 × 19.45.
      Every preset's ω ≤ ω_max. A short, thick custom stick falls back to N = 3 with scale > 20.
      Overrides win. Mapping output gives ω = √(k/I_z).
- [x] `stick-validation.test.ts`: `it.each` over all presets for the three-point bend (≤ 10% of
      F·L³/(48·EI)), the cantilever (≤ 10%), drop then 5 s rest, and a release test (stays
      bounded, gravity-corrected peak KE ≤ 1.05 × stored, and the stick launches). The incline
      stays standard-only.
- [x] Tests that hard-code `STICK_SIM_TUNING.segmentCount` for the standard stick still hold;
      check `demo-scene.test.ts` and `stick-body.test.ts`.
- [x] Keep `npm run verify` runtime reasonable: per-test timeouts, and a note on the added time.
      The validation file went from 6 to 15 tests and takes about 12 s instead of about 5 s
      (files run in parallel; the whole `vitest run` takes about 14 s locally). Each test keeps
      its 60 s timeout.

## Phase 4 — Independent review

- [x] A fresh-context agent reviews the full diff against #21 (correctness, test robustness and
      tolerances, coverage, regressions, security, performance, accessibility).
- [x] Address all significant findings; record skipped ones here.

Review outcome: no correctness bugs.

Addressed:

- The mini stored-energy check passed by 0.07 points against commanded depth. The shortfall was
  contact slop, so the test now uses the measured held deflection (+0.4% / +0.4% / +1.7%), with
  the tolerance tightened to 5% and a separate check that the shortfall is under 0.5 mm.
- Made the mini scale (19.45) and the bend errors (−3.8% at the shipped tuning, 0.4–3.8% range)
  consistent across the code comments, the ADR and this plan, and corrected the description of
  the jumbo jitter floor.
- `mapStickToSim` no longer recomputes the tuning.
- The release test frees the press driver in `finally`.

Noted, no change:

- Mini's 5 s rest peak speed is 3.8e-4 cm/s against the 1e-3 bound (2.6× headroom). This is
  deterministic.
- ADR 001 gets a one-line "Resolved by ADR 002" pointer in its Consequences, on purpose. Its
  decision text is unchanged.

Out of scope, filed as #34 (sub-issue of #1): the jumbo zero-g cantilever jitter floor.

## Phase 5 — Verification

- [ ] `npm run verify` passes (typecheck, lint, format, unit tests, build).
- [ ] Push, open the PR with `Closes #21`. Do not merge.
