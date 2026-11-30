# Issue #8: Stick definition model, presets, and material-to-simulation mapping

Issue: [#8](https://github.com/ardalis/StickPhysics/issues/8) (part of story
[#1](https://github.com/ardalis/StickPhysics/issues/1)). Mapping per
[ADR 001](../adr/adr-001-jolt-segmented-stick-bending.md) and the issue comments.

## Scope

In scope: the `StickDefinition` type (real-world units), presets, validation, real-world → SI
conversion, derived values (mass, I, EI), and the derived Jolt parameters #9 needs (segment count,
segment length and half extents, per-segment mass and scaled inertia, per-joint stiffness and
damping, friction, restitution), all in sim units via `units.ts`.

Out of scope:

- Building the segmented Jolt body (#9).
- Story #1's UI criteria (selecting presets, editing a custom stick): no issue covers them, so a
  new `task`/`ui` issue is filed under #1.
- Per-preset segment count / substep rule for jumbo and mini (#21). This PR uses N = 9 for every
  preset and lets the caller override it.
- `src/main.ts`, `src/render/`, `world.ts` (parallel work on #7). Only additive exports in
  `src/sim/index.ts` and an additive converter in `units.ts`.

## Assumptions

- **Damping** in the definition is the hinge damping ratio ζ (unitless, default 0.05 for play).
  The settling value (0.3–0.7) is a sim tuning constant; the mapping takes an optional ζ override.
- **Mass** is the box mass ρ·L·w·t (what the box segments in ADR 001 have). The rounded ends are
  kept for rendering and are not subtracted from the mass (~1.9% for the standard stick).
- **Segment frame:** local x along the stick, y through the thickness, z across the width. The
  bending (hinge) axis is z, the thin axis.
- Validation rejects non-positive or non-finite sizes and material values, thickness > width
  (the thin-axis model assumes it), end radius > width/2, μ < 0, kinetic μ > static μ,
  restitution outside [0, 1], and segment counts that are not integers ≥ 2.
- Modulus of rupture (breaking) is a stretch goal in #1 and not added here.

## Phase 1: Definition and presets — `src/sim/stick-definition.ts`

- [x] `StickDefinition` interface: name, lengthMm, widthMm, thicknessMm, endRadiusMm,
      densityKgPerM3, youngsModulusGPa, dampingRatio, staticFriction, kineticFriction, restitution
- [x] Birch defaults and `STICK_PRESETS` (standard, jumbo, mini), frozen
- [x] `createStickDefinition(overrides)` (custom stick from defaults), `validateStickDefinition`
- [x] `stickDefinitionToSI(def)`: mm → m, GPa → Pa, and derived mass, I = w·t³/12, EI

## Phase 2: Simulation mapping — `src/sim/stick-mapping.ts`

- [x] `STICK_SIM_TUNING`: N = 9 default, N = 7 large-scene, bend inertia × 10, ζ play / settle
- [x] `mapStickToSim(def, options)`: segment count/length/half extents, segment mass, physical and
      scaled inertia diagonal, joint count, k = EI/ℓ, c = ζ·2·√(k·I_eff) with
      I_eff = ½ scaled bend inertia, friction = static μ, restitution, end radius; all in sim units
- [x] `angularDampingToSim` in `units.ts` (N·m·s/rad → kg·cm²/s), with a test
- [x] Export the new modules from `src/sim/index.ts`

## Phase 3: Automated tests (Vitest, headless, no Jolt needed)

- [x] `stick-definition.test.ts`: preset values; mm → SI conversion; standard stick
      mass ≈ 1.48 g, I = 6.67e-12 m⁴, EI = 0.080 N·m² against closed forms; validation errors;
      custom overrides
- [x] `stick-mapping.test.ts`: N = 9 segment length 12.67 mm; segment masses sum to stick mass;
      k matches ADR (6.3 N·m/rad → sim ×1e4); bend inertia × 10 only on z; damping formula;
      ζ and N overrides; friction maps static μ; series-spring check that N joints of EI/ℓ give
      the beam's end rotation; option validation
- [x] `units.test.ts`: `angularDampingToSim`

## Phase 4: Independent review

- [x] Separate-context review agent over the full diff vs. the issue, ADR 001, and comments
      (correctness, missed requirements, test gaps, security, performance, accessibility)
- [x] Address all significant findings (see Review notes)

## Phase 5: Verification and PR

- [x] `npm run verify` passes after the last change
- [x] File the UI issue under story #1; comment on #9 / #21 about the mapping API
- [x] Push and open PR with `Closes #8`

## Review notes

An independent review agent (fresh context) checked the formulas by hand (mass 1.482 g,
I = 6.667e-12 m⁴, EI = 0.0800 N·m², bend inertia 2.2565e-9 kg·m², k = 6.316 N·m/rad → 63158 sim,
c = 2.67e-5 N·m·s → 0.267 sim) and found **no significant issues**. Minor findings and nits, all
addressed:

1. Stick-on-ground friction (story #1) is missing. It belongs to the ground body under Jolt's
   √(μ₁μ₂) rule: documented on `staticFriction` and filed as
   [#25](https://github.com/ardalis/StickPhysics/issues/25) under #1.
2. The damping test only recomputed the code's own formula: added an independent SI anchor
   (2.6694e-5 N·m·s/rad).
3. The bend-inertia check had an unexplained, barely passing tolerance: now 2.2565e-9 with a named
   `HAND_CALC` relative tolerance.
4. Inconsistent ranges: ζ shares `MAX_DAMPING_RATIO` (10) in both places; `segmentCount` capped
   at `MAX_SEGMENT_COUNT` (64).
5. The bend axis was only in comments: exported `SEGMENT_BEND_AXIS` (z) and `SEGMENT_LONG_AXIS` (x).
6. ζ = 0.05 appears twice (`BIRCH_MATERIAL`, `STICK_SIM_TUNING`): a test asserts they agree
   (kept separate to avoid a circular import between the two modules).
7. Freeze test extended to every nested value; misnamed test renamed.

Follow-ups filed: [#24](https://github.com/ardalis/StickPhysics/issues/24) (preset/custom stick
UI) and #25, both sub-issues of #1. Commented on #9 (how to consume `mapStickToSim`) and #21
(where a per-preset segment-count rule should go).
