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
        measured relative to the support line; residual KE ≤ 1e-6 of the load work
  - [x] cantilever: tip deflection within 10% of F·L³/(3·EI)
  - [x] free stick dropped on the ground settles (KE → ~0) and has no jitter or creep for 5 s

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

- [ ] Separate agent (fresh context) reviews the full diff against #9: correctness, missed
      requirements, test gaps, regressions, security, performance, accessibility
- [ ] Address all significant findings (record skipped ones below)

## Phase 5 — Verification and PR

- [ ] `npm run verify` clean
- [ ] `npm run test:e2e` clean
- [ ] Comment on later issues whose scope this changes; file new issues for out-of-scope work
- [ ] Push, open PR with `Closes #9`

## Review findings

(filled in after review)
