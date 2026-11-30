# Issue #58: Skip redraws while playing when the scene is at rest

Issue: https://github.com/ardalis/StickPhysics/issues/58 (part of story #2; found in #44)

## Problem

Since #44 the scene draws only when something visible changed, but `src/main.ts` keys the sim
state on `world.frameCount`, and since #30 it passes the loop's α every display frame. So a
playing scene draws every display frame even once every stick is at rest. The issue suggests
"every body asleep", but Jolt sleeping is off in this project (`BODY_DEFAULTS.allowSleeping`
is false, `src/sim/world.ts`), so that never happens.

## Design

- **`PoseChangeTracker`** (`src/sim/pose-change.ts`, headless): keeps a reference pose for every
  non-static body in the world and a `version` that bumps only when some body moved further
  than a tolerance from its reference since the last bump; a bump re-references every body.
  - Moved = centre displacement > `tolerance`, or rotation angle × the body's bounding radius
    > `tolerance` (so no point of the body moved more than ≈ 2 × tolerance unseen).
  - Default tolerance **10 µm** (0.001 cm): at the closest zoom (3 cm, 40° FOV) a 720 px canvas
    shows ≈ 30 µm per pixel, so the drawn pose is at most ≈ 2/3 px stale; above the resting
    jitter floor measured in #9 (≈ 4 µm), so a resting stick does not keep bumping.
  - Allocation-free per update: preallocated `Float64Array`s; the body list (and per-body
    radius / rotation threshold) is rebuilt only when `world.topologyVersion` changes (which
    bumps the version). Bodies that left the world (below `OUT_OF_WORLD_HEIGHT`, #83) are ignored
    like in the equilibrium detector: they would keep falling forever.
- **`SimController`** owns one tracker, updated lazily once per simulated frame (and again after a
  reset): `poseVersion` and `posesMoving` (whether the latest frame bumped). Press point force
  arrows follow too: forces are estimated from the stick's joint angles and the press point
  bodies are in the world, so an arrow can only change when a tracked body moved.
- **`main.ts`**: the scene state key becomes `${poseVersion}:${pressPoints.version}` instead of
  the frame number, and α is passed only while `posesMoving`; otherwise `undefined`. The scene
  already treats a change of α to undefined as one draw that snaps to the latest frame, so the
  last draw before going idle shows the exact resting pose, and interpolation (#30) is unchanged
  while things move. Paused behaviour is unchanged (α was already undefined; a Step that moves
  nothing visible no longer redraws, which is correct). Reset still asks for a draw via
  `snapPoses`.
- Tension colours come from the drawn poses, so they cannot go stale either. The #13 highlight
  is compared separately each frame (unchanged).

## Assumptions

- A sub-pixel creep (slower than tolerance per display frame) draws in steps of ≤ 10 µm, snapped
  rather than interpolated. That is invisible by construction.
- Static bodies (the ground) never move and are skipped.

## Phases

### 1. Signal (sim)

- [x] `PoseChangeTracker` in `src/sim/pose-change.ts`, exported from `src/sim/index.ts`
- [x] `SimController.poseVersion` / `posesMoving`, refreshed after reset

### 2. Render path

- [x] `main.ts`: state key from the pose version and press point version; α only while moving
- [x] Update the comments in `main.ts` and `SceneHandle.render`

### 3. Tests

- [x] Unit (`src/sim/pose-change.test.ts`): a falling stick bumps every frame; a stick at rest
      stops bumping; a nudge (impulse / press point removal) bumps again; sub-tolerance moves do not
      bump but accumulate; topology change bumps; out-of-world bodies ignored; force arrows don't
      drift while the version stands still (three-point bend held)
- [x] Unit (`sim-controller.test.ts`): lazy per-frame refresh, `posesMoving`, reset
- [x] E2E (`render-on-demand.spec.ts`): a playing scene at rest goes idle and removing a press
      point draws again; the slow-motion test starts from Reset (a moving stick)
- [x] Re-measure the e2e suite at 5 and 10 workers; revisit the cap in `playwright.config.ts`

### 4. Independent review

- [x] Review of the full diff by a separate agent (correctness, perf, security, a11y)
- [x] Address significant findings (or record why not)

### 5. Verification

- [x] `npm run verify`
- [x] `npm run test:e2e`

## Review findings (separate agent) and what was done

1. Reset test did not pin `posesFrame = NaN` in `reset()`: **fixed**. The test now restores a
   save to the frame already looked at, with a different pose, and fails without the line
   (checked with a mutant).
2. `touching` can flip at its 300 µm gap threshold on a sub-tolerance move, leaving an arrow
   stale: **fixed**. `PressPoints.touchingMask` (cached per frame) is part of the render key.
   The fitted force itself drifts under 0.05 N (0.1 mm of arrow) in the held bend (unit test).
   The main.ts comment no longer says forces cannot change.
3. The slow-motion e2e could outlast the fall on a slow runner: **fixed**. It counts 30 display
   frames, not 60 (the stick falls for about 2.8 s of wall time at 0.05×).
4. The pose read ran outside the frame's `try`/`catch`: **fixed**. The key and `posesMoving` are
   read inside it.
5. The "2/3 px" note was in CSS px: **fixed** (it now says 1.3 device px at DPR 2).
6. The slow-creep test asserted exactly at the threshold: **fixed**. It skips a 1e-6 cm band
   around the threshold, like the rotation test.

Not done: no unit test of main.ts's wiring (main.ts is not unit-testable; the e2e tests cover
it), and no NaN-path test (the world already throws on a non-finite pose, #87).

## Worker cap re-measurement

20 logical CPUs, other worktrees busy on the machine, so the numbers are noisy. Full suite:

|                      | 5 workers      | 10 workers               |
| -------------------- | -------------- | ------------------------ |
| origin/main (no #58) | 66 s, 108 s    | 66 s (1 failure), 53.5 s |
| this branch          | 43.4 s, 42.7 s | 40.3 s, 60 s             |

10 workers gains nothing over 5, so the cap (one per 4 logical CPUs) stays; only the comment in
`playwright.config.ts` was updated.
