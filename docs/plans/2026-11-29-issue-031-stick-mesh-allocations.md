# Issue #31 — Allocation-free deformation of the flexible stick mesh

Issue: https://github.com/ardalis/StickPhysics/issues/31 (part of story #2, found in #9)

## Scope and assumptions

- CPU first: a reusable deformer that keeps the curve knots and ring frames in preallocated
  `Float64Array`s and writes positions and normals straight into the `BufferGeometry` attribute
  arrays with scalar arithmetic. No objects are created per frame in the render module.
- GPU (vertex shader) deformation is only pursued if the CPU path is measured too slow. Budget:
  50 sticks must deform in well under 1 ms of a 16.7 ms frame; the result is recorded below.
- `StickCurve` and `deformStickMesh` stay as the readable reference implementation (and keep
  their tests); the new path is tested against them.
- `SegmentedStick.segmentPoses()` (in `src/sim`) still allocates N small pose objects per call.
  That is out of scope here (sim module, parallel branches); a follow-up issue covers it.
- Public signatures used by `src/main.ts` (`createScene`, `SceneHandle.addStickView`) do not
  change.

## Phase 1 — Baseline benchmark

- [ ] `src/render/stick-curve.bench.ts` (`vitest bench`, not part of `npm run verify`): deform
      1 and 50 bent sticks per iteration with the reference path and with the new deformer
- [ ] `npm run bench` script; record the before numbers

## Phase 2 — `StickMeshDeformer` (`src/render/stick-curve.ts`)

- [ ] Constructor takes the template and segment length; precomputes per-ring Hermite piece and
      basis weights for a segment count, (re)allocated only if the pose count changes
- [ ] `setPoses(poses)`: knots (end points, joints, tangents, width axes) into a typed array,
      reading quaternion components directly
- [ ] `deform(scale, positions, normals)`: ring frames into a typed array, then vertices with
      scalar math
- [ ] `scene.ts` uses one deformer per stick view instead of `new StickCurve` per frame

## Phase 3 — Tests (Vitest, `src/render/stick-curve.test.ts`)

- [ ] Deformer output matches `deformStickMesh` within 1e-6 (float32) for straight, uniformly
      bent, S-bent and arbitrarily oriented sticks, including after reuse with new poses
- [ ] Allocation check: no new objects per `setPoses` + `deform` (heap-growth check over many
      calls with `global.gc`, or a structural check that the hot path creates no arrays)
- [ ] Changing segment count reallocates and still matches

## Phase 4 — Independent review

- [ ] Fresh-context review agent over the full diff: correctness, coverage, perf, security,
      accessibility
- [ ] Address all significant findings (or record why not, below)

## Phase 5 — Verification

- [ ] `npm run verify`
- [ ] `npm run test:e2e`
- [ ] Bench after numbers in the PR body

## Results

See the PR body for the benchmark table.

## Review notes

Recorded after the review phase.
