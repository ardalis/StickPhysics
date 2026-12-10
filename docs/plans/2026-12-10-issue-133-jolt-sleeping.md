# Issue #133: Spike: enable Jolt sleeping with thresholds scaled to cm units

Issue: https://github.com/ardalis/StickPhysics/issues/133 · Branch: `feat/133-jolt-sleeping`

Prerequisites #131 (freeze when settled) and #132 (gentler contact correction) are closed.

## Assumptions

- A spike: the deliverable is a measured go/no-go recorded in an ADR (ADR 008). The sleep
  switch and thresholds become `PhysicsSettings` so the measurement and any later change use the
  same code path. If the spike says no-go, the default stays off and nothing in the app changes.
- "Every existing physics test passes unchanged" is checked by running the suite with sleeping
  on, whatever the shipped default ends up being.
- The app's worker already freezes a scene once it is back at rest (ADR 007), so sleeping can
  only save steps between a release and that freeze, and in scenes that never come fully to rest.

## Phase 1: Sleep settings in the world

- [x] `PhysicsSettings.allowSleeping`, `pointVelocitySleepThreshold` (cm/s), `timeBeforeSleep`
      (s), applied to Jolt's physics settings and to every body (new bodies follow the world).
- [x] `PhysicsWorld.wakeAll()` and `activeBodyCount`; `restoreState`, `restoreSerializedState`
      and `setGravity` wake every body when sleeping is on (Jolt's state does not hold sleep).

## Phase 2: Measure (spike)

- [x] `src/bench/sleeping.bench.ts` (`npm run bench:sleep`): release each shipped bomb, step to
      rest and a 2 s tail; and a 100-stick field at rest. Off vs candidate thresholds: wall time,
      awake bodies, peak KE / stored, rest pose difference.
- [x] Finding: **no body ever sleeps**, at any threshold (0.003, 0.01, 0.05, 3 cm/s). The
      skipped-rotation pass (#34) calls `BodyInterface.SetRotation` every substep, which resets
      Jolt's sleep timer. Probe: with the pass replaced by a no-op, 90/90 segments of ten resting
      sticks slept within 1 s; with it, 0 after 3 s. Added "no rotation pass" bench rows for the
      upper bound: 31–36% less wall time from release to rest, 100-stick field 3.3× faster.
- [x] Full Vitest suite with sleeping on (0.01 cm/s) and the pass off, as a local experiment
      (reverted): 102 of 1326 tests fail in 24 files (holds, friction triggers, settled states,
      #34's cantilever, …), mostly because nothing wakes a sleeping bomb when friction changes.
      With the pass on, sleeping on changes nothing (no body sleeps).

## Phase 3: Tests (`src/sim/sleeping.test.ts`)

The decision is no-go, so the acceptance tests for a go (a weave under load not sleeping, waking
on a friction change) do not apply. The tests cover what ships:

- [x] Sleeping ships off; the settings reach Jolt and every body, old and new.
- [x] The default threshold lies between the jitter floor and the rest speed.
- [x] The blocker is pinned: with the pass, a resting stick never sleeps, even at 3 cm/s.
- [x] A sleeping stick wakes when an awake stick lands on it (contact), and on a poke
      (`AddImpulse` through the body interface).
- [x] `wakeAll`, a restored snapshot (both kinds), a gravity change and turning sleeping off wake
      the scene.

## Phase 4: Decision

- [x] ADR 008 (no-go, with numbers), `docs/adr/adr-008-jolt-sleeping-stays-off.md`; index updated.
- [x] Comments that said "#13 decides sleeping" (`contacts.ts`, `pose-change.ts`) point at ADR 008.
- [x] Follow-up issue #188: a sleep-compatible rotation pass, wake calls, then sleeping on
      (ADR 008's "What a go would need").

## Phase 5: Review

- [x] Independent review by a separate agent (fresh context) of the full diff: correctness,
      missed acceptance criteria, test gaps, security, performance, accessibility.
- [x] Address all significant findings (or record why not, below).

## Phase 6: Verification

- [x] `npm run verify` passes (before review).
- [x] `npm run verify` passes after the last change.

## Review notes

A fresh-context agent reviewed the full diff. Findings and what was done:

1. **Important:** `applyPhysicsSettings` read and wrote the sleep flag of static bodies (the
   ground), which have no motion properties, so through a null pointer (harmless in this WASM
   build, undefined behaviour). Fixed: static bodies are skipped; test added.
2. The blocker test would pass even if the settings never reached Jolt. Fixed: a positive control
   (the pass replaced by a no-op, the stick sleeps) next to it.
3. `wakeAll` skipped kinematic bodies. Fixed: it wakes every non-static body; test added.
4. Stale "#13" comments, `BODY_DEFAULTS.allowSleeping` overridden silently, `addBodyFromSettings`
   mutating its settings undocumented. Fixed: comments point at ADR 008, both documented.
   `BODY_DEFAULTS.allowSleeping` is kept (pinned by `weave.test.ts`).
5. No follow-up issue; unmet acceptance criteria not stated in the ADR; threshold not through
   `units.ts`. Fixed: #188 filed and linked; ADR has an "Against #133's acceptance criteria"
   section; the default is `velocityToSim(1e-4)`.
6. ADR wording ("every body at rest"; the uncommitted 90-segment probe). Fixed: wording narrowed;
   the probe is now the committed control test.
7. Bench wall times between shipped and on-with-pass rows are within noise (first variant runs
   cold). Not changed in the bench; the ADR says the claim rests on awake counts, not wall time.
