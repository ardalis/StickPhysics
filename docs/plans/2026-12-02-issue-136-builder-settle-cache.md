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
- **Untouched check** uses a new `PhysicsWorld.bodyStateBytes()` (bodies, contacts and
  constraints, without Jolt's global state): `serializeState` includes the last step's time
  step, which changes on the first step even when nothing moves.
- **Restore**: on a Settle command with a cached state, outside debug mode: restore the world
  (`restoreSerializedState`) and the settler (`SceneSettler.restore`), tell the controller the
  world changed under it, clear the recording, play, save, freeze, and emit `settled` with the
  stored outcome, as if it had settled. A state Jolt refuses is dropped and Settle runs.
- **Debug mode** (overlay shown) always settles visibly (states are still stored).

## Phase 1: sim layer

- [x] `builderSettledStateKey` in `settled-states.ts`, with unit tests (same inputs → same key;
      each of description, stick values, surface, gravity, friction changes it; stick name does
      not).
- [x] `SimController.markRestored()`: what `reset` does after a restore (loop, contacts,
      stability, pose tracking), callable after a restore done outside the controller.

## Phase 2: worker host

- [x] `HostedScene`: the description, the built bytes (builder only), the pending Settle key.
- [x] `settle` command: restore from the cache when possible; otherwise record the key and
      start Settle.
- [x] Store on the builder's `onFinish` (settled only, key unchanged, untouched).
- [x] Pokes and resets clear the pending key.

## Phase 3: tests (Vitest, headless, `src/worker/sim-host-builder-cache.test.ts`)

- [x] Settling the same description twice: the second is immediate (on the Settle command, no
      tick), emits `settled` with the same outcome, frozen, saved, and the world's serialized
      state is bit-identical to the first settle's.
- [x] A changed description, stick, surface, gravity or friction misses (Settle runs).
- [x] Debug mode settles visibly even with a cached state.
- [x] A build that moved before Settle (free stick fell) misses.
- [x] Reset after a restored settle returns to the settled state.
- [x] A woven builder scene (basket weave) hits too: same event, energy and bytes.
- [x] A Settle poked, or run partly under other settings (changed and changed back), is not
      remembered.

## Phase 4: independent review

- [x] Review the full diff with a separate agent (fresh context): correctness, acceptance
      criteria, tests, security, performance, accessibility.
- [x] Address all significant findings (or record why not, below).

## Phase 5: verification

- [x] `npm run verify` passes.
- [x] `npm run test:e2e` builder specs pass.

## Review notes

Independent review (fresh-context agent) found no correctness bugs; low-severity findings:

1. A result could be stored after a setting was changed and changed back mid-Settle (key equal
   at both ends). **Fixed:** a friction, surface or gravity change clears the pending key;
   tested.
2. A restored world with a missing outcome would have started a fresh Settle from a settled
   world. **Fixed:** the outcome is checked before restoring.
3. Builds with a free stick rarely hit (it moves on the first tick while building), and a
   reloaded share link is a new worker session, so it misses. **Not changed:** safe by design
   (a miss settles normally); stated in the PR.
4. A hit restores the first Settle's sim time, so the shown time can jump back. **Not changed:**
   the state _is_ that Settle's; the recording is cleared and pose tracking reset.
5. `bodyStateBytes()` on every builder load. **Not changed:** small next to building the Jolt
   world, and field edits rebuild at most every 0.1 s.
6. `SettledStateCache.get` does not refresh recency. **Not changed:** pre-existing, minor.

Test gaps it listed: woven builder hit and settings-change are now covered. An `unsettled`
outcome is not stored by construction (`onFinish` returns before storing). No e2e test added:
the UI path is unchanged (the same `settled` event a hidden Settle sends).
