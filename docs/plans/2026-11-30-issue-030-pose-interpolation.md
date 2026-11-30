# Issue #30: Interpolate rendered poses so slow motion looks smooth

Issue: [#30](https://github.com/ardalis/StickPhysics/issues/30) (follow-up from #11, supports #4).

## Problem

The renderer draws the latest physics frame (1/240 s). At 0.05× a 60 Hz display sees a new
physics frame only every 5 display frames (12 Hz), so slow motion looks steppy.

## Design

Standard fixed-timestep interpolation, kept in the render path:

- **α from the loop.** `FixedStepLoop.alpha` = accumulator / frameDt, clamped to [0, 1).
  `SimController.interpolationAlpha` forwards it while playing and is `undefined` while paused.
- **Two pose buffers per stick view** (`SegmentPoseInterpolator`, `src/render/pose-interpolation.ts`,
  headless): the poses at frame `from` and frame `to` (the latest), plus the blended output
  buffer, all preallocated. A new frame swaps the buffers (no copy) and reads the latest poses
  into `to`.
- **Display time** is `to − 1 + α` frames: one physics frame (≈ 4 ms of sim time) behind the
  latest, the usual price of interpolation. The blend weight is
  `(to − 1 + α − from) / (to − from)`, which is exactly α when one frame was stepped. When
  several frames were stepped in one display frame (normal at 1×), the same display time is
  used, approximated linearly between the two buffered poses, so the latency stays constant
  and frame-rate patterns (1, 2, 1, 2 steps at 144 Hz) do not judder.
- **Blend**: positions lerp; rotations nlerp along the shorter arc (sign-flipped when the
  dot product is negative). Per-frame rotations are tiny, so nlerp is indistinguishable from
  slerp and cheaper.
- **Snap rules** (draw the latest pose exactly, both buffers = latest):
  - paused (α undefined): no interpolation, and a single Step shows exactly the stepped frame;
  - the first draw of a view (a scene rebuild makes new views);
  - an explicit `SceneHandle.snapPoses()`, which `main.ts` calls on every `SimController` reset
    (Reset and snapshot restores, including restores to the frame number already drawn);
  - the frame number went backwards;
  - more frames than the loop's per-tick cap (`DEFAULT_MAX_STEPS_PER_TICK`) arrived at once —
    not continuous loop motion.
- **Render on demand (#44)**: `render(key, frame, α)` asks for a draw when α changes while
  playing, and once when α goes from defined to undefined (a pause snaps to the exact frame).
  Paused, α is undefined and nothing changes, so an idle page stays idle.
- Press point and box views are not interpolated (press points are kinematic and barely move;
  box views are unused by `main.ts`). Noted in the PR.

## Phases

### 1. Loop and controller α

- [x] `FixedStepLoop.alpha` getter (accumulator / frameDt, in [0, 1))
- [x] `SimController.interpolationAlpha` (undefined while paused)
- [x] Unit tests in `loop.test.ts` / `sim-controller.test.ts`

### 2. Interpolator (headless)

- [x] `SegmentPoseInterpolator` with `update(source, frame, alpha)` and `snap()`
- [x] Unit tests (`pose-interpolation.test.ts`): lerp/nlerp math (half-way, shorter arc,
      unit length), α = 0 shows the previous frame, multi-frame weight, snap rules (first
      update, paused, explicit snap, backwards frame, big gap), pose changes every display frame
      at 0.05× through a real `FixedStepLoop`, and no allocation per update

### 3. Scene and main wiring

- [x] Stick views hold an interpolator; `syncViews` deforms and colours from its output
- [x] `render(simStateKey, frame, alpha)` and `snapPoses()` on `SceneHandle`
- [x] `main.ts` passes frame and α, and snaps on reset
- [x] Allocation test in `stick-frame.test.ts` covers the interpolated frame

### 4. Review

- [x] Independent review of the full diff by a separate agent (fresh context): correctness,
      snap rules, render-on-demand, allocations, security, performance, accessibility
- [x] Address all significant findings (record skipped ones here)

### 5. Verification

- [x] `npm run verify`
- [x] `npm run test:e2e`
- [x] Visual check at 0.05× (headless measurement: rendered pose changes every display frame)

## Review findings

Independent review (fresh-context agent) found no significant issues. Addressed:

1. **Poke aimed at the drawn mesh, converted with the live pose** (minor): the hit point is
   now converted into segment coordinates from the drawn (interpolated) poses; the release
   converts back from the live ones, as before.
2. **`addStickView` synced every view with the last draw's frame** (nit): it now syncs only
   the new view, then re-arms its snap.
3. **Snap limit tied to the loop's default cap** (nit): documented at
   `MAX_INTERPOLATED_FRAMES`; a larger cap only snaps (draws the latest frame), never glides.

Not addressed, with reasons:

4. **No test of `main.ts`'s `onReset → snapPoses` wiring**: the e2e hook exposes no drawn pose,
   and adding one for this would widen the test hook beyond this issue. The snap itself is
   unit-tested (`SegmentPoseInterpolator` snap rules), and the e2e slow-motion test counts
   draws; the unit test at 0.05× checks the pose changes every display frame.
5. **Press point views are not interpolated** (nit): kinematic, ~0.02 mm per frame, invisible.
