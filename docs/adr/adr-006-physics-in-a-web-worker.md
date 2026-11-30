---
title: ADR 006 - Physics Runs in a Web Worker Behind a Batched Command Protocol
weight: 6
---

- **Date:** 2026-11-30
- **Status:** Proposed

## Context

[#17](https://github.com/ardalis/StickPhysics/issues/17) measured that the main thread spends
≈ 74% of its time in `PhysicsWorld.step` for a 40-stick builder scene (the builder's
`MAX_SCENE_STICKS`), so the page draws at 11–12 fps and every click, key press and camera drag
waits for the step to finish ([plan](../plans/2026-11-30-issue-017-performance.md)). The sim
speed (≈ 0.05× real time at 40 sticks) is a limit of the model ([ADR 001](adr-001-jolt-segmented-stick-bending.md):
3840 Hz substeps); the display rate and input latency are not.
[#106](https://github.com/ardalis/StickPhysics/issues/106) asks to move the Jolt world off the
main thread, with a target of 30 fps at 40 sticks.

Before this change, `src/main.ts` built the `DemoScene`, `SimController`, `PoseRecorder` and
`ReplaySession` on the main thread and stepped them from `requestAnimationFrame`. The UI modules
held direct references into the world:

- `ui/builder.ts` ran `SceneSettler` every frame and read its phase;
- `ui/trigger-panel.ts` set friction on `StickFriction`, poked `SegmentedStick`s
  (`pokeStick`), and read the contact cache (`readContacts`) for the holding threshold;
- `ui/sim-controls.ts` called `SimController` methods and read their results synchronously
  (`stepOnce()` then `time`, `reset()` returning what it restored);
- `ui/replay-controls.ts` drove a `ReplaySession` reading a `PoseRecorder` filled every step;
- `render/scene.ts` read each stick's poses (`readSegmentPoses`, #36) and the loop's α (#30);
- `test-hook.ts`'s `window.__stickPhysics` read Jolt bodies on every property access.

Several of those calls return a value the UI uses at once (`loadScene` returns an error message
that the builder, the stick panel and the press layout editor use to revert an edit).

GitHub Pages cannot send `Cross-Origin-Opener-Policy` / `Cross-Origin-Embedder-Policy`, so the
page is not cross-origin isolated: no `SharedArrayBuffer`, no `Atomics.wait`, and no
multithreaded Jolt build (ADR 001 already rules that out). A worker can only exchange messages.

## Problem Statement

How does the simulation move into a worker while the UI keeps reading poses every frame, the
UI's synchronous calls keep working, the headless Vitest API stays as it is, and the e2e hook
keeps reporting the simulation?

## Decision

### 1. Three layers

- **`src/sim/` is unchanged** and still runs headless: Vitest builds `DemoScene`,
  `SimController` and the rest directly, as before. The worker is just another host.
- **`src/worker/sim-host.ts` (`SimHost`)**, headless (no DOM, no `self`): owns the
  `DemoScene`, `SimController`, `PoseRecorder`, `ReplaySession`, the builder's `SceneSettler`,
  the weave loader's bindings, the user's friction settings and the explosion detector (#15; it samples every frame the worker steps, the state a Reset restores and the state a poke pushes, #108, and switches to slow motion itself). It applies command batches,
  advances by wall-clock time (`tick(dt)`), and produces state messages. Vitest drives it
  in-process.
- **`src/worker/physics.worker.ts`**, a thin entry: loads Jolt (its `.wasm` URL from Vite's
  `?url` import, so it resolves under `/StickPhysics/`), wires `onmessage` / `postMessage` to a
  `SimHost`, and runs its tick timer. Built with `new Worker(new URL('./worker/physics.worker.ts',
import.meta.url), { type: 'module' })` and `worker.format: 'es'`.
- **`src/app/sim-client.ts` (`SimClient`)** on the main thread: sends commands, mirrors the
  latest state, and exposes `RemoteScene` / `RemoteController` objects whose members are the ones
  the UI modules already used (`playing`, `togglePlaying()`, `stepOnce()`, `reset()`,
  `savedTime`, `timeScale`, `stats()`, `onReset()`, `poseVersion`, a stick's
  `readSegmentPoses(out)`, press point `list()` …), so the UI modules change little.

### 2. Who runs the clock

The worker ticks itself (≈ 60 Hz when it keeps up, back to back when a step takes longer) and
calls `SimController.advance(realDt)` with the same 25 ms budget and 24-frame cap as before. The
main thread renders from `requestAnimationFrame` whatever state arrived last. While the page is
hidden the client sends `setVisible(false)` and the worker stops ticking (as `requestAnimationFrame`
stopped the old loop), so a background tab does not burn a core.

A tick that is behind continues through a `MessageChannel` message to itself, not a zero-delay
`setTimeout`: on a busy machine (every core loaded), timers in the worker woke so late that it
ran 4–6 ticks a second and the woven bomb loaded at 0.02× instead of 0.2× (the main-thread loop
managed 0.25× on the same machine).

### 3. Commands: one batch per main-thread task

Every command a main-thread task issues is queued and posted in **one** message at the end of
the task (a microtask flush), with a sequence number:

```ts
type ClientMessage =
  { kind: 'commands'; seq: number; commands: Command[] } | { kind: 'visible'; visible: boolean };
type Command =
  | { type: 'load'; id: number; options: SceneLoadOptions }
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'step' }
  | { type: 'save' }
  | { type: 'reset' }
  | { type: 'clearSaved' }
  | { type: 'timeScale'; value: number }
  | { type: 'surface'; surface: SurfaceId }
  | { type: 'gravity'; gravitySI: number }
  | { type: 'overlay'; on: boolean }
  | { type: 'recording'; on: boolean }
  | { type: 'friction'; global: number | undefined; overrides: [string, number][] }
  | { type: 'poke'; stick: number; point: Vec3; direction: Vec3; milliNewtonSeconds: number }
  | { type: 'removePressPoint'; index: number }
  | { type: 'settle' }
  | { type: 'replay'; action: 'enter' | 'exit' | 'play' | 'pause' }
  | { type: 'seek'; time: number }
  | { type: 'query'; id: number; query: 'holdingFriction' };
```

A batch is applied whole, in order, before the worker posts anything, so a sequence a UI
handler issues together (the builder's "rebuild, then Settle, then play") reaches the worker
as one unit and the next state message reflects all of it. Commands say what the user saw, not
what to flip: replay sends `play` or `pause`, never a toggle, because a replay can reach its end
in the worker while the click is on its way.

### 4. State messages: snapshot, events, replies

The worker posts at most one state message per tick, and only when something changed (a new
frame, a command, a replay frame, or α while something moves, so slow motion glides between
frames), so a paused, idle page exchanges nothing:

```ts
interface StateMessage {
  kind: 'state';
  ack: number; // the last command batch applied
  scene?: SceneInfo; // after a load: names, stick parameters, press point specs …
  snapshot: Snapshot; // the whole mirrored state (below)
  events: HostEvent[]; // reset, settle outcome, weave finished, poke, replay exit, errors
  replies: QueryReply[];
}
```

`Snapshot` carries every number the UI or the hook reads: frame, time, play state, time scale,
measured sim speed and whether it keeps up with the time scale (`keepingUp`: at least half of it
over 0.5 s of wall time), the saved state's time and frame, the loop's α, the pose version and
whether poses moved, `SimStats` (stability only while tracked, re-read at most every 0.25 s),
press point states, the weave and settler phase, replay state, and four typed arrays:

| Array         | Layout per entry                                                            | Size at 40 sticks |
| ------------- | --------------------------------------------------------------------------- | ----------------- |
| `poses`       | `SEGMENT_POSE_STRIDE` (7) per segment, sticks in scene order (#36's layout) | 20 kB             |
| `velocities`  | linear then angular velocity (6) per segment                                | 17 kB             |
| `stickValues` | elastic energy, peak stress ratio, unstable, held, removed (5) per stick    | 1.6 kB            |
| `pressValues` | none: press points (≤ 7) travel as plain objects                            | —                 |

The typed arrays are freshly allocated per message and **transferred** (`postMessage(msg,
[poses.buffer, …])`), so nothing is copied; the main thread keeps the last one it received.
During a replay, `poses` holds the replayed poses (the `ReplaySession`'s stick sources run in the
worker) and α is absent, so views snap to them as before.

### 5. The mirror: optimistic until acknowledged

The UI reads the mirror synchronously. A command that changes a mirrored value also sets that
value locally (playing, time scale, saved time, frame and time after Step or Reset, the settle
phase, replay active / playing / shown time), tagged with the batch's sequence number. A state
message with `ack` below that number does not overwrite it; the first one at or above does. So
`stepOnce()` followed by reading `time` returns the stepped time, `reset()` returns `'saved'` or
`'initial'` from the mirrored saved state exactly as `SimController.reset` decides it, and the
button labels never flicker back while a command is in flight. Values the main thread cannot
predict (positions, energies, contact counts) follow one message later.

`loadScene` stays synchronous: the client validates the options with the same pure checks
`DemoScene` runs before it touches Jolt (`sceneLoadErrors`: preset, stick definition, gravity,
scene description, press layout) and returns the message. The scene swap itself (new views, the
builder and trigger panel attaching) happens when the worker's `scene` arrives. A build that
passes validation and still fails in the worker (out of WASM memory, say) keeps the old scene
running in the worker and is logged, and the first scene's failure is reported like before.

### 6. The test hook

`window.__stickPhysics` keeps its shape (`SimTestHook` and friends), plus `sim.synced`: true once
every command sent so far is reflected, which e2e tests wait for before reading a value that
arrives one message after a click. Its getters read the mirror:
`bodies` from `poses` and `velocities`, `sticks` from `stickValues`, `stability` from the
snapshot. `triggers.poke` returns whether the mirrored stick can be poked (present, not held,
not removed) and `lastPoke` fills in when the worker's poke event arrives.

## Options Considered

### Option 1: Worker host behind a batched command protocol with an optimistic mirror (chosen)

As above. The UI keeps its synchronous shape; the cost is one message of latency for values
the main thread cannot predict, and a protocol to keep in step with the UI.

### Option 2: `SharedArrayBuffer` poses and `Atomics.wait` for synchronous calls

The worker would write poses into shared memory the renderer reads in place, and the main
thread would block on `Atomics.wait` for replies to synchronous calls.

**Rejected because:** `SharedArrayBuffer` needs cross-origin isolation (COOP/COEP headers), which
GitHub Pages cannot send (see the `src/sim/jolt.ts` comment and ADR 001), and the main thread may
not call `Atomics.wait` at all.

### Option 3: Keep the main thread as the clock: post `advance(dt)` from `requestAnimationFrame`

The main thread would send each frame's elapsed time and the worker would step and answer.

**Rejected because:** with one request in flight (needed so requests do not pile up behind a
60 ms step at 40 sticks), the worker would idle between its answer and the next display frame
(up to 16 ms per step); and the replay and settle timers would still need their own wall clock in the
worker. Pausing the worker while the page is hidden gives the one thing this kept (no
background stepping).

### Option 4: Make every UI call asynchronous (`await sim.reset()`)

**Rejected because:** the builder, stick panel, press layout editor, scene file panel and sim
controls all use the synchronous results (revert on error, announce the restored time); making
each `async` reorders their status messages and focus handling, and the e2e suite reads the hook
synchronously. The optimistic mirror gives the same answers without touching their control flow.

### Option 5: Copy poses with structured clone instead of transferring

**Rejected because:** transferring a fresh `ArrayBuffer` is zero-copy and the allocation is
small (≈ 40 kB per message at 40 sticks); a clone copies the same bytes on both sides. Buffer
recycling (the main thread sending spent buffers back) is left for later; at these sizes the
allocation does not show in profiles.

## Rationale

The protocol keeps every Jolt reference in the worker, which is the point: the main thread
renders and handles input, and its frame rate no longer depends on the step cost. Batching per
task gives sequential consistency for the multi-command sequences the UI already issues, and
the optimistic mirror keeps the UI's synchronous contracts without blocking. `SimHost` being
headless means the whole protocol, including the mirror, is tested in Vitest with an in-process
channel, without a browser.

## Consequences

### Positive

- The main thread does no physics: at 40 sticks the page draws at the display rate it can
  render (see the PR for the before/after numbers), and input is handled within a frame.
- Jolt's ≈ 940 kB glue leaves the main bundle: it is loaded by the worker only.
- `src/sim` and its tests are untouched; the host and the client have their own Vitest tests.

### Negative

- **One message of latency** for values the main thread cannot predict: positions and energies
  after a Step, Reset, or poke appear with the next state message (≤ one worker tick, plus the
  step itself). E2E tests that read such a value straight after a click now poll for it.
- **Two copies of some rules.** The optimistic predictions (what Reset restores, Step's time) and
  `sceneLoadErrors` duplicate decisions `SimController` and `DemoScene` make; tests compare the
  mirror's prediction with the host's result so a change in one shows.
- **A build can fail after validation** in the worker; the old scene keeps running there, the
  error is logged, and the panels may show the edit the worker did not build until the next one.
- **Interpolation (#30) reads α from the last message**, extrapolated by the measured sim speed
  and the time since it arrived, rather than from the loop itself. Past 0.9 it eases towards 1
  (hyperbolically, so it keeps rising in floating point), so a late message slows the views
  instead of freezing them.
- **On software WebGL, drawing competes with the worker.** Software rasterization runs in the
  browser's GPU process, at the same time as the physics now, not between steps. With two or more
  such pages on one machine (parallel e2e workers) the worker lost 4–20× of its speed while the
  pages drew 30–40 fps; capping draws brought it back. So on the `software` quality tier (#57),
  while the worker does not keep up (`keepingUp`), at most two draws show each physics frame
  (`MAX_SOFTWARE_DRAWS_PER_FRAME` in `main.ts`). Camera moves and new states still draw at once,
  and a scene that keeps up (slow motion) still draws every display frame. The cost: a single
  software-rendered page at 40 sticks draws ≈ 25 fps instead of ≈ 33 (its UI still runs at
  ≈ 46 frames a second). GPU rendering is not capped.
- **The worker owns the clock**, so a paused tab is the only time it stops; a slow scene keeps one
  core busy while it plays, as it did before on the main thread.

## Future Considerations

- Recycle pose buffers (send spent ones back) if allocation ever shows in a profile.
- A second worker per stick group would not help: one Jolt world cannot be split across threads
  without the multithreaded build, which needs COOP/COEP.

## Related Links

- [#106](https://github.com/ardalis/StickPhysics/issues/106): this change;
  [plan](../plans/2026-11-30-issue-106-physics-worker.md)
- [#17](https://github.com/ardalis/StickPhysics/issues/17): the measurements that deferred it
- [#30](https://github.com/ardalis/StickPhysics/issues/30) (interpolation),
  [#36](https://github.com/ardalis/StickPhysics/issues/36) (pose layout),
  [#44](https://github.com/ardalis/StickPhysics/issues/44) (render on demand)
