# Issue #13: Stability — friction holding, equilibrium detection, tension visualization

Issue: https://github.com/ardalis/StickPhysics/issues/13 (part of story #3)
Branch: `feat/13-stability`. Decisions and measurements: [ADR 004](../adr/adr-004-twisting-joints-for-woven-sticks.md).

## Context gathered

- ADR 001: with sleeping **off**, Jolt's static friction held a stick on a 15° incline and a held
  bend under 0.9× μ·ΣN with 0.000 mm creep. Sleeping is a performance option, not a holding
  mechanism. Jolt has one μ per body (geometric mean), no static/kinetic split.
- #9 comment: at `settlingDampingRatio` (ζ = 0.5) a stick lying on the ground keeps a bounded
  jitter of ~4 µm at ~6e-4 cm/s. Equilibrium detection must use a threshold above that.
- #11 comment: Jolt allows one contact listener per system and `ContactCounter` owns it.
- Probe (this issue): Jolt 1.1.2's `SaveState(…, EStateRecorderState_Contacts)` writes the contact
  cache with the solver's accumulated impulses (per manifold: normal, linear and angular friction
  λ; per point: non-penetration λ). Friction utilization can be read exactly with no listener.

## Assumptions / decisions

- Sleeping stays **off** (ADR 001: holding does not need it). Enabling it, and waking a sleeping
  bomb on a poke, belongs with performance (#17) and the poke tool (#15).
- Equilibrium = every dynamic body's peak point speed (|v| + |ω|·r) below 0.05 cm/s (≈ 80× the
  jitter floor) for 0.5 s. Speed rather than the issue's "kinetic energy below a threshold", so
  one threshold works for any number and weight of sticks; KE is reported alongside.
- Friction utilization per contact manifold = |λ_friction| / (μ·Σλₙ), plus the angular ratio.
  Summaries skip contacts under 1% of the largest contact force; "near slipping" is ≥ 0.9.
- Tension colour map: bending stress σ = M·c/I at each joint as a fraction of the modulus of
  rupture, interpolated along the stick: birch → orange (0.5) → red (1). Always on.
- Weave (changed during the work, see Phase 4): a 3 × 3 basket weave of six sticks with twisting
  joints. No app preset in this PR (that is #14).

## Phase 1 — Contact friction readout

- [x] `src/sim/contact-forces.ts` (`readContacts`, `summarizeFriction`, `loadBearingForce`)
- [x] Tests: resting box (ΣFₙ = m·g), incline (tan θ / μ), sliding (1.00), rotated bodies'
      normal, twisting friction at its limit

## Phase 2 — Equilibrium detection

- [x] `src/sim/equilibrium.ts`: `EquilibriumDetector`, `peakPointSpeed`
- [x] Tests: falling → settled, jitter floor at ζ = 0.5 counts as settled, reset and kicks,
      validation

## Phase 3 — Per-stick stored energy and stress

- [x] `SegmentedStick.jointEnergies()`, `elasticEnergy()` (now incl. twist), `jointStressRatios()`,
      `twistAngles()`, `setRestAngles()`, `setDampingRatio()`; pure maths in `src/sim/tension.ts`
- [x] Tests against Σ½kθ², T/k_t under an end torque, and σ = E·θ·c/ℓ

## Phase 4 — Multi-stick weave (headline deliverable)

- [x] `src/sim/weave.ts`: design types, crossing finder, minimum-bending height plan with corner
      clearance, stress-free bent build, `tension()` ramp, `BASKET_WEAVE`
- [x] Investigation: with ADR 001's twist-locked hinges every weave tried (4-line, pentagram,
      hexagram, 3 × 3 basket) came apart, even at μ = 3 → opt-in twisting joints
      (`StickSimOptions.torsion`, six-DOF constraint), ADR 004
- [x] Crossings on segment centres (38 mm) and twist inertia ×10 were needed to come to rest
- [x] `src/sim/weave.test.ts`: settles in 1.5 s, then 5 s: KE ≤ 1.8e-11 J, 6.6 µm in-plane, 22 µm
      vertical, 117.9 mJ stored, load-bearing contacts ≤ 0.37 of μ; with friction 0.02 it springs
      apart. **At ζ = 0.5 (settling damping); at play damping the free tips flutter: #61.**

## Phase 5 — Integration and visualization

- [x] `SimController.trackStability`, `stability()` (4 Hz from the overlay), `isUnstable(body)`
      (cheap, per frame)
- [x] Debug overlay rows "Settled" and "Friction use"
- [x] Tension colours on stick meshes (allocation-free, upload only on change); cyan glow on
      sticks moving while the scene has not settled (overlay shown)
- [x] `src/main.ts`: three small wiring changes; test hook `stability` and `sticks`

## Automated tests

- Vitest: contact-forces, equilibrium, tension, stick-body (torsion), sim-controller (stability),
  weave, debug-overlay, tension-colors.
- Playwright: `e2e/stability.spec.ts`, one test (overlay rows, hook readout).

## Phase 6 — Independent review

- [x] Separate agent reviewed the full diff. Addressed: per-frame contact read in the render loop
      (now a cheap per-body check), false slip glow on resting sticks (now "moving while not
      settled"), glow hue clash with the stress map (now cyan), render-loop error path (no contact
      read there any more), weak normal-frame test, untested angular utilization, missing
      follow-up issues (#61, #62, #63), hold-test gaps, damping readback for six-DOF joints, hinge
      rest-angle sign, doc mismatches, "settling" overlay state, `tension()` re-entry, colour
      re-upload every frame, `torsion: undefined` override.
- Not addressed, with reasons:
  - Highlight only while the overlay is shown: tracking reads every body every frame, so it stays
    opt-in like contact counting (#11). Noted in the PR.
  - No colour legend for the tension map: there is no legend area in the UI yet; the overlay has
    the text readouts. A legend fits #12's builder UI.
  - KE sampled every 0.25 s in the hold test: the detector-based settle and the displacement
    checks cover the frames in between; per-frame KE would double the test's run time.

## Phase 7 — Verification

- [x] `npm run verify` clean
- [x] `npm run test:e2e` clean
- [x] PR with `Closes #13`; comments on #12 / #14 / #15; follow-ups #61, #62, #63, #67
