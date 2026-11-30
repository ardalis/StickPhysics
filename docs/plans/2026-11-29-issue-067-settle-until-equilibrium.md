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
- **Timeout:** `MAX_SETTLE_SECONDS` = 20 s of sim time (first 10 s; raised after #81, which
  measured woven settles of 1.3–11 s, chaotic, and some that never come to rest, #84). On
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

- [x] `PhysicsWorld.onAfterStep(listener)`
- [x] `SceneSettler`: detector, min/max, `unsettled` phase, `SettleOutcome`, `elapsed`, `dispose`
- [x] `settleUntilEquilibrium` helper; export from `src/sim/index.ts`

## Phase 2: UI

- [x] Builder: save only on settled; "did not settle" status; Back to building from `unsettled`
- [x] Panel: indeterminate progress + "Settling… x s"; message helpers in `builder-format.ts`
- [x] Test hook: `phase` includes `unsettled`, `settleSeconds`

## Phase 3: Automated tests

- [x] Unit (`builder-scene.test.ts`): crossed sticks settle via the detector before the cap and
      well after the minimum; a stick kept moving (periodic force) hits the timeout and reports
      `unsettled` with play damping restored; the helper returns both outcomes; options validated;
      Reset restores and re-arms the detector.
- [x] Unit (`prebent-sticks.test.ts`): a bent stick does not settle before the ramp ends; the
      builder basket weave settles through `settleUntilEquilibrium` and holds.
- [x] Unit (`world.test.ts`): `onAfterStep` runs once per frame and unsubscribes.
- [x] Unit (`builder-format.test.ts`): outcome messages.
- [x] E2E (`builder.spec.ts`): Settle shows "Settling… s" and ends settled with the settled
      message; Reset returns there.

## Phase 4: Independent review

- [x] Separate agent reviews the full diff (correctness, acceptance criteria, tests, security,
      performance, accessibility)
- [x] Address significant findings (record skipped ones here)

## Phase 5: Verification

- [x] `npm run verify`
- [x] `npm run test:e2e`
- [x] Merge origin/main, comment on #14 about `settleUntilEquilibrium`, open PR (`Closes #67`)

## Rebuilt on #81 (merged mid-implementation)

#81 (#14) landed while this was in review. It gave `SceneSettler` a weave (`Weave.tension` every
substep, ramp resumed on Reset) and ended a weave's Settle once loaded and at rest with no time
limit; plain and bent scenes still ran a fixed time. Merged and unified rather than kept side by
side: one end condition for every scene (detector, after loading — the bend ramp or the weave's
tension — after `minSeconds`, cap `maxSeconds`), `weave` moved into `SettleOptions`, and
`WEAVE_SETTLE_SECONDS`, `SETTLE_SECONDS`, `BENT_SETTLE_SECONDS`, `progress` and `settleDuration`
removed. `woven-scene.test.ts` now settles through `settleUntilEquilibrium`.
#15's `WeaveLoader` (the woven bomb scene, `src/sim/weave-loader.ts`) is a separate live loader
that arms the bomb rather than settling a built scene; it is left as it is (noted in the PR).

## Review findings (independent agent)

- **Fixed (important):** a state restored near the cap was timed from the original start, so it
  could be reported unsettled at rest. A restored settle now gets the detector's full hold (plus
  two frames) before it may give up. Test: "a state restored near the time limit…".
- **Fixed:** outcome time overshoot. The phase now changes in the per-frame listener on the frame
  settling ends; `update()` only hands over the outcome. Test: "ends on the frame it settles…".
- **Fixed:** options that can never settle are rejected (`maxSeconds` < loading + settle time).
- **Fixed:** `settleUntilEquilibrium` documents that it saves nothing; it also bounds its loop.
- **Fixed:** the ramp-gate tests now use a huge rest speed so only the gate holds settling back
  (bent stick and weave); unbinding stops sampling (test).
- **Fixed:** `aria-describedby` links the progress bar to the "Settling… s" text.
- **Not changed:** per-frame detector cost (a few Jolt reads per segment, ~400 segments at most):
  it is what #13's overlay already does each frame, only while settling.
- **Not changed:** no e2e for the unsettled path — making a browser scene time out takes 20 s of
  sim and a layout that reliably never settles; covered headlessly and by `settle-format.test.ts`.
