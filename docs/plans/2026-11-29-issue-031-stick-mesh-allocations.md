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
  That is out of scope here (sim module, parallel branches); follow-up #36 covers it, together
  with the per-frame `computeBoundingSphere()`.
- Public signatures used by `src/main.ts` (`createScene`, `SceneHandle.addStickView`) do not
  change.

## Phase 1 — Baseline benchmark

- [x] `src/render/stick-curve.bench.ts` (`vitest bench`, not part of `npm run verify`): deform
      1 and 50 bent sticks per iteration with the reference path and with the new deformer
- [x] `npm run bench` script; record the before numbers

## Phase 2 — `StickMeshDeformer` (`src/render/stick-curve.ts`)

- [x] Constructor takes the template and segment length; precomputes per-ring Hermite piece and
      basis weights for a segment count, (re)allocated only if the pose count changes
- [x] `setPoses(poses)`: knots (end points, joints, tangents, width axes) into a typed array,
      reading quaternion components directly
- [x] `deform(scale, positions, normals)`: ring frames into a typed array, then vertices with
      scalar math
- [x] `scene.ts` uses one deformer per stick view instead of `new StickCurve` per frame

## Phase 3 — Tests (Vitest, `src/render/stick-curve.test.ts`)

- [x] Deformer output matches `deformStickMesh` within 1e-6 (float32) for straight, uniformly
      bent, S-bent and arbitrarily oriented sticks, including after reuse with new poses
- [x] Allocation check: heap growth per `setPoses` + `deform` after warm-up and a forced GC
      (`--expose-gc` via `v8.setFlagsFromString`), best of 3 windows, < 100 B/call (the
      reference path fails it)
- [x] Changing segment count (fewer, one, back to N) reallocates and still matches; degenerate
      folded-back joints use the same fallbacks

## Phase 4 — Independent review

- [x] Fresh-context review agent over the full diff: correctness, coverage, perf, security,
      accessibility
- [x] Address all significant findings (or record why not, below)

## Phase 5 — Verification

- [x] `npm run verify`
- [x] `npm run test:e2e`
- [x] Bench after numbers in the PR body

## Results

Machine: the dev workstation, Node 24, other agents running (numbers are noisy, ratios stable).

Production (Vite) bundle in plain Node, per frame (mean / p99, ms):

| Sticks | Reference (`new StickCurve` + `deformStickMesh`) | `StickMeshDeformer` |
| ------ | ------------------------------------------------ | ------------------- |
| 1      | 0.038 / 0.10                                     | 0.008 / 0.020       |
| 50     | 3.0–3.7 / 3.7–4.8 (GC pauses up to 22 ms seen)   | 0.65 / 0.90         |

`npm run bench` (Vitest 5 module runner, which inflates the reference path through export
getters): 1 stick 0.28 → 0.011 ms; 50 sticks 29 → 0.58 ms. Heap growth per frame: reference
≥ 280 kB per stick; deformer ≈ 0 (measurement noise ≤ 2 kB per 50-stick frame).

Decision: CPU deformation is ~0.65 ms for 50 sticks (≈ 4% of a 60 Hz frame), well within budget,
so the optional vertex-shader path is not pursued. It would also need a matching custom depth
material for shadows. Revisit if #17's many-stick benchmark shows the deform as a bottleneck.

## Review notes

Independent review (fresh agent): no correctness bugs; output bit-identical to the reference
on 2000 random twisted sticks; per-frame path allocation-free. Findings and actions:

1. Follow-up issue for `segmentPoses()` allocations not filed: filed #36 (sub-issue of #2), also
   covering the per-frame `computeBoundingSphere()`.
2. Allocation test could fail if a GC lands in the window: now best-of-3 windows.
3. Tolerance comment inaccurate, absolute tolerance too tight for larger coordinates: now
   2 float32 ulps relative (2⁻²² · max(|x|, 1)), comment corrected.
4. No grow-back or fallback coverage: added both.
5. `npm run bench` printed no table without a TTY: uses `--reporter=verbose`.
6. Bench heap window noisy: lengthened to 20 frames and labelled as noise. The small GC helper
   is duplicated in the bench and the test on purpose (bench files are not test helpers).
7. Plan checkboxes and notes: updated. The issue's "frame time with 50 sticks" is measured as
   deform cost per frame; the full-frame measurement belongs to #17's benchmark.
