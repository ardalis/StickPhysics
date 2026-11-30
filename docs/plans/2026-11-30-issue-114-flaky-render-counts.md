# Issue #114: flaky e2e render-on-demand draw counts under CI CPU load

<https://github.com/ardalis/StickPhysics/issues/114>

## Findings

Reproduced with scratch specs (not committed). They ran under CDP
`Emulation.setCPUThrottlingRate` (6×, 20×), which slows only the page's main thread, and under
real contention: 8–16 Playwright workers plus 12 busy-loop Node processes on a 20-thread
machine. Real contention also slows the physics worker and the GPU process.

1. **`replay.spec.ts:152`, a paused replay drew 3 more frames: test timing, not a
   render-on-demand bug.** Since #106 the replay runs in the physics worker. `Pause replay`
   sends a command and the page _predicts_ the paused state at once (ADR 006 §5), so the button
   reads "Play replay" before the worker has applied the pause. Replay frames the worker
   produced before it saw the command still arrive and draw. Each one has a new shown time, so it
   is a real change, and the gate is right to draw it. Traced per display frame, with the click
   and the sample in one task: the shown time moved once more after the click (e.g.
   0.0725 → 0.1003 s) and that frame drew (`extra: 1` in 3 of 8 runs). Once
   `window.__stickPhysics.sim.synced` was true, every run drew **0** frames in the next 500 ms
   (32 runs at 20× throttle and under contention). On CI the worker is slow too, so more messages
   are in flight, hence 3. The test sampled `render.frames` as soon as the predicted label showed.
   - Not filed as a bug: the replay running on for one worker round trip after Pause is how every
     optimistic command behaves (ADR 006). The frames it shows are real recorded frames, and the
     paused frame is the one the scrubber then reports.
2. **`render-on-demand.spec.ts:66`, a playing scene drew only 4 frames: test timing (already
   fixed by #130).** At 1× the demo stick's fall lasts about 0.14 s of sim time. Since #58 a scene
   at rest draws nothing, so the draw count was bounded by the frame rate during that fall. #130
   runs the fall at 0.05× (about 2.8 s of wall time), so the `> start + 5` check holds down to
   about 2 fps. Reviewed: the check still fails if a playing, moving scene stops drawing, and the
   slow-motion test right after it checks that every display frame draws. One leftover (found in
   review): the test turned the debug overlay on only after the draw count passed, then expected
   a number for its frame rate. On a slow page that read could fall after the landing, when the
   overlay rightly says "idle". The overlay now goes up before Reset and is read during the fall.
3. **Other draw-count assertions** (`render.frames` is read only in these two specs):
   - Release in the three-point bend (`> idleFrames + 5` at 1×): the released stick is still
     moving 5 s later (the sim advances only 0.3–0.65 s in that time), so it drew 62–148 frames
     even at 20×. Robust, no change.
   - `expectDrawn` (`> before`) and `expectIdle` (polls until a 600 ms window draws nothing,
     for up to 30 s): no frame-rate dependence beyond their timeouts.
   - Slow-motion test: bounded by the fall since #108.

## Phase 1: Fix the paused-replay idle check

- [x] `replay.spec.ts`: after `Play replay` shows, wait until the page is synced with the worker
      (`waitForSynced`) and one display frame has passed. That frame may draw the frame the worker
      paused on. Then expect **exactly 0** draws over 500 ms, as before. The guarantee is
      unchanged: a paused replay never redraws.
- [x] `render-on-demand.spec.ts`: show the debug overlay before Reset and read its frame rate
      during the fall (review finding).
- [x] Mutation check: a paused replay that redraws every frame (or once later) still fails the
      test.

## Automated tests

- e2e only: `e2e/replay.spec.ts` (the paused-replay test). No app code changes, so no Vitest
  changes.

## Phase 2: Prove it

- [x] Scratch repro under throttling and contention (above).
- [x] `replay.spec.ts` and `render-on-demand.spec.ts` with `--repeat-each` under contention.

## Phase 3: Independent review

- [x] Review of the full diff by a separate agent (fresh context). It agreed with the diagnosis
      and the rAF ordering argument.
- [x] Address significant findings: the overlay read above. Out of scope, filed as #134: the
      "no poke happened" checks in `mobile.spec.ts` wait a fixed 500 ms for a worker reply, so
      they can pass when they should fail. Not addressed: a `ResizeObserver` draw after the ack
      (theoretical; the canvas size does not depend on the replay controls' text).

## Phase 4: Verification

- [ ] `npm run verify`
- [ ] `npm run test:e2e`
