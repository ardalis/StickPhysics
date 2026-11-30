# Issue #55: The three-point-bend scene cannot hold a frictionless (μ = 0) stick

Issue: [#55](https://github.com/ardalis/StickPhysics/issues/55) (part of story #1; found in the
review of #50).

## Diagnosis

A headless probe of `DemoScene({ preset: 'three-point-bend' })` with the standard stick at
μ = 0:

- The setup is symmetric: press points at x = −5, 0, +5 cm, z = 0; the 9-segment stick is centred
  with its middle segment under the centre press; no tilt.
- The first mode to grow is **yaw** (rotation about the vertical), not an axial creep. The middle
  segment's yaw rate grows exponentially, about ×2 every 8 ms, from round-off (≈ 1e-9 rad) at
  t ≈ 0.04 s. By t ≈ 0.18 s, mid-ramp, the stick has twisted off all three press points.
- That is real physics, not solver drift. A stick turned by ψ across parallel rollers spans
  span/cos ψ between them, so at a fixed press depth it stores E(ψ) = E₀·cos³ψ ≈ E₀(1 − 1.5ψ²).
  Turning the stick releases energy, so its yaw stiffness is negative. Any μ > 0 holds it near
  ψ = 0, because the Coulomb friction torque at the supports is finite while the unstable torque
  starts from zero. μ = 0 cannot hold it.
- With yaw suppressed (probe only), the stick slides out **along x** instead, at 12 cm/s by
  t = 0.2 s. With friction holding the stick at an axial offset u, the stored energy peaks at
  u = 0 (452 → 433 sim units at u = ±6 mm, −4%). A continuous beam would be neutral along x; the
  segmented model (rigid end segments that carry the supports) makes it mildly unstable. At
  μ > 0 friction holds it (≈ μ 0.05 at a 6 mm offset).

So the frictionless stick has two unstable modes (yaw, and axial in this model) plus a neutral one
(sideways slide along the rollers, z). Friction is what holds a real stick here. Without it, a real
bench needs a fixture.

## Decision

The centre press gets a **centring guide**: a Jolt six-DOF constraint between the press body and
the stick segment under it. It locks the stick there against sliding along the stick (x), across it
(z), and turning about the press direction (yaw). It leaves the press direction (y), bending (pitch)
and roll free. Physically, it is a notched press tip or a centring pin.

- In the symmetric held bend, the stick's centre does not move in x or z or turn, so the guide
  does no work. Stored energy and press forces change by < 0.05% at μ = 0.4; it only removes the
  modes friction would otherwise hold.
- Removing **any** press point disables the guide (before parking the body), so every release is
  as free as before. A guide left on after a support was removed would hold the falling stick on
  a vertical line through the press. A snapshot restores the guide's enabled state with the
  constraints; `syncFromWorld` also re-derives it from the parked state.
- It is on for every stick, not only μ = 0, so the fixture does not change with the stick's
  values.
- Rejected: a minimum μ for the press points (it fakes a material value the user set to 0, and
  Jolt's √(μ₁μ₂) rule gives 0 anyway); a UI message only (the scene would still fail); side
  guides or end stops as new colliding bodies (more bodies and rendering, for the same effect).

## Assumptions

- The guide's option lives on `PressPointSpec` (`guide?: boolean`), so `PressPoints` owns its
  lifecycle (remove, restore, dispose). The bend preset sets it on the centre press only.
- The axial instability of the segmented model at μ > 0 is out of scope:
  [#70](https://github.com/ardalis/StickPhysics/issues/70) (sub-issue of story #1).

## Phase 1: Guide

- [x] `press-points.ts`: `PressPointSpec.guide`; create the six-DOF constraint (press body to the
      segment under it, at the press point's x on the stick axis, in the stick frame); disable
      every guide in `remove`, re-sync them in `syncFromWorld`; document it in the module comment.
- [x] `demo-scene.ts`: `guide: true` on `THREE_POINT_BEND`'s centre press, with the diagnosis in
      its doc comment.

## Phase 2: Tests (Vitest, headless, `src/sim/`)

- [x] `bend-limits.test.ts`: the μ = 0 corner (standard stick, and the longest and thinnest) holds
      a bend (all press points touching, centred in x/z, no yaw, stores beam-theory energy, at
      rest) and releases cleanly.
- [x] `press-points.test.ts`: a guide holds a pushed stick against sliding and turning, and lets
      go when it is removed; removing a support first lets the stick fly off sideways (the guide
      lets go too).
- [x] `bend-limits.test.ts`: a frictionless bend restored from a snapshot holds again (the
      guide's enabled state comes back with the constraints).
- [x] Existing bend, release and snapshot tests still pass unchanged.

## Phase 3: Independent review

- [x] Separate agent (fresh context) reviews the full diff against #55: correctness, missed
      requirements, test gaps, regressions, security, performance, accessibility.
- [x] Address all significant findings (or record why not, below).

Review findings:

- Significant: the guide stayed on after a support was removed, holding the falling stick on a
  vertical line through the centre press (x travel 0.01 cm vs 51 cm without it). Fixed: removing
  any press point disables every guide; regression check added to the support-release test
  (fails without the fix).
- Minor, fixed: the plan claimed a `press-points.test.ts` snapshot test that did not exist
  (reworded; the restore is covered in `bend-limits.test.ts`, and `syncFromWorld`'s re-enable is
  a backstop, since Jolt's snapshot already restores the flag); the push in the guide test is
  3.4×, not 5×, the stick's weight; `segmentAt`'s doc comment; long module-comment lines; the
  deferred axial instability is now #70.
- Checked fine by the reviewer: constraint frames and axes, rotated placements and 8/9 segments,
  ownership on error and dispose, determinism and snapshots, no measurable per-substep cost;
  security and accessibility do not apply (headless sim code, no UI change).

## Phase 4: Verification

- [x] `npm run verify` passes (typecheck, lint, format, unit tests, build).
- [ ] Merge `origin/main`, push, open the PR with `Closes #55`.
