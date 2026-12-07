# Issue #181 — Poke selected stick pokes the live scene during a replay

Issue: https://github.com/ardalis/StickPhysics/issues/181 (found while reviewing #178)

During a replay (#29) the view draws recorded poses. The pointer poke path refuses to poke, and
#178's Pull a block buttons are disabled, but **Poke selected stick** (`src/ui/trigger-panel.ts`)
pokes the live scene at once (no rod, since `canPoke()` is false): an invisible impulse that shows
when the replay ends, while `#trigger-status` says the stick was poked.

## Phase 1 — Fix

- [ ] `TriggerPanelHandle.attach` subscribes to `scene.replay.onChange` and re-runs
      `showPokeSelected`; the button is disabled while `scene.replay.active`. The subscription is
      released with the scene's other listeners.
- [ ] `TriggerPanelHandle.poke` refuses (returns false, pokes nothing) during a replay, so no
      route through the panel — the button, the test hook, the tower's Pull a block — can poke
      the live scene unseen. The pointer path's own check in `main.ts` stays.

Assumption: refusing in the panel (the UI layer that owns "a poke the user asked for") rather than
in `RemoteScene.poke` keeps the sim client a plain transport, as it is for every other command.

## Phase 2 — Tests

- [ ] E2E (`e2e/replay.spec.ts`): in the drop scene, select a stick, enter a replay: Poke selected
      stick is disabled, a poke through the test hook returns false and the trigger status is
      unchanged; after Exit replay the button is enabled again.
- [ ] No unit test: the panel is DOM wiring with no headless test harness in `src/ui/`; the
      behaviour is covered end to end.

## Phase 3 — Independent review

- [ ] A separate agent reviews the diff against the acceptance criteria; address significant
      findings.

## Phase 4 — Verification

- [ ] `npm run verify` passes; `e2e/replay.spec.ts` and `e2e/poke-rod.spec.ts` pass.
