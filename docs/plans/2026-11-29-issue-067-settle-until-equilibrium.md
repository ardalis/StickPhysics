# Issue #67: End the builder's Settle when the structure reaches equilibrium

Issue: https://github.com/ardalis/StickPhysics/issues/67 (follow-up from #13, story #3)
Branch: `feat/67-settle-until-equilibrium`.

## Context gathered

- `SceneSettler` (`src/sim/scene-settler.ts`, #12) settles for a fixed `SETTLE_SECONDS` (1 s), or
  at least `BENT_SETTLE_SECONDS` (ramp 0.5 s + 1.5 s) when a stick is held bent (#47). Bent sticks'
  rest angles ramp from the built bend to straight over `BEND_RAMP_SECONDS` (smoothstep).
- `EquilibriumDetector` (`src/sim/equilibrium.ts`, #13): settled once every dynamic body's peak
  point speed stays below `DEFAULT_REST_SPEED` (0.05 cm/s) for `DEFAULT_SETTLE_TIME` (0.5 s).
- `SimController` drives stepping; `builder.update()` runs once per display frame after
  `sim.advance`, which can step several fixed frames.
- The issue's #61 note: #61 is resolved by #74 (Jolt skipped slow rotations) and #77 proves the
  woven bomb holds at play damping, so the settled phase keeps switching back to play damping.
- #14 (presets, settle at load) and #15 (explosion) are in progress on other branches: expose a
  reusable headless helper and tell #14 about it.

## Decisions

- **End condition:** settling ends when the detector reports settled, no sooner than
  `MIN_SETTLE_SECONDS` (0.5 s) after Settle starts. Rest is counted only once #47's bend ramp
  has finished (the detector is reset every frame until then), so a bent structure settles no
  sooner than ramp + 0.5 s. The detector watches every stick's segments and samples **every
  fixed frame** (a new `PhysicsWorld.onAfterStep` hook), not once per display frame.
- **Timeout:** `MAX_SETTLE_SECONDS` = 10 s of sim time (the woven bomb settles in ≈ 1.9 s). On
  timeout the phase becomes a new `unsettled`: sticks stay released at play damping, nothing is
  saved, and the builder reports "did not settle" with the fastest stick and its speed.
- **Outcome:** `SceneSettler.update()` returns a `SettleOutcome` (settled, seconds, max speed,
  fastest stick) the one time settling ends, else undefined. The settled state is saved only when
  `settled` is true.
- **Reusable helper:** `settleUntilEquilibrium(settler)` steps the settler's world until the
  outcome, headless and synchronous, for #14's presets (and tests).
- **Progress:** an indeterminate progress bar plus "Settling… 1.2 s" (not a live region, so a
  screen reader is not flooded); the status line announces the start and the outcome.
- Constructor options replace the positional `settleSeconds`: `{ minSeconds, maxSeconds,
equilibrium }`. `SETTLE_SECONDS`, `BENT_SETTLE_SECONDS`, `progress` and `settleDuration` go;
  the test hook's `settleProgress` becomes `settleSeconds`.

## Phase 1: Simulation

- [ ] `PhysicsWorld.onAfterStep(listener)`
- [ ] `SceneSettler`: detector, min/max, `unsettled` phase, `SettleOutcome`, `elapsed`, `dispose`
- [ ] `settleUntilEquilibrium` helper; export from `src/sim/index.ts`

## Phase 2: UI

- [ ] Builder: save only on settled; "did not settle" status; Back to building from `unsettled`
- [ ] Panel: indeterminate progress + "Settling… x s"; message helpers in `builder-format.ts`
- [ ] Test hook: `phase` includes `unsettled`, `settleSeconds`

## Phase 3: Automated tests

- [ ] Unit (`builder-scene.test.ts`): crossed sticks settle via the detector before the cap and
      well after the minimum; a stick kept moving (periodic force) hits the timeout and reports
      `unsettled` with play damping restored; the helper returns both outcomes; options validated;
      Reset restores and re-arms the detector.
- [ ] Unit (`prebent-sticks.test.ts`): a bent stick does not settle before the ramp ends; the
      builder basket weave settles through `settleUntilEquilibrium` and holds.
- [ ] Unit (`world.test.ts`): `onAfterStep` runs once per frame and unsubscribes.
- [ ] Unit (`builder-format.test.ts`): outcome messages.
- [ ] E2E (`builder.spec.ts`): Settle shows "Settling… s" and ends settled with the settled
      message; Reset returns there.

## Phase 4: Independent review

- [ ] Separate agent reviews the full diff (correctness, acceptance criteria, tests, security,
      performance, accessibility)
- [ ] Address significant findings (record skipped ones here)

## Phase 5: Verification

- [ ] `npm run verify`
- [ ] `npm run test:e2e`
- [ ] Merge origin/main, comment on #14 about `settleUntilEquilibrium`, open PR (`Closes #67`)
