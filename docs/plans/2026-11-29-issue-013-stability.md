# Issue #13: Stability — friction holding, equilibrium detection, tension visualization

Issue: https://github.com/ardalis/StickPhysics/issues/13 (part of story #3)
Branch: `feat/13-stability`

## Context gathered

- ADR 001: with sleeping **off**, Jolt's static friction held a stick on a 15° incline and a held
  bend under 0.9× μ·ΣN with 0.000 mm creep. Sleeping is a performance option, not a holding
  mechanism. Jolt has one μ per body (geometric mean), no static/kinetic split.
- #9 comment: at `settlingDampingRatio` (ζ = 0.5) a stick lying on the ground keeps a bounded
  jitter of ~4 µm at ~6e-4 cm/s. Equilibrium detection must use a threshold above that.
  `SegmentedStick` already has `elasticEnergy()`, `jointAngles()`, `kineticEnergy()`.
- #11 comment: Jolt allows one contact listener per system and `ContactCounter` owns it.
- Probe (this issue): Jolt 1.1.2's `PhysicsSystem::SaveState(…, EStateRecorderState_Contacts)`
  writes the contact cache **including the solver's accumulated impulses**: per manifold the
  normal, the 2D linear friction lambda and the angular friction lambda, and per contact point
  its local positions and non-penetration lambda. Jolt applies friction per manifold, clamped to
  μ·Σλₙ (linear) and μ·Σ dᵢλₙᵢ (angular). So friction utilization can be read **exactly**, with
  no contact listener (no conflict with `ContactCounter`), through a `StateRecorderJS`.

## Assumptions / decisions

- Sleeping stays **off** (ADR 001: holding does not need it). Enabling it, and waking a sleeping
  bomb on a poke, belongs with performance (#17) and the poke tool (#15).
- Equilibrium = every dynamic body's peak point speed (|v| + |ω|·r) below a threshold for a hold
  time. Speed, not kinetic energy, so the threshold does not depend on how many sticks or how
  heavy they are. Default 0.05 cm/s (≈ 80× the 6e-4 cm/s jitter floor) for 0.5 s. KE is reported
  alongside.
- Friction utilization per contact manifold = |λ_friction| / (μ·Σλₙ), plus the angular
  (torsional) ratio; "near slipping" ≥ 0.9.
- Tension colour map: bending stress σ = M·c/I = k·θ·c/I at each joint as a fraction of the
  modulus of rupture, interpolated along the stick and blended from birch towards red. Always on
  (an unbent stick stays birch-coloured).
- Weave: a 4-stick fully alternating weave (each stick crosses the other three over-under-over or
  under-over-under). Built programmatically: crossing heights solved for minimum curvature, sticks
  placed already bent along that shape, then settled by the simulation. Lives in `src/sim/weave.ts`
  so #14's presets can use it. No app preset in this PR (that is #14).

## Phase 1 — Contact friction readout

- [ ] `src/sim/contact-forces.ts`: read the contact cache via `SaveState(Contacts)` and
      `StateRecorderJS`; parse it; map body IDs to `SimBody`; report per manifold: bodies,
      world normal, contact points, normal force, friction force, μ, utilization (linear and
      angular). Free the recorder.
- [ ] Unit tests: box resting flat (ΣFₙ = m·g, utilization ≈ 0); box on incline below tan θ = μ
      (utilization ≈ tan θ / μ); above (utilization ≈ 1, slipping).

## Phase 2 — Equilibrium detection

- [ ] `src/sim/equilibrium.ts`: `EquilibriumDetector` (world, bodies, threshold, hold time):
      `update()` per frame, `settled`, `settledFor`, `maxSpeed`, reset on demand.
- [ ] Tests: dropped stick becomes settled after landing; stays unsettled while moving; the
      ζ = 0.5 jitter floor still counts as settled; reset.

## Phase 3 — Per-stick stored energy and stress

- [ ] `SegmentedStick.jointEnergies()`, `jointStressRatios()` (σ / modulus of rupture).
- [ ] Tests against Σ½kθ² and the beam formula for a uniform bend.

## Phase 4 — Multi-stick weave (headline deliverable)

- [ ] `src/sim/weave.ts`: weave design type (stick placements + over/under per crossing),
      crossing finder, minimum-curvature height solve, bent placement, `buildWeave(world, …)`.
- [ ] `FOUR_STICK_WEAVE` design.
- [ ] Headless test: settle, then ≥ 5 s with max displacement and KE below thresholds, every
      contact's utilization < 1 (with margin), stored elastic energy stays (no slow unbending),
      sticks remain bent. Sleeping off, play damping during the hold, no kinematic bodies.
- [ ] Control test: the same weave with friction lowered releases (proves friction holds it).
- [ ] If it cannot hold: measure and record why (in this plan and the PR).

## Phase 5 — Integration and visualization

- [ ] `SimController`: optional equilibrium + friction stats in `stats()` (computed only while
      the overlay is visible, like contact counting).
- [ ] Debug overlay rows: settled state, max friction use, contacts near slipping.
- [ ] Renderer: per-vertex tension colours on stick meshes (allocation-free per frame); highlight
      sticks with near-slipping contacts while unsettled.
- [ ] `src/main.ts`: minimal wiring only.
- [ ] Test hook: expose settled / friction readout for e2e.

## Automated tests

- Vitest (headless): contact-forces, equilibrium, stick stress/energy, weave hold and release,
  overlay formatting, colour-map maths (pure function in `src/render/`).
- Playwright: one lean check that the overlay shows the stability rows and the bend scene reports
  settled (keep it short; CI physics is slow).

## Phase 6 — Independent review

- [ ] Separate agent reviews the full diff vs. the issue (correctness, missed requirements, test
      gaps, security, performance, accessibility).
- [ ] Address significant findings; record skipped ones here.

## Phase 7 — Verification

- [ ] `npm run verify` clean.
- [ ] `npm run test:e2e` clean.
- [ ] PR with `Closes #13`; comments on #12 / #14 / #15 where this changes their work; new
      issues for out-of-scope findings.
