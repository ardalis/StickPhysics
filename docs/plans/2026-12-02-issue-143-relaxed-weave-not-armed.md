# Issue #143: a woven bomb that comes apart while loading is not "armed"

https://github.com/ardalis/StickPhysics/issues/143

`WeaveLoader` arms a weave once `SceneSettler` sees it at rest. A weave whose sticks slipped
apart while loading also ends at rest (straight, 0 mJ stored) and was reported `armed`, saved,
frozen and cached for the session as a settled state.

## Measurements (headless, loading to the end)

| Bomb                   | Gravity m/s² | End   | Stored at rest | Peak while loading |
| ---------------------- | ------------ | ----- | -------------- | ------------------ |
| basket weave, standard | 9.81         | armed | 119.1 mJ       | 193.8 mJ           |
| basket weave, jumbo    | 9.81         | armed | 28.8 mJ        | 42.1 mJ            |
| basket weave, mini     | 9.81         | armed | 39.5 mJ        | 58.3 mJ            |
| arrowhead, standard    | 9.81         | armed | 226.0 mJ       | 639.9 mJ           |
| arrowhead, standard    | 5            | armed | 0.0000 mJ      | 639.9 mJ           |
| arrowhead, standard    | 1.62         | armed | 0.0000 mJ      | 639.9 mJ           |
| arrowhead, mini        | 9.81         | armed | 0.0000 mJ      | 534.2 mJ           |
| arrowhead, jumbo       | 9.81         | armed | 174.9 mJ       | 757.8 mJ           |
| x-wing, standard       | 9.81         | armed | 116.7 mJ       | 150.7 mJ           |
| x-wing, mini           | 9.81         | armed | 0.0000 mJ      | 120.5 mJ           |
| x-wing, jumbo          | 9.81         | armed | 80.7 mJ        | 137.3 mJ           |

Bombs that hold keep ≥ 28 mJ; the ones that came apart keep nothing measurable.

## Decisions

- Threshold: an absolute floor, the same 1 mJ the builder already calls "relaxed" (#78,
  `RELAXED_ENERGY`, moved from `ui/settle-format.ts` to the sim layer so both use one constant).
  A share of the ramp's peak is not needed: the gap is three orders of magnitude, and an absolute
  floor needs no per-step tracking and survives a snapshot restore.
- New loader phase `relaxed` (at rest, holds nothing). Its outcome has `settled: false` and
  `relaxed: true` (new optional `SettleOutcome.relaxed`), so every existing `outcome.settled`
  check (save on arming, settled-state cache, freeze, `onArmed`) already treats it as not armed.
- Message: "The sticks slipped apart while loading: this bomb does not hold with these settings.
  Reset loads it again."
- Out of scope: the basket weave at 1.62 m/s² ends `unsettled` (already reported); making these
  bombs hold is #142.

## Phase 1: simulation

- [x] Move `RELAXED_ENERGY` to `src/sim/relaxed-energy.ts` (no Jolt, so the UI can import it;
      re-exported by `weave-loader.ts` and `settle-format.ts`).
- [x] `SettleOutcome.relaxed?: boolean`.
- [x] `WeaveLoader`: `relaxed` phase; own finish listeners; on the settler's finish at rest,
      check `weave.elasticEnergy()` and report a relaxed outcome. The verdict is recorded in the
      captured state (`WeaveLoaderState.relaxed`) and restored from it, not measured again
      (review finding: a state saved after an explosion stores nothing too, but is armed).
- [x] `settled-states-bake.ts` unchanged (already refuses anything but `armed`).

## Phase 2: UI

- [x] `wovenBombOutcomeMessage` handles a relaxed outcome.
- [x] Trigger panel shows it (existing `!outcome.settled` path).

## Phase 3: tests

- [x] Unit (`weave-loader.test.ts`): Arrowhead at 1.62 m/s² ends `relaxed`, not armed, its
      outcome `settled: false, relaxed: true`, `onArmed` not called, nothing saved by `bind`.
      The standard basket weave still arms (existing tests).
- [x] Unit (`settle-format.test.ts`): relaxed message.
- [x] Worker (`sim-host-freeze.test.ts`): a relaxed bomb is neither cached nor frozen; a state
      saved after an explosion resets to `armed` and frozen.

## Phase 4: independent review

- [x] Separate agent reviews the full diff (correctness, coverage, security, performance,
      accessibility); address significant findings.
  - Fixed: restore re-measured energy, so a spent bomb saved and Reset became `relaxed` and
    never froze again. Nits fixed: header wrap, `WeaveLoaderState` and phase comments.
  - Not changed: no DOM test for the trigger panel's relaxed message (there is none for
    `unsettled` either; the message itself is unit tested).

## Phase 5: verification

- [x] `npm run verify` passes.
