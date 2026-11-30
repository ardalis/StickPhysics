# Issue #61: woven sticks' free tips flutter at play damping

- Issue: https://github.com/ardalis/StickPhysics/issues/61
- Branch: `fix/61-woven-tip-flutter`
- Related: #13 (ADR 004), #34 / PR #74 (root cause and fix), #15 (explosions at play damping),
  #14 and #47 (build on `weave.ts`; no API change here)

## Findings

The flutter has the same cause as #34's cantilever jitter, fixed in PR #74. Jolt skips a body's
rotation step when |ω|·h ≤ 1e-6 rad (`Body::AddRotationStep`). At 3840 Hz, a spin slower than
3.84 mrad/s therefore never rotates the body, but its linear velocity still integrates and the
position solver keeps closing the joints. That limit cycle is the flutter. It explains the ADR
004 table: 7680 Hz is worse (the cutoff in ω doubles), and more bend inertia only delays it. #74
applies the skipped rotation in `PhysicsWorld.step`.

What this branch's own probes found before #74 was known (headless, the `BASKET_WEAVE` fixture,
settle at ζ = 0.5 and then hold at ζ = 0.05):

- The "tip flutter" is really the whole weave rocking as one rigid body about the world x axis,
  pivoting on the middle row's two ground contacts. The column tips move the most because they
  are farthest from that axis. KE grew at about 40 /s, too fast for gravity to drive, and the
  total energy (KE + gravity + elastic) rose during a burst. So the solver was adding energy.
- Not the source: friction (μ 0.4 → 2 unchanged), restitution, ground friction, warm starting
  (the weave cannot hold without it), or position steps alone (bursts with 0 position steps). A
  single clamped stick, pre-bent and pre-twisted, was stable at ζ = 0, so the six-DOF joints are
  not unstable on their own either.
- Raising `mManifoldTolerance` from 0.001 to 0.01–0.1 cm cut the bursts about 2000×. It did not
  cure them, though, and it made the stored energy creep (+0.5% over 5 s). So it was a symptom,
  not the cause. Not pursued (see the PR description).

## Phase 1: integrate the root-cause fix

- [x] Claim #61 (assignee, `agent-assigned`, comment)
- [ ] Merge `origin/main` once PR #74 lands
- [ ] Confirm the weave holds at play damping with #74 (reproduce the numbers posted on #61)

## Phase 2: hold at play damping (tests first)

- [ ] `src/sim/weave.test.ts`: settle at ζ = 0.5, then switch the joints to
      `DEFAULT_STICK.dampingRatio` (0.05) for the whole 5 s hold, and assert the joints really run at
      the play ratio during the hold
- [ ] Remeasure the hold numbers (KE, in-plane and vertical movement, stored-energy drift, contact
      utilization) and update the measured values in the test comments. Keep the thresholds unless
      a measurement justifies a change. Never widen one just to pass.
- [ ] Released weave at play damping (#61 task 3): the frictionless weave springs apart with the
      joints at ζ = 0.05, and its peak KE never exceeds the stored energy (no injected energy)
- [ ] Remove the settling-damping workaround #13 added only for the flutter. That is the hold at
      ζ = 0.5 in `weave.test.ts` and the matching text. `SceneSettler`'s settling phase (#12) is
      general and stays.

## Phase 3: documentation

- [ ] ADR 004 amendment: cause (#34 / #74), the play-damping hold numbers, decision 4 updated
      (the hold is proven at ζ = 0.05), the Negative consequence and Open Issue on #61 resolved
- [ ] Module and test comments that mention #61's flutter

## Phase 4: independent review

- [ ] A separate agent with fresh context reviews the full diff against #61: correctness, test
      coverage, regressions, security, performance, accessibility
- [ ] Address every significant finding, or record here why not

## Phase 5: verification and PR

- [ ] `npm run verify` passes (typecheck, lint, format, unit tests, build)
- [ ] Merge `origin/main` again, push, and open a PR with `Closes #61` (do not merge it)

## Automated tests

- Unit/physics (Vitest, `src/sim/weave.test.ts`): the 5 s hold at play damping (KE, creep,
  stored-energy drift, friction cone), plus the frictionless release at play damping (springs
  apart, peak KE ≤ stored energy). No e2e change: there is no UI change.
