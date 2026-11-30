# Issue #10 — Press points: apply and remove opposing forces on a stick

Issue: https://github.com/ardalis/StickPhysics/issues/10 (completes story #2)

Inputs: ADR 001 (the spike's release scenario: a kinematic roller presses mid-span down 5 mm
between two rollers, then one roller is removed), #9's `createStick` / `SegmentedStick`
(`elasticEnergy()`, `jointAngles()`), the `stick-fixtures` helpers, and the #7 scene/loop.

## Scope and assumptions

- **Press points are kinematic, displacement-controlled contacts**, not free forces. A pure
  force system (two up, one down) has no stable equilibrium (the stick drifts sideways or rolls
  off), and a force press keeps pushing after its partner is removed. The spike measured the
  kinematic version (100.1% peak KE / stored), so that is the model. Each press point is a
  kinematic capsule lying along the stick's width (z), on one side of the stick (`above` pushes
  down, `below` pushes up), at a position `x` along the stick, with a `depth`: how far its
  surface ends up past the straight stick's surface.
- **Ramp**: each press point moves from just touching to its depth over a ramp time
  (smoothstep), driven by `MoveKinematic` before every substep, so the load comes in gradually.
- **Size shown = estimated contact force**, from the stick's own bending moments: the joint
  springs give M_i = k·θ_i, and the press forces F_j are the least-squares fit of
  M_i = Σ F_j·lever (statics, gravity ignored: the stick weighs 0.015 N against ~10–20 N press
  forces). No Jolt contact listener needed, and it stays headless. A press point that is not
  touching the stick (gap > a small tolerance) reports 0.
- **Three-point-bend preset**: two supports below at ±5 cm (span 100 mm, as in the spike and
  #9's beam test) and one press above at mid-span, depth 5 mm (stored ≈ 48 mJ, peak stress
  ≈ 72 MPa < 100 MPa modulus of rupture). Held above the ground so the stick can fly free. The
  supports are press points too, so any of the three can be removed.
- **Scene selection**: the app keeps the drop scene as its default (existing e2e tests rely on
  it) and gains a "Scene" select with "Three-point bend". A select is also the hook #11 can
  reuse for "Reset".
- **Reset = rebuild the preset scene** (dispose the world, build a new `DemoScene` with the
  same preset, surface and gravity). The bend ramps in again, which restores the pre-release
  state. #11's general reset can call the same `loadScene()`; the button here is labelled
  "Reset scene" and lives in the panel. Rendering gains `clearViews()` so a rebuilt scene can
  re-register its meshes.
- **Removing a press point**: click it in the 3D view (raycast, ignored if the pointer dragged,
  so orbiting still works), press its number key (1–9) while the page has focus outside a form
  field, or use its "Remove" button in the panel (the accessible path).

## Phase 1 — Simulation: press points (`src/sim/press-points.ts`)

- [ ] `PressPointSpec { name, x, side: 'above' | 'below', depth, rampTime? }` (sim units, cm)
- [ ] `PressPoints` controller for one stick: creates kinematic capsule bodies, drives them on
      `onBeforeSubstep` with a smoothstep ramp, `remove(name)` removes the body,
      `list()` returns name/side/x/contact point/direction/force (N) for UI and test hook,
      `dispose()` unregisters the listener
- [ ] `estimatePressForces(stick, pressPoints)`: least-squares fit of joint moments
- [ ] Unit tests (`press-points.test.ts`): ramp is gradual (no jump in KE at contact); held bend
      matches beam theory (δ and stored ≈ 24·EI·δ²/L³); force estimate within 10% of
      48·EI·δ/L³ at the press and half that at each support; removing returns the body count
- [ ] **Release test**: three-point bend, remove one support → leaves its supports (centre of
      mass rises > 1 cm), spins (peak |ω| > 20 rad/s), peak KE ≤ 1.05 × stored elastic energy
      (ADR 001 margin), and settles on the ground (all segments at rest at ground height)

## Phase 2 — Preset scene (`src/sim/demo-scene.ts`)

- [ ] `DemoSceneOptions.preset: 'drop' | 'three-point-bend'` (default `'drop'`)
- [ ] Three-point-bend: stick on the supports, `pressPoints` exposed on the scene
- [ ] Tests: preset builds three press points and holds the bend

## Phase 3 — Rendering and UI

- [ ] `SceneHandle.addPressPointView(source)`: capsule mesh + arrow showing direction and force
      (length ∝ N), hidden when removed; click picking with a callback; `clearViews()`
- [ ] Panel: Scene select, a press point list (name, force, Remove button), Reset scene button,
      key 1–9 shortcut; hint text
- [ ] `main.ts`: `loadScene(preset)` builds scene + loop + views; reset calls it again
- [ ] Test hook: `sim.preset`, `sim.pressPoints`, `sim.stickCenterOfMass`, `sim.stickKineticEnergy`

## Phase 4 — E2E (`e2e/press-points.spec.ts`)

- [ ] Load "Three-point bend", wait for three press points, remove one (button), assert the
      stick's centre of mass rises above its held height and then comes back to rest on the
      ground
- [ ] Reset scene restores three press points and the bent, held stick

## Phase 5 — Independent review

- [ ] Fresh-context review agent on the full diff vs. the issue and story #2 acceptance
      criteria, including security, performance and accessibility
- [ ] Address all significant findings (or record why not, below)

## Phase 6 — Verification

- [ ] `npm run verify` clean
- [ ] `npm run test:e2e` clean

## Review notes

(filled in after Phase 5)
