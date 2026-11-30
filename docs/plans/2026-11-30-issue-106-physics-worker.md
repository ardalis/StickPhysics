# Issue #106: Run the physics in a Web Worker

Issue: [#106](https://github.com/ardalis/StickPhysics/issues/106) (part of #3; split out of #17).
Decision record: [ADR 006](../adr/adr-006-physics-in-a-web-worker.md).

## Context

- #17 measured physics at ≈ 74% of the main thread for a 40-stick builder scene: 11–12 fps,
  and every input waits for the step. Target: **30 fps at 40 sticks**, sim speed unchanged.
- GitHub Pages cannot send COOP/COEP: no `SharedArrayBuffer`. Transferable typed arrays only.
- Main-thread sim uses (from `src/main.ts` and the UI modules): scene load/rebuild (sync error
  return), step / play / pause / time scale / save / reset / clear, surface and gravity, contact
  counting and stability tracking (overlay), friction (global and per stick), poke, press point
  removal and their per-frame state, builder Settle (`SceneSettler` every frame), the woven
  bomb's loader events, replay recording and playback, stick poses and α for interpolation,
  per-stick unstable highlight, stats for the overlay, the holding-friction readout, the test hook.

## Assumptions

- The worker ticks itself (ADR 006 §2) with the same 25 ms step budget; it stops while the page
  is hidden.
- Values the main thread cannot predict arrive one state message later. E2E tests that read
  them immediately after a click are changed to poll (listed below), nothing else.
- Firefox ≥ 114, Chrome, Safari ≥ 15 support module workers; the app already needs WebGL2-era
  browsers.

## Phases

### 1. Decision and baseline

- [x] ADR 006: architecture, message protocol, pose transport (transferable typed arrays)
- [x] Baseline fps / input latency at 10 and 40 sticks (headless Chromium probe, numbers below)

### 2. Headless pieces

- [x] `src/sim/time-scale.ts` (time-scale limits, re-exported from `sim-controller.ts`) and
      `src/sim/scene-load.ts` (`sceneLoadErrors`, the checks `DemoScene` runs before Jolt), so the
      main thread validates without importing Jolt
- [x] `src/worker/protocol.ts`: message types and pose / velocity / stick array layouts
- [x] `src/worker/sim-host.ts`: `SimHost` owning scene, controller, recorder, replay, settler,
      friction settings; `apply(batch)`, `tick(dt)`, `takeMessage()`
- [x] `src/app/sim-client.ts`: `SimClient`, command batching, optimistic mirror, `RemoteScene`,
      `RemoteController`, `RemoteStick`, `RemotePressPoints`

### 3. Worker and app wiring

- [x] `src/worker/physics.worker.ts` (Jolt `.wasm` via `?url`), `worker.format: 'es'` in Vite
- [x] `src/main.ts` on the client; `physics-loader.ts` replaced by the worker start-up
- [x] UI modules on the remote types: builder (Settle in the host), trigger panel (friction
      settings, poke, holding threshold query), sim controls, replay controls, scene controls
- [x] Interpolation α extrapolated from the last message (ADR 006 Consequences)
- [x] Main bundle no longer contains Jolt's glue (check the build): main chunk 1.69 MB → 705 kB,
      worker chunk 1.03 MB
- [x] Worker scheduling on a busy machine: behind ticks continue through a `MessageChannel`
      (zero-delay timers woke so late the woven bomb loaded at 0.02× instead of 0.2×)
- [x] Software WebGL: at most 2 draws per physics frame while the worker does not keep up
      (`Snapshot.keepingUp`), measured below; replay sends explicit play / pause

### 4. Tests

- [x] Vitest `src/worker/sim-host.test.ts`: load, play/pause/step/reset/save through batches;
      snapshot poses equal the scene's `readSegmentPoses`; poke, press point removal, settle
      outcome event, replay enter/seek/exit, friction settings with the weave loading rule,
      holding-friction query, load failure keeps the old scene, idle host posts nothing
- [x] Vitest `src/app/sim-client.test.ts` (client ↔ host in-process): batching per task,
      optimistic values until acknowledged, reset prediction equals the host's result,
      `sceneLoadErrors` agrees with `DemoScene`'s errors
- [x] E2E: the existing 45 tests through `window.__stickPhysics`; changes only where a value
      now arrives one message later
- [x] Measure fps and input latency at 10 and 40 sticks after (same probe)

### 5. Independent review

- [x] Review of the full diff by a separate agent (correctness, protocol races, security,
      performance, accessibility). No high-severity findings; it verified the pose / velocity
      layout, events vs scene swaps, batching and acks, the friction loading rule, the worker
      clock, the draw cap logic, the headless constraints, security and the e2e edits.
- [x] Addressed:
  - a failure on the main thread left the worker stepping: `failPhysics` terminates it;
  - a builder edit that passes validation but fails to build in the worker (e.g. a weave it cannot
    plan) stayed in the panel silently: the builder takes it back with "Not applied: …"
    (`BuilderHandle.rebuildFailed`, by load id);
  - poke, press point release, Settle and replay commands now carry the scene id, and the worker
    drops them if another scene replaced it meanwhile (tested);
  - replay exit predicts the live simulation resuming; open holding-friction queries resolve on
    an error; a listener throwing inside a state message reports the error (`failPhysics`);
    `messageerror` is handled;
  - stats are no longer re-read on every settings-only batch (slider drags with the overlay on);
    no per-segment array literal per snapshot; `readSegmentPoses` copies without a view;
  - two probe output files committed by mistake are removed.
- [x] Not addressed, with reasons:
  - a gizmo grabbed again within the ≈ 50 ms before the released drag's rebuild arrives is
    dropped by `attach`: the window is one worker message; tracking drags across rebuilds would
    change the builder's undo coalescing, for an edge case;
  - Settle refused by the worker (a Reset in flight) shows the Reset message for `building`:
    needs a Reset and Settle within one message; the phase shown is still correct;
  - Step / Reset / Save are not scene-scoped: they act on the scene the user sees once it
    arrives, which is what they mean; only the prediction of what Reset restores can be wrong for
    one message;
  - the five-page arming time (66–69 s against 90 s) is recorded above; CI runs two workers;
  - explosion slow motion engages one message later (inherent to the design).

### 6. Verification

- [x] `npm run verify`
- [x] `npm run test:e2e` (47 passed in each of the last two full runs, before and after the review
      fixes; earlier runs showed the load-sensitive failures fixed above)
- [ ] Merge `origin/main`, push, open PR with `Closes #106`

## Automated tests

- Unit / integration (Vitest): `src/worker/sim-host.test.ts`, `src/app/sim-client.test.ts`, the
  `sceneLoadErrors` agreement test. The `src/sim` suite is unchanged (headless API unchanged).
- E2E (Playwright): the existing suite, which now runs the physics in the worker.

## Measurements

Headless Chromium (Playwright, software WebGL), production build, builder scenes of crossed
pairs dropped from staggered heights, playing at 1×, 5 s windows; this workstation had other
agents running. Ad-hoc probe, not committed. Input latency: a key's event timestamp to the next
animation frame after its handler ran.

| Sticks | Variant                               | rAF / s | Drawn / s | Sim speed | Input latency median / p95 |
| ------ | ------------------------------------- | ------- | --------- | --------- | -------------------------- |
| 10     | before (main-thread physics), run 1   | 17      | 17        | 0.14×     | 54 / 94 ms                 |
| 10     | before, run 2 (same session as final) | 18      | 18        | 0.16×     | 59 / 93 ms                 |
| 40     | before, run 1                         | 8.5     | 8.5       | 0.036×    | 160 / 202 ms               |
| 40     | before, run 2                         | 11      | 11        | 0.046×    | 115 / 174 ms               |
| 10     | worker, no draw cap                   | 33      | 33        | 0.15×     | 16 / 28 ms                 |
| 40     | worker, no draw cap                   | 33      | 33        | 0.035×    | 14 / 34 ms                 |
| 10     | worker, final (cap on software WebGL) | 51      | 45        | 0.20×     | 17 / 24 ms                 |
| 40     | worker, final                         | 56      | 26        | 0.055×    | 11 / 19 ms                 |

"No draw cap" is the first working build (also what a GPU-rendered page does: the cap applies to
software WebGL only). rAF / s is the main thread's frame rate (input, camera, panels); drawn / s
is frames the renderer drew.

Parallel pages on one machine (separate browsers, software WebGL, like the e2e workers), woven
bomb loading to armed (3.3 s of sim time), wall time:

| Pages | Before  | Worker, no cap, setTimeout ticks | + MessageChannel ticks | Final (cap) |
| ----- | ------- | -------------------------------- | ---------------------- | ----------- |
| 1     | 10 s    | 13 s                             | —                      | —           |
| 5     | 16–20 s | 123–129 s                        | 290 s (load varied)    | 66–69 s     |

The last column still trails the old main-thread loop with five pages, because the page's
draws and the physics now run at the same time; the e2e woven bomb tests allow 90 s. With one
page and 20 busy processes on the machine: before 0.25×, worker with timer ticks 0.017×, with
MessageChannel ticks 0.20×.

## Merged with #108 and #99

- #108 made a poke sample the explosion detector before pushing, so a Reset and a poke in one
  task still count the explosion. Here the detector moved into the worker (`SimHost`): it
  samples every stepped frame, the state a Reset restores (before any later command of the same
  batch) and the state a poke pushes, and switches to slow motion itself (`explosion` event,
  `Snapshot.explosions`). Tested: a Reset and a release in one batch is detected (and is not,
  without the post-Reset sample).
- #108's slow-motion draw test clicks Reset and counts in one task; here it starts counting at
  the first display frame after `synced` (the restored stick arrives one message later).

## E2E test changes (values that now arrive one message later)

- `e2e/support/sim.ts`: `waitForSynced` waits for `window.__stickPhysics.sim.synced` (new hook
  field: every command sent so far is reflected).
- `controls.spec.ts`: the `sim()` reader waits for `synced` first (positions after Reset).
- `press-points.spec.ts`: reads the saved time after `synced` (the worker saves at its own time);
  a share link that only changes the hash polls for the shared layout.
- `render-on-demand.spec.ts`: slow motion starts counting after Reset has been applied.
- `builder.spec.ts`: polls the body count after Delete (the rebuilt scene arrives later).
- `replay.spec.ts`: records 240 samples instead of 30 before pressing Pause replay, so the
  replay is still playing when its controls show it (one message after the click).
