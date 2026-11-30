# Issue #126: Recover from a physics or worker error without reloading the page

[#126](https://github.com/ardalis/StickPhysics/issues/126) (part of story #3, found while fixing
#119).

## Problem

`failPhysics` (`src/main.ts`) terminates the worker, disables every panel and asks for a reload.
The builder's work since the last save is lost. Paths that end there today: a throw while
stepping (`NonFiniteBodyStateError` and others, the host's `error` event), a worker `error` /
`messageerror`, the engine failing to start, and a first scene that cannot be built.

## Goal (from the issue)

- Keep the builder's description and undo history on the main thread through the failure.
- A "Restart simulation" action: a new worker, rebuilding the last scene that built, or the
  previous builder description when the current one is what failed.
- A first load that fails falls back to the default scene with a message.
- An e2e test that forces a worker step error (test-only hook) and recovers without a reload.
- Keep logging the original error to the console.

## Decisions

- **Restart = a fresh worker and a fresh `SimClient`** (ADR 006 says a restart needs one or a
  reset; a fresh client has no stale sequence numbers, predictions or queries). `main.ts` keeps
  `worker` / `client` in variables that a `startPhysics()` replaces; listeners check they belong
  to the current client. Settings the worker keeps across scenes (overlay, recording, slow
  motion on explosion, visibility, the user's friction) are sent again to the new worker.
- **What to rebuild** is decided by a small headless `RecoveryPlanner` (`src/app/recovery.ts`):
  - the scene that failed was a **builder scene built from a builder edit and still settling**
    (or never built): the edit is what failed, so it is taken back (the builder's undo history
    keeps everything else) and the previous description is rebuilt; the builder says why;
  - otherwise the **last scene that built** is rebuilt with the options it was built with (same
    preset, stick, surface, gravity, builder description, press layout). A failure after the
    scene ran for a while (a poke that went non-finite, say) is not the scene's fault;
  - a **restart whose rebuilt scene fails again** (or is refused) before any other scene built falls back to
    the default scene (the preset the page starts with, the default stick), so the page is
    never stuck in a loop. The builder's description stays; choosing the builder rebuilds it.
- **A first load that fails** (no scene yet: `onLoadFailed`, or `loadScene`'s validation) falls
  back to the default scene with a message in the status line, instead of ending the page. Only
  if the default itself fails does the page show the recovery message.
- **The recovery message** is a banner over the 3D view (`role="alert"`, visible on phones too,
  where the status line is inside the drawer): "The simulation stopped after an error." and a
  "Restart simulation" button that gets focus. While the simulation is stopped, the panels stay
  disabled, as before, but the builder keeps its description and undo history.
- **Test-only failure command**: `{ type: 'testFail', mode: 'step' | 'worker' }`. `step` makes the
  host's next tick throw (the `error` event path); `worker` throws in the worker outside the host
  (the worker `error` event path). It is reachable only through `window.__stickPhysics.debug`,
  and does no harm beyond stopping the user's own simulation, which Restart then recovers.
- The original error is still logged with `console.error` on every path.

## Phases

### 1. Recovery planner (Vitest)

- [x] `src/app/recovery.ts`: records each scene that builds (options, whether it came from a
      builder edit), each failure (scene, its build phase), and restarts; answers what to
      rebuild: `same`, `takeBackEdit`, or `default`.
- [x] `src/app/recovery.test.ts`: each rule above, including a restart that fails again and a
      user action that clears it.

### 2. Worker: a test-only failure

- [x] `protocol.ts`: the `testFail` command. `sim-host.ts`: `mode: 'step'` throws on the next tick.
      `physics.worker.ts`: `mode: 'worker'` throws outside the host.
- [x] `sim-host.test.ts`: a forced step failure emits the `error` event and stops ticking.

### 3. Main thread: restart

- [x] `main.ts`: `startPhysics()` creates the worker and client and wires every listener; the
      failure paths call `stopPhysics(reason, error)` (logs, terminates, disables, shows the
      banner); Restart re-enables nothing until the new scene attaches.
- [x] Builder: a way to take back the last edit without rebuilding (`takeBackEdit(reason)`), and
      to know whether the last builder load came from an edit.
- [x] Trigger panel: expose the slow-motion setting so a new worker gets it.
- [x] First-load fallback to the default scene with a message.
- [x] Recovery banner in `index.html` + styles (desktop and phone).
- [x] Test hook: `debug.failPhysics(mode)`, and `physics` back to `ready` after a restart.

### 4. E2E (Playwright)

- [x] Force a step error on a running scene → banner shows, the page is not reloaded (a marker
      on `window` survives), Restart → the same scene runs again.
- [x] Builder: build sticks, force a failure → the description and undo history survive Restart;
      a failure during a fresh edit's Settle takes that edit back.
- [x] Force a worker `error` event → Restart recovers.
- [x] A restart that fails again falls back to the default scene.

### 5. Independent review

- [ ] A separate agent reviews the full diff; significant findings addressed or recorded here.

### 6. Verification

- [ ] `npm run verify` passes.
- [ ] `npm run test:e2e -- --workers=2` passes.
