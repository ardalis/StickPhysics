# Issue #87: thirty freely bending sticks in one world, one stick's pose becomes NaN

Issue: https://github.com/ardalis/StickPhysics/issues/87 (labels `task`, `physics`; part of #4)

## Findings (reproduced before any code change)

Reproduced deterministically on `main` (dba7337) with the issue's Vitest snippet: stick 19's
segment positions are `NaN` after frame 135 (substep 2146).

Tracing every body after every substep:

- **#34's manual rotation never runs before the NaN**: no body is under the 1e-6 rad/substep
  threshold (every stick is spinning at tens of rad/s or more). That suspect is ruled out.
- The NaN appears **inside `JoltInterface.Step`** (position and velocities, not rotation).
- Stick 19 is a **victim**. At substep 2108 every one of its segments jumps from ~2 rad/s to the
  1e4 rad/s / 1e4 cm/s body clamp in one substep, because stick 29 hits it (closest segment
  centres 0.23 cm apart).
- Sticks 23, 26 and 29 are **already at the 1e4 clamp, with ±2.5 rad joint angles, after the
  first substep**. Stick 29 alone in a world runs at the clamp the whole time (finite, but
  meaningless). Removing a stick changes which debris hits what, which is why the issue saw
  "remove any one stick and it passes".

**Root cause:** the repro's rotation axis `vec3(sin i, 1, cos i)` has length √2.
`quatFromAxisAngle` documents a unit axis but does not normalize, so it returns a quaternion
of norm √(1 + sin²(0.05·i)), up to 1.41 for stick 29. Nothing downstream checks:

- `createStick` places the segments with `rotateVec3(q, …)`, which scales by |q|² for a
  non-unit q, so the segments start too far apart and the hinge anchors do not meet;
- Jolt accepts the non-unit quaternion as the body rotation (its release build does not
  assert), so the hinge's position solve starts far from satisfied and blows the chain up.

With the axis normalized, all 30 sticks stay finite for 400 frames (peak |ω| 22.8 rad/s,
plausible for a snapping stick). The same unnormalized axis is in
`src/render/stick-curve.bench.ts` (#36's benchmark), so that benchmark measured exploding sticks.

The final NaN is Jolt colliding two bodies that are both at the velocity clamp. That is a
consequence, not the cause; the guard below catches it if it happens again for another reason.

## Assumptions

- A non-unit rotation passed to the world is a caller bug. Rotations within a small tolerance
  (1e-4 in norm, which covers float32 round trips and chained float64 products) are normalized
  silently. Anything further off throws a `RangeError`, as other invalid inputs do here.
- `quatFromAxisAngle` normalizes its axis (a cheap fix that removes the footgun) and throws
  for a zero or non-finite axis.
- The NaN guard runs **always**, once per frame (not per substep), if its measured cost is
  negligible next to the 16 Jolt substeps; otherwise dev/test only. It throws an error that
  names the body (a label set by the body's owner, e.g. `stick 20 segment 0`, plus its Jolt
  body ID), the frame, and which quantity went non-finite.

## Phase 1: Regression test (red first)

- [x] Reproduce and locate the first non-finite value (scratch diagnostics, not committed)
- [x] `world.test.ts` / `stick-body.test.ts`: the issue's 30-stick scene with the issue's
      exact (unnormalized) axis stays finite for 200 frames and every |ω| stays far below the
      clamp. Fails on `main`, passes after the fix
- [x] Unit tests: `quatFromAxisAngle` returns a unit quaternion for a non-unit axis, and
      throws for a zero/non-finite axis

## Phase 2: Fix the cause

- [x] `math.ts`: `quatFromAxisAngle` normalizes the axis; add `toUnitQuat(q, context)` that
      normalizes near-unit quaternions and throws for non-finite or clearly non-unit ones
- [x] `createStick`, `PhysicsWorld.addBox` and `PressPoints` (which places bodies in the
      stick's frame) run their rotation through `toUnitQuat`
- [x] Tests: `createStick` / `addBox` throw for a non-unit rotation (norm 1.2) and accept a
      near-unit one (norm 1 + 1e-6) and store it normalized

## Phase 3: NaN guard in `PhysicsWorld.step`

- [x] `SimBody.label` (optional), set by `createStick` (`stick <group> segment <i>`) and
      `addBox` (`spec.label`)
- [x] After each frame, check position, rotation and both velocities of every dynamic body;
      throw `NonFiniteBodyStateError` (with `.body`, `.frame`) naming the body
- [x] Measure the guard's cost on the 30-stick scene; record it here and in the doc comment
- [x] Test: corrupt a body's velocity (`SetLinearVelocity(NaN)`), and `step()` throws an error
      naming that body's label and Jolt ID

## Phase 4: Follow-ups in scope

- [x] Normalize the axis in `src/render/stick-curve.bench.ts` (automatic via the fix; check
      the benchmark still runs)

## Phase 5: Independent review

- [x] A separate agent (fresh context) reviews the full diff against #87's tasks: correctness,
      test coverage, regressions, security, performance (guard cost), accessibility (n/a, no UI)
- [x] Address all significant findings; record any skipped ones and why below

## Phase 6: Verification

- [x] Merge `origin/main`
- [x] `npm run verify` passes (typecheck, lint, format check, unit tests, build)
- [x] Push `fix/87-nan-many-sticks`, open PR with `Closes #87`

## Notes

- **Red first:** with the fix stashed, the three `#87` tests in `stick-body.test.ts` fail
  (NaN/clamp, segments not joined, no throw); with it they pass.
- **Guard cost** (30-stick scene, 270 bodies, this machine): 0.11 ms per frame against 28.8 ms
  for the frame's 16 substeps, 0.37%. So it runs always, not only in dev/test.
- The 30-stick regression test takes ~5 s alone (≈ 12 s under a parallel run), so it has a
  60 s timeout like the other slow sim tests.
- `stick-curve.bench.ts` is render-only (it fits curves to computed poses, no physics); its
  non-unit quaternions only distorted the benchmark's meshes. The fix normalizes them.
- Scene files store yaw/tilt angles, not quaternions, so no saved file can trip the new check.

### Independent review (fresh agent)

No blockers; diagnosis and guard judged correct. Addressed:

- `createStickOnProfile` (`weave.ts`) now normalizes its rotation before placing segments
  (a near-unit input reached `placeSegments` unnormalized).
- `NonFiniteBodyStateError.body` doc: the body reported is the first non-finite one, not
  necessarily the origin (as in #87 itself).
- Comment wrapping in `assertFiniteBodies`; tolerance reason for the segment-spacing check.

Kept as is, with reasons:

- **App stops on a NaN** (`main.ts` catches the throw and shows "Reload the page"). Before, a
  NaN silently corrupted a stick's pose and rendering; failing loudly is what #87 asks for.
  Offering Reset instead of a reload would be a UX improvement, not a defect fix: noted in the
  PR, not filed.
- **30-stick test runtime** (5–11 s). It runs the issue's full 200 frames, past the reported
  frame 135, so the regression covers the failing run itself; other sim tests take as long.
- After merging `origin/main` (#89, #36's `stick-frame.bench.ts`, which builds this same
  scene with real sticks and now gets unit rotations): `npm run verify` passed, 49 files and
  623 tests; `stick-frame.bench.ts` runs.
