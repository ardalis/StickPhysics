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

- [ ] `src/sim/time-scale.ts` (time-scale limits, re-exported from `sim-controller.ts`) and
      `src/sim/scene-load.ts` (`sceneLoadErrors`, the checks `DemoScene` runs before Jolt), so the
      main thread validates without importing Jolt
- [ ] `src/worker/protocol.ts`: message types and pose / velocity / stick array layouts
- [ ] `src/worker/sim-host.ts`: `SimHost` owning scene, controller, recorder, replay, settler,
      friction settings; `apply(batch)`, `tick(dt)`, `takeMessage()`
- [ ] `src/app/sim-client.ts`: `SimClient`, command batching, optimistic mirror, `RemoteScene`,
      `RemoteController`, `RemoteStick`, `RemotePressPoints`

### 3. Worker and app wiring

- [ ] `src/worker/physics.worker.ts` (Jolt `.wasm` via `?url`), `worker.format: 'es'` in Vite
- [ ] `src/main.ts` on the client; `physics-loader.ts` replaced by the worker start-up
- [ ] UI modules on the remote types: builder (Settle in the host), trigger panel (friction
      settings, poke, holding threshold query), sim controls, replay controls, scene controls
- [ ] Interpolation α extrapolated from the last message (ADR 006 Consequences)
- [ ] Main bundle no longer contains Jolt's glue (check the build)

### 4. Tests

- [ ] Vitest `src/worker/sim-host.test.ts`: load, play/pause/step/reset/save through batches;
      snapshot poses equal the scene's `readSegmentPoses`; poke, press point removal, settle
      outcome event, replay enter/seek/exit, friction settings with the weave loading rule,
      holding-friction query, load failure keeps the old scene, idle host posts nothing
- [ ] Vitest `src/app/sim-client.test.ts` (client ↔ host in-process): batching per task,
      optimistic values until acknowledged, reset prediction equals the host's result,
      `sceneLoadErrors` agrees with `DemoScene`'s errors
- [ ] E2E: the existing 45 tests through `window.__stickPhysics`; changes only where a value
      now arrives one message later
- [ ] Measure fps and input latency at 10 and 40 sticks after (same probe)

### 5. Independent review

- [ ] Review of the full diff by a separate agent (correctness, protocol races, security,
      performance, accessibility); address significant findings, record skipped ones here

### 6. Verification

- [ ] `npm run verify`
- [ ] `npm run test:e2e`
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

| Sticks | Variant | rAF / s | Drawn / s | Sim speed | Input latency median / p95 |
| ------ | ------- | ------- | --------- | --------- | -------------------------- |
| 10     | before  | 17      | 17        | 0.14×     | 54 / 94 ms                 |
| 40     | before  | 8.5     | 8.5       | 0.036×    | 160 / 202 ms               |
