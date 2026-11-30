# Plan: Issue #25 — Stick-on-ground friction under Jolt's combine rule

Issue: https://github.com/ardalis/StickPhysics/issues/25
Branch: `feat/25-ground-friction`
Story: #1

## What is already done (on main, from PR #27 / issue #7)

- Task 1 — where ground friction lives: `src/sim/ground.ts` surface presets (table 0.35,
  wood floor 0.40, carpet 0.60 as the stick-on-surface **pair** μ), used by `DemoScene`.
- Task 2 — ground coefficient: `groundFrictionFor(pairμ, stickμ) = pairμ² / stickμ`, with
  `combinedFriction(a, b) = √(ab)` mirroring Jolt.
- Task 3, part 1 — unit tests of the combination (`ground.test.ts`) and a flat-surface slide
  distance test (`demo-scene.test.ts`).

## What remains

Task 3, part 2: a headless test that a stick on an incline **holds below tan θ = μ_pair and
slides above it**.

## Decisions and assumptions

- Use a **rigid stick-sized box** (default stick's size, mass ρ·L·w·t and Jolt μ = μs), not the
  segmented stick from #9 (in progress in parallel). Same as `PLACEHOLDER_BOX`.
- Build the incline as a **real rotated static slab** (not tilted gravity) so the test exercises
  an inclined contact. The stick starts resting on the slab in the slab's frame, long axis down
  the slope.
- Angles at tan θ = 0.9·μ_pair (hold) and 1.1·μ_pair (slide). These margins discriminate the
  combined value from either body's own coefficient: for the table (pair 0.35, stick 0.40,
  ground ≈ 0.306) a contact using the ground's μ would slide at 0.9·μ_pair and one using the
  stick's μ would hold at 1.1·μ_pair. So the test proves Jolt applies √(μ₁μ₂) as modelled.
- Slide check also compares the measured acceleration along the slope with
  a = g(sin θ − μ_pair cos θ) (Jolt has one coefficient for static and kinetic friction).
- No production code change is expected; if a reusable fixture is needed it goes in
  `src/sim/testing/`.

## Phase 1 — Incline test

- [x] `src/sim/incline.test.ts`: helper that builds a world with a static slab rotated by θ about
      z and a stick box resting on it; ground μ from `groundFrictionFor`.
- [x] For each surface preset: holds at tan θ = 0.9 μ_pair (displacement along slope stays tiny
      over 5 s, linear and angular speed ≈ 0).
- [x] For each surface preset: slides at tan θ = 1.1 μ_pair, with acceleration within a named,
      justified tolerance of g(sin θ − μ cos θ).

## Phase 2 — Independent review

- [x] Fresh-context agent reviews the full diff against #25 (correctness, test robustness,
      tolerances, security/performance).
- [x] Address all significant findings; record any skipped ones here.

Review outcome: no blockers. Addressed: the comment now credits the acceleration check as the
strong discriminator and notes the wood floor (pair = stick = ground) cannot distinguish combine
rules; separate `SLIDE_SIDEWAYS_DRIFT` constant; hold test also checks angular speed and total
linear speed. Noted, no change: carpet's ≈ 2 µm sideways creep over 5 s is solver asymmetry,
5× under `HOLD_TOTAL_DRIFT`. Mutation check: with the ground set to the pair μ (no
`groundFrictionFor`), all three slide tests fail.

## Phase 3 — Verification

- [x] `npm run verify` passes (typecheck, lint, format, unit tests, build).
- [x] Push, open PR with `Closes #25`.
