# Issue #70: The segmented stick is axially unstable in the three-point bend

Issue: [#70](https://github.com/ardalis/StickPhysics/issues/70) (part of story #1; found while
diagnosing #55).

## Question

A continuous beam in a three-point bend is neutral along its axis. The segmented stick (ADR 001)
is not: with friction holding it at an axial offset u, its stored energy peaks at u = 0
(452 → 433 sim units at ±6 mm). How big is the effect, what causes it, and does it matter at the
friction values stick bombs use?

## Measurements

Headless probe: standard stick, `threePointBendFor(DEFAULT_STICK)` press points (span 100 mm,
δ = 5 mm, no guide), stick built at x = u, μ = 0.4, 1 s of ramp and hold, `segmentCount`
overridden (the inertia scale follows ADR 002's rule for that N).

**Stored energy vs. offset**, relative to u = 0 (sim / discrete-chain prediction below):

| u (mm) | N = 7 sim | N = 7 model | N = 9 sim | N = 9 model | N = 13 sim | N = 13 model |
| ------ | --------- | ----------- | --------- | ----------- | ---------- | ------------ |
| 1.5    | −0.29%    | −0.27%      | −0.20%    | −0.28%      | −0.29%     | −0.29%       |
| 3.0    | −1.17%    | −1.07%      | −1.07%    | −1.10%      | −1.10%     | −1.12%       |
| 4.5    | −2.45%    | −2.38%      | −2.41%    | −2.44%      | −2.09%     | −2.20%       |
| 6.0    | −4.22%    | −4.15%      | −4.19%    | −4.26%      | −0.93%     | −0.96%       |

E(0) was 457.1, 452.0 and 448.2 sim units (N = 7, 9, 13). Negative offsets are symmetric
(N = 9: −1.04% at −3 mm, −4.18% at −6 mm).

**Cause.** The "model" columns are a closed form with no contact geometry in it. The chain's
joint springs see the bending moment only at the joints, so a displacement-controlled bend stores
E = δ² / (2·Σⱼ mⱼ²/k), where mⱼ is the moment at joint j from a unit centre load (the triangle
½(a − |x|), a = half span). Shifting the stick by u slides the joints under that triangle. With N
odd and u = 0, the press sits mid-segment and the triangle's peak falls between two joints. As u
grows, a joint moves under the peak, Σ mⱼ² grows, and the stick gets softer at fixed δ. N = 13
recovers by 6 mm because 6 mm is most of its 8.8 mm segment. The prediction matches the sim
within 0.1 percentage points, so the effect is the **bending discretization**, not the rigid end
segments or the box contact geometry. Rounded or capsule segment collision would not change it.

**Axial force.** The force that pushes the stick off centre is −dE/du. Friction holds it while
μ ≥ |dE/du| / ΣN (all three contacts slip together). From the closed form (constant-strain press
depth, |u| up to 85% of the overhang past a support):

| Stick, N              | ℓ/t | max μ needed, bend (ε = 0.6%) | at rupture strain (0.83%) |
| --------------------- | --- | ----------------------------- | ------------------------- |
| standard, 7           | 8.1 | 0.017                         | 0.024                     |
| standard, 9 (default) | 6.3 | 0.018                         | 0.024                     |
| standard, 13          | 4.4 | 0.013                         | 0.018                     |
| jumbo, 9 (default)    | 9.3 | 0.026                         | 0.035                     |
| mini, 7 (default)     | 6.2 | 0.013                         | 0.018                     |

In general it is about a quarter of the largest joint angle: a rigid segment under a load is
tilted from the beam's true slope there by up to half a joint angle, θ = κ·ℓ = 2ε·ℓ/t, and in the
bend about half of that survives the cancellation between contacts. For the standard stick the
largest joint angle in the held bend is 0.065 rad (θ/4 = 0.016). The closed form's steepest
demand is 0.018 (0.27·θ), and the sim measured 0.0147 between 4.5 and 6 mm.

**Direct check in the sim** (standard, N = 9, same bend; μ_eff = √(μ_stick · 0.4) with the press
points' μ = 0.4, so μ_stick = μ_eff²/0.4; x after the ramp, then after 4 s more):

| u      | Predicted μ | μ_eff = 0.004  | 0.008      | 0.012         | 0.016      | 0.024      | 0.04       |
| ------ | ----------- | -------------- | ---------- | ------------- | ---------- | ---------- | ---------- |
| 3 mm   | 0.009       | slid to 4.9 mm | moved      | held          | held       | held       | held       |
| 4.5 mm | 0.014       | slid to 5.0 mm | 4.75 mm    | 4.78 mm, held | held       | held       | held       |
| 6 mm   | 0.018       | thrown off     | thrown off | thrown off    | 5.70, held | 5.66, held | 5.88, held |

The stick slips where the energy curve says it should, within about 20% (Jolt's friction
holds a little above its nominal cone). At μ ≤ 0.008 the yaw mode from #55 (E₀·cos³ψ) also
grows, so those runs are not purely axial. Every run that held stayed within 1 µm over the last 4 s.

One effect the closed form does not have: at N = 9 the sim's curve has a shallow local minimum
near 5.25 mm (−2.26%, against −2.41% at 4.5 mm). That is where a joint passes over a support
(5.7 mm), so the box contact there is the likely cause. It is why the 4.5 mm stick at
μ_eff = 0.008 slid 0.25 mm and stopped rather than coming off. It is smaller than the main
effect and does not change the bound.

## Decision

**Document the bound; do not change the model.**

- At realistic friction the effect is negligible. Wood on wood is μ ≈ 0.3–0.4 and the presets
  need at most 0.035, even at rupture strain. So the artifact takes up at most ~10% of a
  contact's friction capacity.
- The model is honest for μ ≳ max|θ_joint|/4 (≈ 0.02–0.04 for the presets bent up to rupture).
  Below that, an off-centre stick slides where a real one would stay. `STICK_LIMITS` allows μ
  down to 0, so a user can get there, and the bomb then lets go sooner than a real one would.
  The bend scene is unaffected: #55's guide holds its stick centred at any μ.
- #15's "slipping at the threshold the stability analysis predicts" stays self-consistent. The
  stability analysis reads the tangential forces Jolt actually applies (ADR 004), and the artifact
  is part of them. What shifts is the threshold against a real stick, by at most the bound above.
- A real fix means more segments (the error goes as ℓ²). That is capped by ADR 002's joint
  frequency ceiling: N = 13 at 3840 Hz needs bend inertia × 43, adds 25% to a stick's spin inertia
  and 44% more bodies, and only takes the standard stick's bound from 0.018 to 0.013. Rounded
  or capsule segment collision, or placing contacts at joints, would not touch the mechanism:
  the energy comes from where the loads sit between joints, not from the contact shape. (A
  weave's contacts are wherever the sticks cross, so they cannot be moved to joints anyway.) Not worth it.
- No model change, so no new ADR. ADR 001's Negative consequences get a bullet with the bound,
  as for #34, and the `stick-physics-domain` skill's segmented-stick mapping gets one line, so
  #15 and the stability work see it.

## Phase 1: Evidence in tests (Vitest, headless, `src/sim/`)

- [x] Probe E(u) for N = 7, 9, 13 and the low-μ holds (above; probe not committed).
- [x] `axial-offset.test.ts`: the standard stick at its default N = 9, held off centre at μ = 0.4,
      stores the discrete-chain prediction at u = 3, 4.5 and 6 mm (within 0.3 percentage points)
      and N = 13 at 6 mm (the recovery). The axial friction demand |ΔE/Δu|/ΣN stays under the
      documented bound (θ_max/4 with a margin).
- [x] Same file: at μ_eff = 0.03 (above the bound), the off-centre stick at 4.5 and 6 mm holds for
      5 s (no drift after the ramp). Checked that it catches the effect: at μ_eff = 0.008 the
      6 mm stick is thrown off and the test fails.

## Phase 2: Documentation

- [x] ADR 001 Negative consequences: "Rigid segments push contacts along the stick" with the
      numbers and the bound, linking #70 and this plan.
- [x] `stick-physics-domain` skill, segmented-stick mapping: the bound in one line.

## Phase 3: Independent review

- [ ] A separate agent (fresh context) reviews the full diff against #70: correctness of the
      analysis and the closed form, test tolerances, missed requirements, regressions, security,
      performance, accessibility.
- [ ] Address all significant findings (or record why not, below).

## Phase 4: Verification

- [ ] `npm run verify` passes (typecheck, lint, format, unit tests, build).
- [ ] Merge `origin/main`, push, open the PR with `Closes #70`.
