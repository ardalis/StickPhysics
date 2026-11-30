# Issue #134: mobile.spec "no poke happened" checks wait a fixed 500 ms

Issue: https://github.com/ardalis/StickPhysics/issues/134

Two `e2e/mobile.spec.ts` tests check that a pinch did **not** poke by waiting 500 ms and then
reading `window.__stickPhysics.triggers.lastPoke`. That value is set only when the physics worker
replies. Under load the reply can take longer than 500 ms, so a regression that pokes could still
pass.

## Finding that changes the suggested fix

The issue suggests `waitForSynced(page)`. Since #125 (the poke rod), a pointer poke is **not**
sent on release. It is sent when the rod's strike animation reaches the stick
(`PokeStrike.contact`, on a display frame ≥ 70 ms after release, and later on a starved machine).
Right after the last `touchEnd`, `synced` can still be true because nothing has been sent yet.
So `waitForSynced` alone would return at once and keep the flaky pass.

A poke can therefore be pending in two places:

1. **The rod.** While the strike is in the `striking` phase, its poke is still to be sent. Every
   path ends in `hidden`: a cancel fades out, and a strike runs striking → pushing → retracting →
   hidden. In both cases a strike sends its poke before it leaves `striking`.
2. **The worker.** Once a poke is sent, `synced` stays false until the worker's reply (which
   carries the `poked` event that sets `lastPoke`) has been handled.

A poke sent without the rod (the path from before #125) is sent synchronously in the pointerup
handler, so it is covered by (2).

## Plan

### Phase 1: helper and call sites

- [x] Add `expectNoPoke(page)` to `e2e/mobile.spec.ts`: poll until `render.pokeRod.phase` is
      `'hidden'` (no strike can still send a poke), then `waitForSynced(page)`, then assert
      `triggers.lastPoke` is undefined.
- [x] Replace the two `waitForTimeout(500)` + `lastPoke` checks with it.
- [x] Leave the press point check at about line 470 (`pressPoints.removed`) as it is. The page
      predicts that value at once, as the issue notes, so no worker wait is needed. Its fixed wait
      is also only there to let a click land, so this PR doesn't touch it.

### Tests

- The change is to e2e tests only. Run `e2e/mobile.spec.ts` (`--workers=2`) several times
  (`--repeat-each`) and check every run passes.
- Check that the new wait really guards: temporarily make a pinch poke (comment out the pinch
  guard's cancel in `src/render/scene.ts`), confirm the test fails, then revert.

### Review

- [x] Independent review by a separate agent (fresh context) of the diff.
- [x] Address significant findings. The review found none. One nit is applied: the rod poll now
      has a failure message, so a rod stuck mid-strike reads as that.

### Verification

- [x] `npm run verify`
- [x] `npm run test:e2e -- e2e/mobile.spec.ts`
