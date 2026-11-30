# Issue #50: Cap the three-point-bend press depth for long, thin custom sticks

Issue: [#50](https://github.com/ardalis/StickPhysics/issues/50) (part of story #1; found in the
review of #41, see [ADR 003](../adr/adr-003-stick-value-limits.md)).

## Problem

`threePointBendFor(def)` (`src/sim/demo-scene.ts`) presses every stick to the same peak strain,
δ = ε·span²/(6·t) with ε = 0.006. δ grows as span²/t, so at the `STICK_LIMITS` corner
(300 mm long, 0.5 mm thick) it commands a 13.85 cm press on a 26.3 cm span: the press pushes
the stick through the rollers onto the table and the held stick stores ≈ 0 energy.

## Decision

Cap the press depth at **10% of the span**: `depth = min(ε·span²/(6·t), 0.1·span)`.

- **Small deflection.** Euler–Bernoulli's centre-load formula, which the bend scene and its
  tests compare against, assumes small slopes. The slope at the supports is 3δ/span, so at
  δ = 0.1·span it is 0.3 rad (17°), where the small-angle error (tan θ vs θ) is ≈ 3%.
- **Stays on the rollers.** With slope θ at the rollers, their contact forces tilt by ±θ,
  symmetrically, so they cancel sideways and the stick stays centred. The bend draws the ends in by ½∫y'² dx = 2.4·δ²/span in all, 1.2% of the span
  each, well within the overhang of 6% of the length past each roller.
- **Presets unchanged.** Standard 5.0%, jumbo 7.3%, mini 3.8% of their spans: all below the cap,
  so they keep the constant-strain depth (and the standard stick its documented layout).
- Long, thin custom sticks are then bent to less than ε = 0.006 peak strain; that is fine, the
  cap only lowers stress.

## Assumptions

- Only the bend scene's press depth is in scope (the issue's task list); `PressPoints` keeps
  accepting any depth ≥ 0 for callers that pass explicit specs.
- "Stays on the rollers" is checked as: after the ramp and hold, every press point still
  touches, the stick's ends stay outside the supports, every segment is well above the table,
  and the stick stores elastic energy and is at rest.

## Phase 1: Cap

- [x] Add `BEND_MAX_DEPTH_FRACTION = 0.1` with the justification above, and apply it in
      `threePointBendFor`; update its doc comment and `THREE_POINT_BEND`'s.
- [x] Update ADR 003's "Scenes must scale sensibly too" consequence to point at the fix.

## Phase 2: Tests (Vitest, headless, `src/sim/`)

- [x] `press-points.test.ts`: `threePointBendFor` caps at 10% of the span for the 300 × 0.5 mm
      corner and leaves the presets at constant strain (existing test keeps the standard layout).
- [x] New `bend-limits.test.ts`: `DemoScene({ preset: 'three-point-bend' })` at the
      `STICK_LIMITS` corners (longest and thinnest with birch; longest, thinnest, softest and
      densest; longest, narrowest and thinnest; just past the cap at 58 × 0.5 mm; longest and
      thickest; shortest and thinnest): after the hold the stick
      is on its supports (all press points touching, ends beyond the rollers, segments far above
      the table), stores energy and is at rest; removing the centre press releases it without
      gaining energy (peak KE less gravity's work ≤ 1.05× stored) and it springs free.

## Phase 3: Independent review

- [x] Separate agent (fresh context) reviews the full diff against #50: correctness, missed
      requirements, test gaps, regressions, security, performance, accessibility.
- [x] Address all significant findings (or record why not, below).

## Phase 4: Verification

- [x] `npm run verify` (typecheck, lint, format check, unit tests, build) passes.
- [x] Merge `origin/main`, re-verify, push, open the PR with `Closes #50`.

## Review notes

Independent review (fresh-context agent): nothing significant. Addressed:

- The friction argument in `BEND_MAX_DEPTH_FRACTION`'s comment was wrong (the capped stick holds
  at μ = 0.05, below tan 0.3, because the tilted support forces cancel by symmetry). Replaced it
  with the symmetry argument, here and in the code.
- Added a case just past where the cap takes over (58 × 0.5 mm), so the change-over is covered.
- Gave the stored-energy check its own named tolerance, and converted the overhang with
  `lengthToSim(mmToMetres(...))` instead of a bare `/ 20`.

Not addressed here:

- A μ = 0 stick (allowed by `STICK_LIMITS`) slides out of the bend scene, the standard stick
  too, so it predates this change: filed as
  [#55](https://github.com/ardalis/StickPhysics/issues/55) (sub-issue of #1).
- No ζ = 0 corner in `bend-limits.test.ts`: `stick-bounds.test.ts` already covers the undamped
  stick's release, and damping does not depend on the press depth.

Verification: the new tests fail with the cap removed (9 of 15 then; the hold and release
checks as well as the depth check), and `npm run verify` passes after merging `origin/main`.
