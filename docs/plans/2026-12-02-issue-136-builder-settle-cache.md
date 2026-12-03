# Issue #136: reuse a builder scene's settled state

https://github.com/ardalis/StickPhysics/issues/136

#131 (ADR 007) caches every woven bomb armed in a session. The builder's Settle is not cached:
an undo/redo back to a description that was already settled, or reloading a share link, runs
the hidden Settle again (up to 20 s of sim time for a large woven scene).

## Decisions

- **Key** (`builderSettledStateKey`, `settled-states.ts`): `stableStringify` of the format
  version, the scene description, the scene's stick definition (name left out, as the woven
  key does), surface, gravity **and the user's friction settings**. The issue lists description,
  stick, surface and gravity; friction is added because the builder settles under the user's
  friction (unlike the woven bomb, which loads at each stick's own μ), so a state settled at
  another μ is not this scene's result.
- **Only an untouched build is eligible.** Settle starts from whatever the world is when the
  user presses it. A free (not held) stick may have fallen while building, or a stick been
  poked, and then the result is not the description's. The host records the world's serialized
  bytes at load (builder scenes only) and treats a Settle as cacheable only if the bytes at
  Settle start are the same (sim time aside). Held sticks are kinematic, so a held scene stays
  eligible however long it sat; a fallen free stick misses (conservative, never wrong).
- The key is taken when Settle starts and the state stored when it ends at rest, only if the
  key is still the same then (settings changed mid-Settle miss) and nothing was poked or reset
  meanwhile.
- **Separate cache** for builder states (`SettledStateCache`, 8 entries) so builder edits never
  evict the woven bombs' states.
- **Restore**: on a Settle command with a cached state, outside debug mode: restore the world
  (`restoreSerializedState`) and the settler (`SceneSettler.restore`), tell the controller the
  world changed under it, clear the recording, play, save, freeze, and emit `settled` with the
  stored outcome, as if it had settled. A state Jolt refuses is dropped and Settle runs.
- **Debug mode** (overlay shown) always settles visibly (states are still stored).

## Phase 1: sim layer

- [ ] `builderSettledStateKey` in `settled-states.ts`, with unit tests (same inputs → same key;
      each of description, stick values, surface, gravity, friction changes it; stick name does
      not).
- [ ] `SimController.markRestored()`: what `reset` does after a restore (loop, contacts,
      stability, pose tracking), callable after a restore done outside the controller.

## Phase 2: worker host

- [ ] `HostedScene`: the description, the built bytes (builder only), the pending Settle key.
- [ ] `settle` command: restore from the cache when possible; otherwise record the key and
      start Settle.
- [ ] Store on the builder's `onFinish` (settled only, key unchanged, untouched).
- [ ] Pokes and resets clear the pending key.

## Phase 3: tests (Vitest, headless, `src/worker/sim-host-builder-cache.test.ts`)

- [ ] Settling the same description twice: the second is immediate (on the Settle command, no
      tick), emits `settled` with the same outcome, frozen, saved, and the world's serialized
      state is bit-identical to the first settle's.
- [ ] A changed description, stick, surface, gravity or friction misses (Settle runs).
- [ ] Debug mode settles visibly even with a cached state.
- [ ] A build that moved before Settle (free stick fell) misses.
- [ ] Reset after a restored settle returns to the settled state.

## Phase 4: independent review

- [ ] Review the full diff with a separate agent (fresh context): correctness, acceptance
      criteria, tests, security, performance, accessibility.
- [ ] Address all significant findings (or record why not, below).

## Phase 5: verification

- [ ] `npm run verify` passes.
- [ ] `npm run test:e2e` builder specs pass.

## Review notes

(filled in after the review)
