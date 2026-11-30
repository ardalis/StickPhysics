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

- [ ] `PoseChangeTracker` in `src/sim/pose-change.ts`, exported from `src/sim/index.ts`
- [ ] `SimController.poseVersion` / `posesMoving`, refreshed after reset

### 2. Render path

- [ ] `main.ts`: state key from the pose version and press point version; α only while moving
- [ ] Update the comments in `main.ts` and `SceneHandle.render`

### 3. Tests

- [ ] Unit (`src/sim/pose-change.test.ts`): a falling stick bumps every frame; a stick at rest
      stops bumping; a nudge (impulse / press point removal) bumps again; sub-tolerance moves do not
      bump but accumulate; topology change bumps; out-of-world bodies ignored; force arrows don't
      drift while the version stands still (three-point bend held)
- [ ] Unit (`sim-controller.test.ts`): lazy per-frame refresh, `posesMoving`, reset
- [ ] E2E (`render-on-demand.spec.ts`): a playing scene at rest goes idle and removing a press
      point draws again; the slow-motion test starts from Reset (a moving stick)
- [ ] Re-measure the e2e suite at 5 and 10 workers; revisit the cap in `playwright.config.ts`

### 4. Independent review

- [ ] Review of the full diff by a separate agent (correctness, perf, security, a11y)
- [ ] Address significant findings (or record why not)

### 5. Verification

- [ ] `npm run verify`
- [ ] `npm run test:e2e`
