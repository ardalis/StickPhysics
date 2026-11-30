# Issue #9 — Flexible stick body: simulation and rendering

Issue: https://github.com/ardalis/StickPhysics/issues/9 (part of story #2)

Inputs: ADR 001 (N = 9 Jolt boxes, spring hinges, bend inertia × 10, group filter), the #8
mapping (`mapStickToSim`), the #19 world seams (`applyBodyDefaults`, `addBodyFromSettings`,
`withTemps`), and the #7 scene/loop (`DemoScene.bodies`, `addBoxView`).

## Scope and assumptions

- Standard stick only; per-preset validation is #21. Interactive press points are #10, so the
  three-point-bend fixture uses static rounded supports and a constant force on the middle
  segment, not a press.
- The issue lists cantilever **and** three-point bend. Both are cheap headless tests, so both are
  added. The cantilever clamps segment 0 by making it kinematic; the spring at joint j stands for
  the beam from j − ℓ/2 to j + ℓ/2, so the effective clamp is segment 0's centre.
- "Tune segment count and stiffness": ADR 001 already measured this (N = 9, k = EI/ℓ, × 10
  inertia at 3840 Hz). This issue keeps those defaults and documents why; it does not re-run
  the spike sweep.
- The demo stick uses the definition's play damping ratio unless settling needs more; whichever
  is used is documented in `demo-scene.ts`.
- Rendering-only smoothness: a Hermite spline through the joints with segment-orientation
  tangents; the segment count stays a physics choice.

## Phase 1 — World: constraint and collision-group ownership

- [x] `PhysicsWorld.addConstraint(constraint, bodies)` tracks Jolt constraints;
      `removeConstraint`; `removeBody` removes constraints attached to the body first;
      `dispose` removes constraints before freeing the interface
- [x] `PhysicsWorld.chainGroupFilter` (one `GroupFilterTable`, subgroups i / i + 1 never collide,
      ref held by the world) and `allocateCollisionGroup()`
- [x] Vitest (`world.test.ts`): constraints are counted and removed with their bodies;
      group IDs are unique

## Phase 2 — Segmented stick (`src/sim/stick-body.ts`)

- [x] `createStick(world, def, { position, rotation, options })` builds N boxes from
      `mapStickToSim` (inertia override `MassAndInertiaProvided`, friction, restitution, group
      filter), N − 1 hinges (LocalToBodyCOM, axis z, motor Position, target 0,
      StiffnessAndDamping spring)
- [x] `SegmentedStick`: `segments`, `params`, `segmentPoses()`, `jointAngles()`,
      `kineticEnergy()` (physical inertia), `elasticEnergy()` (Σ ½kθ²), `remove()`
- [x] Vitest (`stick-body.test.ts`): body/constraint counts, mass, layout along a rotated
      stick, neighbours don't collide but non-neighbours do (via filter), removal cleans up
- [x] Validation (`stick-validation.test.ts`):
  - [x] three-point bend, span 100 mm, F = 10 N: deflection within 10% of F·L³/(48·EI),
        measured relative to the support line; residual KE ≤ 1e-8 of the load work
  - [x] cantilever: tip deflection within 10% of F·L³/(3·EI)
  - [x] free stick dropped on the ground settles (KE → ~0) and has no jitter or creep for 5 s
  - [x] (from review) on an incline at 0.9·tan⁻¹ μ it holds with < 1 µm drift in 5 s; at 1.1× it
        slides, so the hold test can fail

## Phase 3 — Demo scene and rendering

- [x] `DemoScene` builds one segmented `DEFAULT_STICK` (replaces `PLACEHOLDER_BOX`);
      `bodies` lists its segments, `sticks` lists the stick
- [x] `src/render/stick-curve.ts` (pure, testable): centreline, tangent and frame from segment
      poses; stadium (rounded-end) outline
- [x] `SceneHandle.addStickView(source, params)`: custom `BufferGeometry` with rings along the
      length, CPU-deformed every frame; rounded ends; no seams
- [x] `main.ts`: one-line swap from `addBoxView` to `addStickView`
- [x] Vitest (`stick-curve.test.ts`): straight stick maps exactly; joints are interpolated;
      tangent continuity across joints; end outline is a semicircle
- [x] Update `demo-scene.test.ts` and `e2e/scene.spec.ts` for the stick

## Phase 4 — Independent review

- [x] Separate agent (fresh context) reviews the full diff against #9: correctness, missed
      requirements, test gaps, regressions, security, performance, accessibility
- [x] Address all significant findings (record skipped ones below)

## Phase 5 — Verification and PR

- [x] `npm run verify` clean
- [x] `npm run test:e2e` clean
- [x] Comment on later issues whose scope this changes; file new issues for out-of-scope work
- [x] Push, open PR with `Closes #9`

## Review findings

Independent review (fresh-context agent): no high-severity issues. Dispositions:

| #   | Finding                                                                  | Disposition                                                                                   |
| --- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| 1   | Plan file had CRLF in the working copy, so `format:check` failed locally | Fixed (LF); verify clean                                                                      |
| 2   | Flat-ground "no creep" test cannot fail if friction is broken            | Fixed: incline hold (< 1 µm in 5 s) and 1.1× slide tests for the segmented stick              |
| 3   | A created-but-rejected constraint would leak                             | Fixed: `addConstraint` destroys it on rejection; `createStick` frees a hinge that fails setup |
| 4   | Per-frame allocations in the mesh deformation                            | Deferred to new issue #31 (sub-issue of #2); fine for the one-stick demo                      |
| 5   | Doc drift (plan's KE ratio, test-time comment)                           | Fixed                                                                                         |
| 6   | `MAX_CHAIN_LINKS` only matched `MAX_SEGMENT_COUNT` by comment            | Fixed: `createStick` throws above it; a test asserts it covers `MAX_SEGMENT_COUNT`            |
| 7   | `removeBody` scans every constraint                                      | Kept: O(bodies × constraints) only matters for big teardowns; revisit with #17                |
| 8   | Zero-area triangles at the tips                                          | Fixed: skipped at template build; the mesh test now requires every triangle to have area      |

## Measured results (standard stick, N = 9, × 10 bend inertia, 3840 Hz)

- Three-point bend (span 100 mm, 10 N): −1.4% vs. F·L³/(48·EI); residual KE ≈ 5e-11 of the load work
- Cantilever (clamp at segment 0's centre, lever (N − 1)·ℓ): −0.4% vs. F·L³/(3·EI)
- Dropped stick, ζ = 0.05: 0 µm drift over 5 s. With ζ = 0.5 there is no creep but ≈ 4 µm bounded
  jitter on the ground (reported on #13); the demo uses the definition's ζ = 0.05.

## Follow-ups

- #31: allocation-free or GPU stick mesh deformation (comment on #17)
- Comments on #10 (fixtures, release-energy check), #13 (settling jitter, energy accessors), #21
  (validation reusable per preset)
