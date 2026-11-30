# Issue #36: Allocation-free segment pose reads and cheaper bounds in the stick render loop

Issue: [#36](https://github.com/ardalis/StickPhysics/issues/36) (part of #2, found while doing #31).

## Problem

After #31 the stick render loop (`syncViews` in `src/render/scene.ts`) still:

1. calls `SegmentedStick.segmentPoses()` every frame per stick: a new array, N pose objects and a
   `Vec3` + `Quat` per segment (≈ 4N + 1 objects, 37 for N = 9);
2. calls `geometry.computeBoundingSphere()` every frame per stick, which walks all ~440 vertices
   twice.

## Design

- **Pose buffer (sim, additive).** `SegmentedStick.readSegmentPoses(out: Float64Array): number`
  writes 7 doubles per segment (`SEGMENT_POSE_STRIDE`: position x, y, z, then rotation x, y, z, w)
  straight from Jolt's `GetPosition()` / `GetRotation()` and returns the segment count. Throws a
  `RangeError` if `out` is too short. `segmentCount` getter. `segmentPoses()` is unchanged.
  Float64 rather than Float32 so the buffer holds exactly what `segmentPoses()` returns whatever
  Jolt's precision build.
- **Renderer consumers.** `StickMeshDeformer.setPoseBuffer(poses, count)` and
  `TensionColorizer.colorizeBuffer(poses, count, colors)` read that layout. `setPoses` packs into
  an internal buffer and delegates (its maths stays tested against the `StickCurve` reference);
  `colorize` keeps its own loop over pose objects, sharing only the ratio and paint steps, so it
  stays an independent reference for `colorizeBuffer`.
- **`bendAngle` (`sim/tension.ts`).** `Math.hypot` → `Math.sqrt(x² + y²)`: V8 allocates for
  `Math.hypot`'s variadic call (measured ~48 B per call), which made the colorizer allocate 32 B
  per joint per frame. Quaternion parts are ≤ 1, so overflow is impossible; results move by at
  most an ulp.
- **Bounds.** Every vertex is `frame.position + normal·oy + binormal·oz`, with the binormal a unit
  vector and the normal `b × t` perpendicular to it and at most unit length (also in the fallback
  frames), so it lies within `max √(oy² + oz²)` (the template's cross-section radius) of its
  ring's centreline point. `StickMeshDeformer.boundingSphere(scale, out)` takes the bounding-box centre of
  the ring positions computed by the last `deform()` and the largest distance to them, plus that
  radius: a provably conservative sphere from ~55 ring points instead of ~440 vertices × 2, at most
  one cross-section radius (≈ 0.5 cm) larger than three.js's.
- **Scene.** `StickPoseSource` gains `segmentCount` and `readSegmentPoses(out)` (and keeps
  `segmentPoses()` for the poke tool's pointer events, #85); each stick view allocates its pose
  buffer once and assigns a `THREE.Sphere` it updates in place.

## Phases

### 1. Sim pose buffer

- [x] `SEGMENT_POSE_STRIDE`, `segmentCount`, `readSegmentPoses` in `src/sim/stick-body.ts` (additive)
- [x] Tests (`src/sim/segment-pose-buffer.test.ts`, new file to avoid conflicts): exact equality with
      `segmentPoses()` on a bent, moving stick; short buffer throws; removed stick throws; heap
      growth per call below a bound that `segmentPoses()` exceeds (the harness proves it can see
      the old path's allocation)

### 2. Renderer

- [x] `StickMeshDeformer.setPoseBuffer`, `boundingSphere`; `setPoses` delegates
- [x] `TensionColorizer.colorizeBuffer`; `colorize` delegates
- [x] `scene.ts`: read into the per-view buffer, update the sphere in place, drop
      `computeBoundingSphere()`
- [x] Tests: buffer path output identical to the object path (deformer and colorizer); bounding
      sphere contains every vertex for all existing deformer cases and is within one
      cross-section radius of the tight sphere; a full frame (Jolt read + deform + colour + bounds)
      allocates below the bound, and the old frame (`segmentPoses()` + `computeBoundingSphere`)
      exceeds it

### 3. Bench

- [x] `src/render/stick-frame.bench.ts`: the old and new per-stick frame for 1 and 50 real Jolt
      sticks; record numbers in the PR

### 4. Independent review

- [x] Separate agent reviews the full diff (correctness, coverage, security, performance,
      accessibility); address all significant findings

### 5. Verification

- [x] `npm run verify` and `npm run test:e2e` clean; merge `origin/main` before the PR

## Assumptions

- No e2e change: rendering output is identical, and e2e never asserts on pixels.
- `geometry.boundingBox` stays null (nothing computes it), as before; `Mesh.raycast` skips the box
  test when it is null.

## Review (fresh-context agent)

No bugs found: the sphere is conservative (including fallback frames and negative scale), frames
cannot go stale, three.js 0.187 never recomputes a preassigned `boundingSphere`, Jolt's getters
return cached wrappers, and the `bendAngle` change only moves the last bit. Addressed:

- Plan and doc comment said "orthonormal frame" and that `colorize` delegates: corrected.
- The equivalence test compared the buffer path with `setPoses`, which now shares its code: it
  also compares with an independent `StickCurve` + `deformStickMesh` reference.
- Bounds test now covers the folded-back (fallback-frame) poses.
- `colorizeBuffer` rejects a non-integer or negative count, like `setPoseBuffer`.
- Stray comment in `stick-curve.test.ts`, `framesValid` comment, bench world disposal.
- Not changed, noted in the PR: the bench's "before" frame runs today's `setPoses` (which packs
  first) and today's `bendAngle` (no `Math.hypot`), so it slightly understates the gain over the
  code on `main`.

## Found along the way

- #87: thirty freely bending sticks in one zero-gravity world → one stick's pose becomes NaN at
  t ≈ 0.56 s (pre-existing, unrelated to rendering; found because the first bench fixture used it).
