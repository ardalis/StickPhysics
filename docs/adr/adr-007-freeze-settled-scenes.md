---
title: ADR 007 - Freeze Settled Scenes, Settle Out of Sight, and Ship Settled Woven Bombs
weight: 7
---

- **Date:** 2026-11-30
- **Status:** Proposed

## Context

A held pose is not static in the simulation. Every substep Jolt re-solves the contacts, friction
and the stiff joint springs, so small corrections show up as motion (#61, #84, #99). Jolt sleeping
is off (`BODY_DEFAULTS.allowSleeping = false`, `src/sim/world.ts`), so once `SceneSettler` and
`EquilibriumDetector` report rest, the worker (ADR 006) keeps stepping the scene anyway. The woven
bomb visibly jittered and crept for its whole load: the `WeaveLoader` settle takes 4.1 s of sim
time, which took about 10 s of wall time in the browser before #131 (median of 3 runs, headless
Chromium; see the [plan](../plans/2026-11-30-issue-131-freeze-settled.md)). Settling the same bomb
headless in Node, with no UI at all, took 7–9 s, so stepping itself is the cost: hiding the render
could not make loading much faster on its own.

[#131](https://github.com/ardalis/StickPhysics/issues/131) asks that a loaded or built bomb appear
already at rest, stay perfectly still until disturbed, and settle out of sight as fast as the
machine allows, with Settle visible only in debug mode.

Two facts found while spiking it shape the decision:

- `PhysicsWorld.saveState` keeps its state in a Jolt `StateRecorderImpl`, inside WASM memory and
  tied to one world. A `StateRecorderJS` gives the same state as bytes: 16.7 kB for the armed
  woven bomb.
- Restoring those bytes into a **fresh** world of the same scene diverged on the first step
  (15 cm/s). Jolt scales warm-start impulses by this step's length over the previous step's. That
  previous length is part of Jolt's _global_ state, which `snapshotStateMask` leaves out (it also
  holds gravity, a user setting). A fresh world has it at 0. With the global state included, and
  the world's own gravity put back, the restore is bit-exact: after 300 frames, every body's
  position and velocity matched the original.

## Problem Statement

How does a settled scene stop moving entirely without losing or adding energy? How does Settle
run fast and out of sight while staying inspectable? And how do the built-in bombs avoid paying
for the settle at all?

## Decision

### 1. Freezing is a `SimController` state; the worker host decides when

`SimController` gains `freeze()`, `thaw()` and `frozen`. While frozen, `advance` runs no frame,
playing or not, so `simSpeed` is 0, `interpolationAlpha` is undefined and `posesMoving` is false.
The worker therefore sends no state messages and the page renders nothing new (#44). `stepOnce`
and `reset` thaw. Play and pause still change `playing`, which applies again once thawed.

No step runs while frozen, so the world at thaw is bit-identical to the world at freeze. The
issue's "restore the exact settled snapshot at unfreeze" holds by construction, with no restore
needed: stored energy at thaw equals stored energy at freeze (tested). Reset still restores the
saved snapshot as before.

`SimHost` (`src/worker/sim-host.ts`):

- **Freezes** on the frame the woven bomb arms or the builder's Settle ends at rest (after the
  existing save), and after a Reset that restores a state saved at rest. A state is at rest only
  under the settings it came to rest under (friction, gravity, surface: `settingsKey`). A woven
  bomb settles at its own μ and gets the user's friction only once armed, so a bomb armed under
  a user friction too low to hold it is not frozen: it runs, goes off as it did before, and
  freezes once its sticks have stopped (below). Reset works the same way: it freezes the saved
  state only if the settings still match the ones it rested under (`savedAtRest`).
- **Thaws** before a command that changes the scene: poke, a friction setting that differs from
  the current one, a surface or gravity change, releasing a press point, Step. A new scene starts
  unfrozen. Play/Pause, time scale, recording, the overlay and replay do not thaw: a replay shows
  recorded poses and never changes the live scene.
- **Freezes again at rest.** A scene thawed after freezing is watched by an `EquilibriumDetector`
  over every body (default rest speed 0.05 cm/s for 0.5 s). Once at rest it freezes again: after a
  friction change that still holds, a poke that did not set it off, or an explosion whose sticks
  have stopped. Otherwise one friction tweak would bring the jitter back for good.

### 2. Settle runs out of sight outside debug mode

"Debug mode" is the existing debug overlay toggle, already sent to the worker as the `overlay`
command, so `src/ui/debug-overlay.ts` is unchanged. While the woven bomb loads or the builder
settles and the overlay is hidden, the host:

- ignores pokes, which the page aims at the poses it shows, not where the sticks are now;
- calls `SimController.fastForward` instead of `advance`: whole frames for up to
  `HIDDEN_SETTLE_BUDGET_SECONDS` (50 ms) of wall time per tick, playing or paused, ignoring the
  time scale;
- turns the recorder off (a disabled `PoseRecorder` clears itself on the next step);
- sends the poses captured when settling started, their pose version, no α and
  `preparing: true` in the `Snapshot`. The views never move and snap to the settled poses when it
  ends.

Progress shows in the builder's existing Settle progress, and for the woven bomb in the Explosion
panel's status line: "Preparing the bomb…" while it settles, then "The bomb is armed: …" (one
live-region announcement each). With the overlay shown, Settle runs visibly at the time scale,
exactly as before, and a woven bomb always loads by settling, even with a shipped or cached
state, so it can be watched.

### 3. Settled woven bombs as data: shipped, and cached for the session

`PhysicsWorld.serializeState()` / `restoreSerializedState()` move a world's state in and out as
bytes, including Jolt's global part. The restore keeps the world's gravity, and if Jolt refuses
the bytes it puts the world back and returns false. `src/sim/settled-states.ts` keys a woven
bomb's armed state by everything that shapes its settle (`settledStateKey`: preset, stick values
without the name, surface, gravity, a format number) and stores it as base64 plus the loader's
`SettlerState`.

- **Shipped:** `src/sim/settled-states.data.ts` holds the standard and jumbo woven bombs at the
  default surface and gravity (42 kB of source, worker chunk only). It is generated by
  `npm run bake:settled` (`scripts/bake-settled-states.mjs`).
  `src/sim/settled-states.test.ts` settles each bomb afresh and fails, naming the script, when a
  shipped state no longer fits today's physics. The tolerances were set from measurement (the
  numbers are in the test's comment and the plan). Settling with gravity perturbed by 1e-7 to
  3e-6 (float-level noise) moves the rest pose by up to 1.24 mm (the standard bomb has two rest
  poses), the arming time by up to 349 frames, and the stored energy by up to 0.15%. So pose
  and arming time cannot tell a small physics change from noise; they overlap. The guard
  therefore checks:
  - both settled;
  - stored energy within 0.5% of a fresh settle (E ±1% moves it 0.95%);
  - the shipped state, restored into today's code, stays at rest for 1 s (peak speed below the
    0.05 cm/s rest speed: 0.0006–0.011 cm/s as shipped; 0.055–5.9 cm/s with E ±1%);
  - positions within 2.5 mm, to catch a changed layout.

  It passes on Windows and on Linux (`node:24` container); the standard bomb's numbers are
  identical on both, and the jumbo bomb's differ only within its natural spread.

- **Across platforms the float path is not bit-identical.** The jumbo bomb settled on the same
  frame on Windows (where the states were baked) and on Linux CI, but with a different residual
  speed (1.5e-4 vs 1.1e-4 cm/s), as the jumbo weave was platform-sensitive before (#107). So the
  guard does not compare bytes. Re-baking on Linux would only move the mismatch to Windows.
  Loading a shipped state on another platform is still correct: the restore itself is bit-exact
  (it copies the bytes into Jolt), and what it restores is a state at rest from the same code
  and Jolt build. What can differ across platforms is the continuation, the explosion after a
  poke, in its last bits, exactly as two platforms settling the bomb themselves would. The
  explosion tests check outcomes, not trajectories, so they hold either way.
- **Session cache:** `SettledStateCache` in the host starts with the shipped states and adds every
  bomb that arms during the session (newest 8). Outside debug mode, a woven bomb whose key is known
  loads armed:
  restore, `WeaveLoader.restore`, save, freeze, and a `weaveFinished` event, as if it had just
  armed. Reset after an explosion returns to it, frozen.

Share links and saved scenes hold a scene description, not a physics state. A shared woven bomb
loads like the preset (shipped or cached); a shared builder scene freezes once its Settle ends.

## Options Considered

### Option 1: Freeze in the controller, hide Settle in the host, ship settled states (chosen)

As above. Freezing costs nothing per frame and keeps the world exact. Hiding Settle needs only
the overlay flag the host already has. The shipped states turn the built-in bombs' load into a
restore (about 0.1 s).

### Option 2: Turn on Jolt sleeping

**Rejected (for this issue) because:** Jolt's sleep thresholds assume SI units, while the sim runs
in cm. A bent stick resting under load in a weave must not sleep in an unbalanced state and then
snap when woken. Sleeping would also not make the pose bit-identical while idle, and it would not
remove the settle wait. Tracked as the spike #133.

### Option 3: Ship settled poses (positions and rotations) instead of Jolt's state

**Rejected because:** without the contact cache and the constraints' warm-start impulses, the
first step after a load would be a cold start under the weave's full load. That is the 15 cm/s
jump measured above, so the "armed" bomb would not be the armed bomb.

### Option 4: Cache per session only, ship nothing

**Rejected because:** the first load is the one every visitor sees, and it would still take
about 4 s even when hidden. The bytes come from the same Jolt build (`jolt-physics` is pinned to
`1.1.2`) and the same scene code, and the guard test catches drift, so shipping is safe.

### Option 5: Restore the settled snapshot at every unfreeze

**Rejected because:** no step runs while frozen, so a restore would be a no-op at best. A command
that thaws and then acts in the same batch (a poke) would also need ordering care so the restore
does not undo it.

## Rationale

The owner's goal is a bomb that looks finished the moment it appears and does not move until
touched. Freezing gives "does not move" exactly. Shipping the settled state gives "looks
finished" for the built-in bombs. The hidden Settle covers every other bomb (custom sticks, other
gravity or surface, builder scenes) at up to the machine's full speed with nothing to watch. All
three stay headless and testable in Vitest. The only new protocol fields are two booleans.

## Consequences

### Positive

- Selecting the woven bomb went from ≈ 9.5 s to ≈ 0.09 s to an armed, frozen bomb, and a bomb
  without a shipped state from ≈ 6.1 s to ≈ 4.2 s (gravity 9.5 m/s²; headless Chromium, median of
  3 interleaved runs; see the PR).
- A frozen scene costs no CPU, sends no messages and draws nothing (render on demand reports
  idle).
- On one platform, a restored bomb explodes bit for bit like one that armed by settling
  (tested); across platforms the explosion may differ in its last bits (see Decision 3). The
  explosion energy tests are unchanged.

### Negative

- **The shipped states go stale whenever the physics changes** (tuning, Jolt settings, weave
  layout, a Jolt upgrade). The guard test fails until someone runs `npm run bake:settled`, and
  two parallel PRs that both touch the physics will both need to regenerate the file. A Jolt
  build that refuses the bytes falls back to settling. One that accepts the bytes but settles
  differently is caught only by the test, and only beyond its tolerances.
- **Two copies of the bomb's armed state** (the shipped data and what settling produces) must be
  kept equal, by the test.
- **The hidden Settle runs while paused.** Loading is treated as preparation, not playback, so a
  paused user who selects the bomb sees sim time jump to the armed time.
- **While preparing, the views show the built (stress-free) bomb**, then snap to the settled pose.
- **Re-freezing uses the equilibrium detector's thresholds** (0.05 cm/s for 0.5 s). A scene that
  creeps slower than that freezes mid-creep. A later change thaws it again.

## Future Considerations

- #133 (Jolt sleeping) may make the post-explosion scene cheaper. #132 (gentler contact
  correction) measured softer contact correction, more settling damping and other solver
  iterations and changed nothing (ADR 001's #132 amendment), so the settled states stand. A
  future physics change must rerun `npm run bake:settled`.
- A builder scene's Settle could use the same cache, keyed by its description.

## Related Links

- [#131](https://github.com/ardalis/StickPhysics/issues/131): this change;
  [plan](../plans/2026-11-30-issue-131-freeze-settled.md)
- [ADR 006](adr-006-physics-in-a-web-worker.md): the worker host and protocol this extends
- [#13](https://github.com/ardalis/StickPhysics/issues/13) (equilibrium detection),
  [#67](https://github.com/ardalis/StickPhysics/issues/67) (settler),
  [#84](https://github.com/ardalis/StickPhysics/issues/84) (weave Baumgarte)
