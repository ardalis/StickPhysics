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
within 0.11 percentage points (worst: N = 13 at 4.5 mm), so the effect is the **bending
discretization**: where the loads fall between joints. The supports' joints carry small moments,
so the press region dominates; the contact geometry plays no part. Rounded or capsule segment
collision would not change it.

**Axial force.** The force that pushes the stick off centre is −dE/du. Friction holds it while
μ ≥ |dE/du| / ΣN (all three contacts slip together). With P = δ/C and ΣN = 2P, the closed form
gives **demand = δ·|C′(u)| / (4·C(u))**, linear in δ. Its worst case over a whole segment of load
positions (u ∈ [0, ℓ], on a chain long enough that the supports stay on it, which is what a bomb's
contacts see: they can fall anywhere between joints), at the bend's constant-strain depth and at
rupture strain (the jumbo stick reaches the 10%-of-span depth cap there, 0.82%):

| Stick, N                  | ℓ (mm) | θ_c (rad), bend | demand, bend (ε = 0.6%) | demand, rupture (0.83%) |
| ------------------------- | ------ | --------------- | ----------------------- | ----------------------- |
| standard, 9 (default)     | 12.7   | 0.068           | 0.018                   | 0.025                   |
| standard, 7 (large scene) | 16.3   | 0.084           | 0.023                   | 0.032                   |
| standard, 13              | 8.8    | 0.048           | 0.013                   | 0.018                   |
| jumbo, 9 (default)        | 16.7   | 0.099           | 0.027                   | 0.037                   |
| jumbo, 7 (large scene)    | 21.4   | 0.123           | 0.034                   | 0.046                   |
| mini, 7 (default)         | 9.3    | 0.064           | 0.018                   | 0.024                   |
| mini, 5                   | 13.0   | 0.084           | 0.024                   | 0.033                   |

θ_c is the largest joint angle of the centred bend. In every row the demand is
**0.27–0.28 · θ_c**, which the docs round to 0.3·θ_c. The demand goes as θ, and θ = κ·ℓ = 2ε·ℓ/t,
so it scales with ℓ (∝ 1/N), not ℓ² (the energy wobble does go as ℓ²). (Heuristically: a rigid
segment under a load is tilted from the beam's slope there by up to half a joint angle, and about
half of that survives the cancellation between contacts.) For the standard stick the sim measured
0.0147 between 4.5 and 6 mm, against a centred θ of 0.065 rad (0.23·θ).

The rule is derived for the three-point bend only. A weave loads each stick at several crossings,
and was not measured against it.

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

- At realistic friction the effect is negligible. Wood on wood is μ ≈ 0.3–0.4, and the presets at
  their default tunings need at most 0.037, even at rupture strain (0.046 at the large-scene
  N = 7). So the artifact takes up under an eighth of a contact's friction capacity.
- The model is honest for μ ≳ 0.3·θ_c (0.018–0.027 for the presets in the bend, up to 0.037 at
  rupture strain).
  Below that, an off-centre stick slides where a real one would stay. `STICK_LIMITS` allows μ
  down to 0, so a user can get there, and the bomb then lets go sooner than a real one would.
  The bend scene is unaffected: #55's guide holds its stick centred at any μ.
- #15's "slipping at the threshold the stability analysis predicts" stays self-consistent. The
  stability analysis reads the tangential forces Jolt actually applies (ADR 004), and the artifact
  is part of them. What shifts is the threshold against a real stick, by at most the bound above.
- A real fix means more segments (the demand goes as ℓ, ∝ 1/N). That is capped by ADR 002's joint
  frequency ceiling: N = 13 at 3840 Hz needs bend inertia × 43, adds 25% to a stick's spin inertia
  and 44% more bodies, and only takes the standard stick's bound from 0.018 to 0.013. Rounded
  or capsule segment collision, or placing contacts at joints, would not touch the mechanism:
  the energy comes from where the loads sit between joints, not from the contact shape. Placing
  loads at segment centres (as `basketWeave` does, ADR 004) zeroes the force at the design pose,
  but that is the energy maximum, an unstable balance, so friction is still needed once a stick
  moves. Not worth it.
- No model change, so no new ADR. ADR 001's Negative consequences get a bullet with the bound,
  as for #34, and the `stick-physics-domain` skill's segmented-stick mapping gets one line, so
  #15 and the stability work see it.

## Phase 1: Evidence in tests (Vitest, headless, `src/sim/`)

- [x] Probe E(u) for N = 7, 9, 13 and the low-μ holds (above; probe not committed).
- [x] `axial-offset.test.ts`: the standard stick at its default N = 9, held off centre at μ = 0.4,
      stores the discrete-chain prediction at u = 3, 4.5 and 6 mm (within 0.3 percentage points)
      and N = 13 at 6 mm (the recovery). The axial friction demand |ΔE/Δu|/ΣN stays under the
      documented bound (0.3 × the centred bend's largest joint angle) and under a tenth of wood's μ.
- [x] Same file: at μ_eff = 0.03 (above the bound), the off-centre stick at 4.5 and 6 mm holds for
      5 s (drift and KE tracked every frame).
- [x] Same file, the control: at μ_eff = 0.008 (below the bound) the 6 mm stick slides out.

## Phase 2: Documentation

- [x] ADR 001 Negative consequences: "Rigid segments push a bent stick along its length" with the
      numbers and the bound, linking #70 and this plan.
- [x] `stick-physics-domain` skill, segmented-stick mapping: the bound in one line.

## Phase 3: Independent review

- [x] A separate agent (fresh context) reviews the full diff against #70: correctness of the
      analysis and the closed form, test tolerances, missed requirements, regressions, security,
      performance, accessibility.
- [x] Address all significant findings (or record why not, below).

Review findings (the reviewer reproduced every closed-form number and agreed with the decision):

- Fixed: the bound was taken over the bend's overhang only. It is now the worst case over a whole
  segment of load positions, with the large-scene N = 7 added (jumbo up to 0.046, so "under an
  eighth" of wood's μ, not "a tenth").
- Fixed: the "θ/4" rule is now the exact closed form, demand = δ·|C′|/(4C), with the measured
  ratio 0.27–0.28·θ_c (θ_c named: the centred bend's largest joint angle), stated for the
  three-point bend only, with weaves marked as not measured.
- Fixed: the friction demand goes as ℓ, not ℓ² (only the energy wobble goes as ℓ²).
- Fixed: the weave sentence. `basketWeave` does place crossings at segment centres, which is the
  unstable energy maximum, not a fix.
- Fixed in the test: named tolerances (no magic numbers), a slip control at μ_eff = 0.008, drift
  and KE tracked every frame over the 5 s hold, "above that bound" instead of "just above", a
  comment on `forceN` being fitted in the press points' frame (affects ΣN by 0.1%), and a note
  that a model fix is expected to fail the first two tests.
- Fixed: consistent ranges across the plan, ADR and skill; "within 0.11 percentage points"; the
  checklist's ADR bullet title.
- Security, performance and accessibility do not apply (a headless test and documentation; the
  new file runs in ~8 s).

## Phase 4: Verification

- [x] `npm run verify` passes (typecheck, lint, format, unit tests, build).
- [x] Merge `origin/main`, push, open the PR with `Closes #70`.
