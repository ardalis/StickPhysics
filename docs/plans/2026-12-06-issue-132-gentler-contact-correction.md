# Plan: Gentler contact correction everywhere (#132)

Issue: [#132](https://github.com/ardalis/StickPhysics/issues/132) — measure Baumgarte 0.05 in
every scene, extra settling damping and solver iterations; ship only what measurably helps.
Prerequisite [#131](https://github.com/ardalis/StickPhysics/issues/131) (freeze when settled) is
merged.

## Assumptions

- "Every preset" means the app's presets (`drop`, `three-point-bend`, the four woven bombs).
  "Builder fixtures" are four builder scenes modelled on the tests': two crossed sticks and a
  held bent stick (as `builder-scene.test.ts` and `prebent-sticks.test.ts` set them up), the
  bent-stick (unwoven) basket weave from `prebent-sticks.test.ts` (now shared), and the woven
  five-stick layout from #119 (`crowdedWeave`).
- `drop` and `three-point-bend` never run Settle in the app; for them "settle time" is the time
  until the equilibrium detector reports rest at play damping. The settling damping ratio does not
  apply to them.
- Variants are applied to an already built scene (`PhysicsWorld.setPhysicsSettings`, and the
  sticks' damping ratio once Settle has started), so the benchmark needs no production seams.
- ADR 001's #84 amendment already found one test failing at 0.05 for every world
  (`user-press-layout.test.ts`, a frictionless stick held only by a press guide). That is
  re-checked, not assumed.

## Phase 1 — Benchmark (outside `verify`)

- [x] `src/sim/testing/settle-quality.ts`: builds each scene, applies a variant (Baumgarte,
      settling ζ, solver iterations), settles it, then idles 3 s at play damping and reports settle
      time, peak/mean idle KE, peak idle point speed and largest idle drift.
- [x] Move the builder bent-stick basket weave into `src/sim/testing/builder-scenes.ts` so the
      test and the benchmark share it; split `buildWovenBomb` out of `loadWovenBomb` so perturbed
      woven designs can be measured too.
- [x] `src/bench/settle-quality.bench.ts` + `npm run bench:settle`: prints one table per scene,
      baseline vs. candidates, and (`SETTLE_PERTURBED`) summaries over perturbed woven layouts.
      Not part of `npm run verify`. It lives in `src/bench/` because `src/sim` may not use
      `process` or `performance` (`tsconfig.sim.json`).

## Phase 2 — Measure and decide

- [x] Run the benchmark: baseline, Baumgarte 0.05 everywhere, settling ζ 0.7 / 1.0, more
      position/velocity steps.
- [x] Run the physics tests under each candidate that helps (three-point bend vs. beam theory,
      release/flight, explosion energy, press-layout holds), with no tolerance changes.
- [x] Ship only the settings that measurably reduce settle time or idle motion and keep every
      physics test passing unchanged. **Outcome: none qualified; nothing changes.** Baumgarte
      0.05 everywhere doubles the flat bent-stick basket's settle and fails
      `user-press-layout.test.ts`'s frictionless hold (4.4e-4 vs 1e-6); settling ζ 0.7 is within
      the layout noise on the basket weave, slower on the Arrowhead, and lets one Arrowhead and one
      X-Wing layout flap after arming; extra iterations break weaves; play ζ 0.1 changes nothing.

## Phase 3 — Ship and document

- [x] Apply the chosen settings — none (no test or baked state changes needed).
- [x] `npm run bake:settled` if the woven bombs' physics changed — not needed.
- [x] ADR 001 amendment (#132) with the before/after tables and the rejected options.
- [x] README and CLAUDE.md list `npm run bench:settle`.

## Tests

- Unit (Vitest): existing physics tests are the gate — three-point bend (`stick-validation`),
  release/flight, `explosion.test.ts`, `energy.test.ts`, press-layout holds, woven arming/hold.
  No setting shipped, so no test changed beyond moving the shared fixture.
- The benchmark itself reports numbers and never fails on them (physics-testing skill).
- No e2e change expected (no UI change).

## Review

- [x] Independent review of the full diff by a separate agent (correctness, missed acceptance
      criteria, test coverage, performance, security, accessibility). No correctness bugs; it
      reproduced the ADR's numbers.
- [x] Address all significant findings or record why not. Fixed: `npm run bench` no longer runs
      the ~15 min settle sweep (it is limited to `src/sim` and `src/render`); `play` scenes now
      settle as `SceneSettler` does (sampled from the first frame, `MIN_SETTLE_SECONDS`), so
      `drop` is no longer stuck at a 1.0 s floor (re-measured: 0.68 s); the perturbed summary
      prints "—" when nothing arms and counts layouts that moved again after arming (confirming
      one Arrowhead and one X-Wing layout at ζ 0.7); ADR wording corrected (idle-motion claims,
      the press-guide test's bound, the play-ζ caveat, the floor note); ADR 007's #132 note
      updated; plan assumptions and Tests section corrected.

## Verification

- [x] `npm run verify` passes after the last change.
