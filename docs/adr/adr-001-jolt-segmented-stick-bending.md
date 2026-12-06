---
title: ADR 001 - Jolt Physics With Segmented Spring-Hinge Sticks
weight: 1
---

- **Date:** 2026-11-29
- **Status:** Proposed
- **Amended:** 2026-11-29, [ADR 005](adr-005-hinges-stay-the-default-joint.md): §2's hinges stay
  the default joint; [ADR 004](adr-004-twisting-joints-for-woven-sticks.md)'s twisting joints are
  used only for woven sticks and the builder's bent sticks

## Context

StickPhysics needs a 3D physics engine that runs in the browser and headless in Node (Vitest),
and a way to make a popsicle stick **bend**. Rigid-body engines cannot bend a body, and a stick
bomb only works if bent sticks store elastic energy, are held in place by static friction under
large normal forces, and release that energy in milliseconds
([#1](https://github.com/ardalis/StickPhysics/issues/1)–[#4](https://github.com/ardalis/StickPhysics/issues/4)).

The scaffolding ([#6](https://github.com/ardalis/StickPhysics/issues/6)) left `src/sim/` as an
empty headless seam with no physics dependency. Wiring an engine in is
[#19](https://github.com/ardalis/StickPhysics/issues/19), which follows this ADR.

The spike for [#5](https://github.com/ardalis/StickPhysics/issues/5) did not decide on paper. It
installed Rapier (`@dimforge/rapier3d-compat@0.21.0`), Jolt (`jolt-physics@1.1.2`) and cannon-es
(`cannon-es@0.20.0`), and ran the same headless experiments against each through one adapter
interface. Rapier 0.21 turned out to ship FEM soft bodies, so that was measured too. The code is
in [`spikes/physics-engines/`](../../spikes/physics-engines/README.md) and the full output in
[`results/results.md`](../../spikes/physics-engines/results/results.md). All numbers below come
from that run (AMD Ryzen AI 9 365, Node 24, single-threaded WASM).

The model stick is the standard preset: 114 × 10 × 2 mm birch, E = 12 GPa,
I = w·t³/12 = 6.67e-12 m⁴, **EI = 0.080 N·m²**, mass 1.48 g. Split into N rigid segments of
length ℓ = L/N with an angular spring k = EI/ℓ at each joint (the mapping in the
`stick-physics-domain` skill).

### The central finding: real stick stiffness is very stiff for a game solver

A 12.7 mm segment (N = 9) has rotational inertia about the bending axis of about 2e-9 kg·m², so
one joint's natural frequency is √(k/I) ≈ 5e4 rad/s (≈ 8 kHz). Even the whole stick's first
free-free bending mode is ≈ 680 Hz. Iterative rigid-body solvers at a 60–240 Hz step are nowhere
near that, and every engine showed it:

**One joint in isolation** (static angle ÷ exact M/k; 1.00 = correct stiffness):

| Engine                                       | 960 Hz   | 3840 Hz  | 15360 Hz | 61440 Hz |
| -------------------------------------------- | -------- | -------- | -------- | -------- |
| Rapier revolute motor (ForceBased), defaults | 125.20   | 11.43    | 2.15     | 1.12     |
| Rapier, 32 solver iterations                 | 4.37     | 1.39     | 1.04     | 1.00     |
| Jolt hinge motor spring                      | 1.01     | 1.00     | 1.01     | 1.01     |
| cannon-es explicit torque spring             | blows up | blows up | blows up | 1.00     |

Rapier's position motor converges by iteration: with its default 4 solver iterations it is 125×
too soft at 960 Hz, and with 32 iterations it gets within 4% at 15 kHz (at ~4–6× the cost per
step). cannon-es has no joint springs, and explicit spring torques are only stable when
h·ω < 2. Jolt's `StiffnessAndDamping` spring is implicit and exact for a single joint at every
rate tried.

**Resting contact** (straight N = 9 stick on two 3 mm rollers, gravity only, 1 s):

| Engine (960 Hz / 15 kHz)              | m, kg                  | cm, kg                 |
| ------------------------------------- | ---------------------- | ---------------------- |
| Jolt                                  | sinks 0.002 / 0.100 mm | sinks 0.002 / 0.100 mm |
| Rapier, defaults                      | **falls through**      | sinks 0.39 / 0.36 mm   |
| Rapier, 32 iterations, contact 10 kHz | **falls through**      | sinks 0.41 / 0.11 mm   |

At SI scale Rapier generated no contact pair at all between a mm-sized box and a small box or
capsule, even with `lengthUnit` set. At cm scale contacts exist, but they are mass-normalized soft
constraints (natural frequency 30 Hz by default). On a 0.16 g segment that is a few N/m of
contact stiffness. Under the 10 N three-point load the stick went through the rollers in every
Rapier run, including with `contact_natural_frequency` raised to 10 kHz and 32 solver iterations,
at rates up to 61 kHz (table below).

## Problem Statement

Which engine, which bending model, which unit scale, and which timestep let a stick bend like
birch (deflection within 10–15% of beam theory), stay put under static friction, and release its
energy without blowing up, at a cost a browser can afford?

## Decision

1. **Engine: Jolt Physics** via the `jolt-physics` npm package (MIT), the single-threaded
   build. Start with the default `jolt-physics` import (`wasm-compat`, WASM inlined in the JS)
   and switch to `jolt-physics/wasm` (separate `.wasm` file) if bundle size matters. The
   multithreaded builds need cross-origin isolation (COOP/COEP headers), which GitHub Pages
   cannot set. Jolt is the only engine; no second engine is added.

2. **Bending model: segmented rigid stick with implicit spring hinges.**
   - N rigid `BoxShape` segments along the stick (convex radius ≤ 10% of the half-thickness).
   - Neighbors joined by a `HingeConstraint` about the stick's **thin axis** (the width
     direction), in `EConstraintSpace_LocalToBodyCOM`. The hinge leaves bending as the only
     free rotation; twist and the stiff width-wise bending are locked. That is fine, since the
     stick is ~25× stiffer across its width.
   - The hinge motor in `EMotorState_Position` with target angle 0, and
     `SpringSettings.mMode = ESpringMode_StiffnessAndDamping`,
     `mStiffness = EI/ℓ`, `mDamping = ζ·2·√(k·I_eff)`, with `I_eff` half a segment's
     (scaled) bend-axis inertia about its own center. Use ζ ≈ 0.05 for normal play, higher
     (0.3–0.7) while settling. This formula ignores the parallel-axis term, so the joint mode's
     true damping ratio is roughly half of ζ; tune ζ by behavior, not by the number.
   - Neighboring segments do not collide (`GroupFilterTable`, one group per stick, subgroup =
     segment index, collision disabled between i and i + 1).
   - **Bend-axis inertia × 10**: each segment's rotational inertia about the bending axis is
     set to 10× its physical value (`EOverrideMassProperties_MassAndInertiaProvided`). Mass and
     the other two axes stay physical. This lowers the stiff per-joint modes, which limit the
     timestep, by ~3×. It barely changes the beam's real bending behavior: static deflection is
     identical, and energy and launch numbers are in the tables below.
   - **N = 9 segments by default** (ℓ = 12.7 mm). N = 7 is the fallback for large scenes.
     Rendering draws a smooth curve through the segment frames (#9), so the segment count is a
     physics choice, not a visual one.

3. **Internal unit scale: 1 sim length unit = 1 cm, mass in kg, time in s.** Derived units:
   force kg·cm/s² = 0.01 N; torque, energy and angular stiffness kg·cm²/s² = 1e-4 N·m; gravity
   981 cm/s². Jolt gave the same answers in m/kg, cm/kg and cm/g once its tolerances were tuned
   (3-point bend −2.9%, −3.0%, −3.0%). So the choice is for ergonomics: at cm scale, Jolt's
   default tolerances (penetration slop 0.02, speculative distance 0.02) mean 0.2 mm, which is
   close to sensible for a 2 mm stick. Real-world values (mm, kg/m³, GPa) stay in the stick
   definition and UI; one conversion module converts at the boundary. Compute k = EI/ℓ in SI,
   then convert it as a torque.

4. **Timestep: fixed 1/240 s frame with 16 substeps (3840 Hz)**, each substep a separate
   `JoltInterface.Step(1/3840, 1)` call. (`Step(dt, 64+)` stalls Jolt's job pool.) Large scenes
   may use N = 7 with 8 substeps (1920 Hz). **Jolt physics settings:**
   `mNumVelocitySteps = 20` (default 10), `mNumPositionSteps = 2`, `mBaumgarte = 0.2` (Jolt's
   default; 0.05 in a world with a weave, see the
   [amendment](#amendment-softer-position-correction-in-woven-scenes-84)),
   `mPenetrationSlop = 0.01` cm, `mSpeculativeContactDistance = 0.1` cm,
   `mLinearCastThreshold = 0.1` cm, `mManifoldTolerance = 0.001` cm,
   `mMaxPenetrationDistance = 0.2` cm, `mMinVelocityForRestitution = 1` cm/s (Jolt's default
   value, set explicitly: scaling it to Jolt's intended 1 m/s would stop every drop under ~5 cm
   bouncing; 1 cm/s is above the speed gravity gives a resting contact in one substep, #63).
   Per body: `mMaxLinearVelocity` ≥ 10,000 cm/s and
   `mMaxAngularVelocity` ≈ 1e4 rad/s (the defaults, 500 units/s and 47 rad/s, clip a released
   stick), and `mLinearDamping = mAngularDamping = 0` (Jolt defaults to 0.05/s). Friction is one
   coefficient per body, combined by Jolt as the geometric mean √(μ₁μ₂); map the stick's
   **static** μ to it. Sleeping is off for every measurement here; see Open Issues.

## Options Considered

### Option 1: Rapier (`@dimforge/rapier3d-compat`), segmented with motor springs

Revolute impulse joints whose position motor (`MotorModel.ForceBased`) acts as the spring.

**Rejected because:** measured, not assumed. The deciding failure is (b). (a) With default
settings the motor spring is far too soft at usable rates (125× at 960 Hz, 2.2× at 15 kHz). 32
solver iterations fix that at 15 kHz, at ~6× the per-substep cost in a 180-body pile. (b)
Contacts between the light segments and small supports do not hold. At SI scale no contact pair
forms at all. At cm scale, a 10 N three-point load pushed the stick through the rollers in every
run: default and tuned (32 iterations, contact frequency 10 kHz), up to 61 kHz. No Rapier
three-point-bend run was stable. Rapier is cheaper per substep than Jolt with default settings
(0.48 vs. 0.89 ms for 45 bodies), and its determinism and API were not the problem. A stiffer
joint model (multibody joints) has no motor in the JS API at 0.21. The `AccelerationBased` motor
model was not explored with rescaled stiffness.

### Option 2: Rapier FEM soft body

One corotational tetrahedral soft body per stick (`SoftBodyDesc.cuboid`, `SoftBodySolver.Fem`,
E = 12 GPa).

**Rejected because:** with a 15 × 3 × 3 particle mesh (135 particles) the three-point bend
blew up at both 960 Hz and 15 kHz. In an exploratory run, a 0.1 N load sagged it ~100× more than
theory at 960 Hz. 15 kHz cost 64 s of wall time per simulated second for one stick. It is also a brand-new API
surface (0.21) with many tangle and tear options to tune.

### Option 3: cannon-es, segmented with explicit spring torques

Pure JS, small (73 KiB gzip). cannon-es has no joint springs, so the spike applied spring
torques itself every substep.

**Rejected because:** explicit springs need h < 2/ω, so the stick only held together at
61 kHz, and the three-point bend still failed at 15 and 61 kHz. Its friction is also unsuitable
in principle: cannon-es caps each friction equation at μ·|g|·(reduced mass) rather than
μ·(normal force) (`mug * reducedMass` in its narrowphase). A stick bomb is held by normal forces
from bending that are ~1000× the stick's weight, so cannon-es friction would not hold one.

### Option 4: Ammo.js (Bullet)

**Rejected on paper only:** the npm package is unmaintained (`ammo.js@0.0.10`), heavy, and its
soft bodies are cloth/volume oriented rather than stiff thin rods. It offers nothing the
measured candidates did not, so it was not worth the integration time.

### Option 5: Custom elastic rod (discrete elastic rods / PBD) with an engine for contacts

**Not pursued now:** coupling a custom rod solver to an engine's contacts and friction is the
hard part of the problem, and Jolt's segmented chain already meets the accuracy target. Revisit
if segment counts above ~9 become necessary (see Future Considerations).

### Option 6: Jolt Physics, segmented with implicit spring hinges (chosen)

Measured against every criterion in the issue; results below.

## Rationale

Jolt is the only candidate whose bending joints have the requested stiffness at every timestep
and whose contacts hold a light stick under a large load. With bend inertia × 10 it reaches the
beam theory target at 3840 Hz.

**Three-point bend** (span 100 mm, F = 10 N at mid-span, δ_theory = F·L³/(48·EI) = 2.604 mm,
settled for 1.5 s, cm/kg, Jolt with 20 velocity iterations):

| Config                                 | 960 Hz   | 1920 Hz  | 3840 Hz   | 15360 Hz | 61440 Hz |
| -------------------------------------- | -------- | -------- | --------- | -------- | -------- |
| Jolt N = 5                             | unstable | –        | −5.3%     | −6.0%    | −6.2%    |
| Jolt N = 9                             | unstable | –        | unstable  | −2.9%    | −1.3%    |
| Jolt N = 17                            | unstable | –        | unstable  | unstable | −1.4%    |
| Jolt N = 5, bend inertia × 10          | −5.2%    | −5.2%    | −5.3%     | −6.1%    | –        |
| Jolt N = 7, bend inertia × 10          | −3.0%    | −3.0%    | −3.0%     | −3.9%    | –        |
| **Jolt N = 9, bend inertia × 10**      | unstable | unstable | **−2.0%** | −3.0%    | –        |
| Jolt N = 9, bend inertia × 30 or × 100 | unstable | −2.0%    | −2.0%     | –        | –        |
| Jolt N = 17, bend inertia × 10         | unstable | unstable | unstable  | −1.1%    | –        |
| Rapier N = 9 (default or tuned)        | unstable | –        | –         | unstable | unstable |
| cannon-es N = 9                        | –        | –        | –         | unstable | unstable |

Residual kinetic energy after settling is ≤ 1.2e-7 of the load's work in every stable Jolt run
(≤ 1e-10 at the recommended settings), so a held stick truly comes to rest. Jolt failed abruptly:
below a threshold rate a configuration blew up rather than getting less accurate. That is why the
recommendation keeps a 2× margin above the lowest stable rate. Inertia × 30 or × 100 makes N = 9
stable at 1920 Hz, but its release behavior was not measured. It is a lever for #17 and #21,
not part of this decision.

**Release** ("one bent stick held by three points that springs free when one is removed"): a
kinematic roller presses mid-span down 5 mm between two rollers, holds, then the +x roller is
removed. Stored energy, theory 24·EI·δ²/L³ = 48.0 mJ:

| Config                                           | Substep Hz | Stored (model Σ½kθ²) | Peak KE | Peak KE / stored | Peak speed | Peak spin |
| ------------------------------------------------ | ---------- | -------------------- | ------- | ---------------- | ---------- | --------- |
| Jolt N = 9                                       | 15360      | 48.4 mJ              | 53.3 mJ | 110%             | 8.4 m/s    | 171 rad/s |
| Jolt N = 9, × 10, default 10 velocity iterations | 3840       | 45.3 mJ              | 53.1 mJ | **117%**         | 8.3 m/s    | 186 rad/s |
| **Jolt N = 9, × 10 (recommended)**               | 3840       | 45.2 mJ              | 45.3 mJ | **100.1%**       | 7.7 m/s    | 147 rad/s |
| Jolt N = 9, × 10                                 | 15360      | 48.8 mJ              | 49.3 mJ | 101%             | 8.0 m/s    | 156 rad/s |
| Jolt N = 7, × 10                                 | 1920       | 45.6 mJ              | 33.9 mJ | 74%              | 6.6 m/s    | 152 rad/s |
| Jolt N = 17, × 10                                | 15360      | 47.0 mJ              | 54.5 mJ | 116%             | 8.4 m/s    | 169 rad/s |

Every configuration held the bend stably and launched the stick. The stored energy is within 6%
of beam theory. Peak KE overshoots the stored elastic energy in several configurations, by up to
17%. The overshoot comes from contact and constraint position correction while the stick is
still touching the press and the remaining roller. Jolt's default 10 velocity iterations give
117% at the recommended rate, and 20 iterations bring it to 100.1%. Tests that assert "peak KE ≤
stored energy" (#9, #15) therefore need the recommended settings and a small, documented margin
(e.g. ≤ 1.05×). Inertia scaling does not distort the release: N = 9 × 10 at 3840 Hz and at
15 kHz agree within 4% on speed. N = 7 at 1920 Hz loses ~26% of the energy, which is why it is
only a large-scene fallback.

**Static friction** (μ = 0.4, recommended config, sleeping off). Friction capacity is
μ·ΣN = 0.4 × (19.2 + 9.6 + 9.6) N = 15.4 N for the held 5 mm bend:

| Test                                                           | Load               | Result                                             |
| -------------------------------------------------------------- | ------------------ | -------------------------------------------------- |
| Straight stick on a 15° incline (tan 15° = 0.27 < μ), N = 1, 9 | gravity            | held; 0.000 mm creep in 5 s                        |
| Held 5 mm bend, axial pull                                     | 7.7 N (0.5× μ·ΣN)  | held; 0.017 mm elastic shift, then 0.000 mm in 5 s |
| Held 5 mm bend, axial pull                                     | 13.8 N (0.9× μ·ΣN) | held; 0.086 mm elastic shift, then 0.000 mm in 5 s |
| Held 5 mm bend, axial pull                                     | 16.9 N (1.1× μ·ΣN) | slipped                                            |
| Held 5 mm bend, axial pull                                     | 23.0 N (1.5× μ·ΣN) | slipped                                            |
| Same, N = 9 without inertia scaling, 15 kHz                    | 0.5× / 0.9× / 1.1× | held (0.002 / 0.013 mm shift) / held / slipped     |

The held-bend case is the stick-bomb condition: contact normal forces from bending (~19 N at the
press, ~10 N at each support) are ~1300× the stick's weight, and friction scales with them. The
slip threshold lands between 0.9× and 1.1× of the analytic capacity.

**Time per step** (crossed piles settling on the ground, N = 9 × 10 at 3840 Hz unless noted,
single-threaded WASM in Node; timings vary ±40% between runs on this laptop):

| Engine                              | Sticks | Bodies | Substep Hz | ms / substep | Real-time factor |
| ----------------------------------- | ------ | ------ | ---------- | ------------ | ---------------- |
| Jolt (1 stick, three-point bend)    | 1      | 9      | 3840       | 0.15         | 1.8×             |
| Jolt                                | 5      | 45     | 3840       | 0.89         | 0.29×            |
| Jolt                                | 20     | 180    | 3840       | 4.8          | 0.05×            |
| Jolt                                | 40     | 360    | 3840       | 10.8         | 0.02×            |
| Jolt, N = 7                         | 40     | 280    | 1920       | 9.5          | 0.06×            |
| Jolt, 10 velocity iterations        | 20     | 180    | 3840       | 4.2          | 0.06×            |
| Rapier, defaults (contacts invalid) | 5      | 45     | 3840       | 0.48         | 0.54×            |
| Rapier, defaults (contacts invalid) | 20     | 180    | 3840       | 2.5          | 0.10×            |
| Rapier, 32 iterations               | 20     | 180    | 3840       | 14.4         | 0.02×            |

At default settings, Rapier is about 2× cheaper per substep than Jolt. Once Rapier is tuned far
enough to get its joints stiff (32 iterations), it is about 3× more expensive. Either way, most
of the cost comes from the substep rate that real birch stiffness demands, not from the engine.

**Determinism.** Running the release scenario twice in fresh worlds gave bit-identical final
states in all six configurations. Jolt documents cross-platform determinism only for builds with
`CROSS_PLATFORM_DETERMINISTIC`, and the npm package is not advertised as built that way. So the
guarantee to rely on for replays and shared configurations is "same build, same inputs, same
results". Replays should record inputs (configuration, user actions, step count) rather than
assume bit-identical results across browsers.

**Bundle size** (from `node_modules`):

| Package                            | File                            | Raw            | gzip          |
| ---------------------------------- | ------------------------------- | -------------- | ------------- |
| `jolt-physics@1.1.2`               | `wasm-compat.js` (WASM inlined) | 3160 KiB       | 901 KiB       |
| `jolt-physics@1.1.2`               | `wasm.js` + `wasm.wasm`         | 947 + 1980 KiB | 136 + 737 KiB |
| `@dimforge/rapier3d-compat@0.21.0` | `rapier.mjs` (WASM inlined)     | 4239 KiB       | 1607 KiB      |
| `cannon-es@0.20.0`                 | `cannon-es.js`                  | 338 KiB        | 73 KiB        |

**Maintenance and types.** Jolt is MIT licensed and actively maintained (JoltPhysics.js tracks
the C++ engine used in shipped games). It ships TypeScript declarations generated from the
WebIDL binding. The binding is low-level: every `new Jolt.Vec3` is WASM heap memory that must be
reused or `Jolt.destroy`ed, so `src/sim` should wrap it (see Consequences).

## Consequences

### Positive

- Deflection within 2% of Euler–Bernoulli theory for the default stick, well inside the
  10–15% tolerance in the `physics-testing` skill. Only the standard preset was measured;
  jumbo and mini are tracked in [#21](https://github.com/ardalis/StickPhysics/issues/21) (the
  mini stick's joints are ~2.3× higher in frequency and may need different N or substeps).
  Resolved by [ADR 002](adr-002-per-stick-segment-tuning.md): the segment count and inertia
  scale are chosen per stick (mini gets N = 7), and the substep rate stays at 3840 Hz.
- Spring stiffness maps directly from material data (k = EI/ℓ in N·m/rad), with no
  timestep-dependent fudge factors. #8's mapping is one formula.
- Static friction holds a bent stick under large normal forces with no measurable creep, and
  it slips between 0.9× and 1.1× of the analytic capacity μ·ΣN, which is what #13 and #15 need.
- One fixed-step loop works the same in Vitest and in the browser; runs are bit-identical
  within a build.

### Negative

- **The physics is expensive.** 3840 substeps per simulated second at ~20–30 µs per body per
  substep in contact-heavy piles means a 5-stick bomb runs at about 0.3× real time and 40
  sticks at about 0.02× (single-threaded, Node). Mitigations: run physics in a Web Worker
  (#17), show explosions in slow motion (#11; 0.1× is the natural way to watch one anyway),
  let "settle" run faster than real time without rendering every step, use N = 7 at 1920 Hz
  for large scenes, and keep the 60 fps / 50-stick target in #17 as a stretch goal.
- **Bend inertia × 10 is a deliberate non-physical tweak.** For N = 9 it adds ~11% to a
  stick's moment of inertia about its width axis, so free-flight spin after release is
  slightly slower than real. It must be documented in the stick definition and kept out of the
  mass, the energy formulas and the friction.
- **Energy accounting needs the tuned solver and a margin.** With Jolt's default 10 velocity
  iterations, a released stick's peak kinetic energy exceeded the stored elastic energy by 17%.
  With 20 iterations the recommended config gives 100.1%, but other configs still overshoot
  by up to 16%. Tests for "peak KE ≤ stored energy" (#9, #15) must use the recommended settings
  and a documented margin.
- **Segment count is capped by the timestep.** N = 17 needs 15 kHz even with inertia scaling,
  so smoothness has to come from rendering, not from more segments.
- **Low-level WASM API.** Memory must be managed by hand (reuse temporaries, `Jolt.destroy`),
  and `Step(dt, n)` with large n stalls the job system. The `src/sim` wrapper owns this.
- **Contacts sit in the penetration slop.** At 15 kHz a resting stick settles 0.1 mm (the
  0.01 cm slop) into its support. This is invisible at stick scale but sets a floor for contact-based
  measurements.
- **Jolt drops slow rotations.** It skips a body's rotation step when |ω|·h ≤ 1e-6 rad, so at
  3840 Hz nothing spinning slower than 3.84 mrad/s turns, while its linear velocity still
  integrates. A resting stick's segments spin that slowly relative to each other, so they never
  came to rest: their joints opened every substep, and on 150 mm sticks a ≈ 5 µm limit cycle at
  the tip never decayed. `PhysicsWorld.step` now applies the skipped rotation itself, at about 5%
  of the step cost with many resting bodies
  ([#34](https://github.com/ardalis/StickPhysics/issues/34),
  [plan](../plans/2026-11-29-issue-034-cantilever-jitter.md)). Re-check the cutoff when upgrading
  `jolt-physics` (`world.test.ts` fails if it changes), and if sleeping is enabled (#13): the
  workaround touches every resting body every substep.
- **Rigid segments push a bent stick along its length.** The joint springs see the bending moment
  only at the joints, so how much energy a bend stores at a fixed press depth depends on where the
  loads fall between joints. A continuous beam is neutral along its axis in a three-point bend. The
  chain stores the most when it is centred: the standard stick stores 4.2% less 6 mm off centre
  (N = 9), and a closed form with no contact geometry predicts the curve within 0.11 percentage
  points. Holding the stick against the axial force this produces needs μ ≳ 0.3·θ_c, where θ_c is
  the centred bend's largest joint angle: 0.018 for the standard bend, and at most 0.037 for the
  presets at their default tunings bent to rupture strain (0.046 at the large-scene N = 7). That is
  under an eighth of wood's μ ≈ 0.4, so the model was left as it is. Below that μ an off-centre
  stick slides where a real one would stay. The rule was derived for the three-point bend; weaves
  were not measured against it. Capsule segment collision would not change this. More segments
  would (the demand goes as ℓ), but ADR 002's frequency ceiling caps them
  ([#70](https://github.com/ardalis/StickPhysics/issues/70),
  [plan](../plans/2026-11-29-issue-070-axial-instability.md), `axial-offset.test.ts`).

## Open Issues

- **Sleeping.** All measurements ran with sleeping disabled and showed no creep, so friction
  holding does not depend on it. Whether to enable sleeping in the app (for performance once a
  bomb settles) and how a sleeping bomb wakes on a poke is for #13.
- **Real-time budget.** The many-stick numbers above are Node single-threaded; browser numbers
  and a Web Worker split are for #17.

## Future Considerations

- If more than ~9 segments per stick becomes necessary, revisit Option 5 (a reduced-coordinate
  or elastic-rod solver per stick, coupled to Jolt for contacts).
- Re-run `spikes/physics-engines` when upgrading `jolt-physics`. If a future Rapier version
  fixes light-body contacts and stiff motors, the same scenarios show it in minutes.

## Amendment: Softer Position Correction in Woven Scenes (#84)

- **Date:** 2026-11-30

**Problem.** Whether a woven bomb came to rest depended on the last bits of its layout
([#84](https://github.com/ardalis/StickPhysics/issues/84)). The basket weave (ADR 004) under
±0.05–0.1 mm spacing changes or 1e-9 relative jitter came to rest in 1.3–10.8 s, or never: 1–3 of
the 20 layouts never did, on each ground slab size tried (2, 4, 10 and 20 m). The ground's size alone
changed the outcome ([#83](https://github.com/ardalis/StickPhysics/issues/83)).

**Cause.** In the runs that never came to rest, the whole weave rocked as one rigid body at about
10 Hz on its middle row's two ground contacts. The column tips struck the ground at 5–8 cm/s each
cycle, and the joints did not bend, so joint damping removed nothing. The weave's stored elastic
energy crept _up_ under the settling damping ratio. To find the source, one setting at a time was
changed on the same rocking state (snapshots 4–12 s into a failing run, each followed for 4 s):

| Change on a rocking state                                                                                                    | Came to rest | Stored energy               |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------ | --------------------------- |
| none (`mBaumgarte` 0.2, Jolt's default)                                                                                      | 0 of 5       | —                           |
| restitution 0                                                                                                                | 0 of 4       | —                           |
| `mBaumgarte` 0.1                                                                                                             | 2 of 4       | unchanged                   |
| `mBaumgarte` 0.05                                                                                                            | 3 of 4       | unchanged                   |
| `mBaumgarte` 0.02                                                                                                            | 4 of 4       | unchanged                   |
| `mPenetrationSlop` 0.001 or 0.003 cm                                                                                         | 4 of 4       | +7–9% (another equilibrium) |
| position steps 0 or 8; ζ 0.9; friction ×3 or ×0.3; 40 velocity steps; no warm start; no manifold reduction; body damping 5/s | 0            | —                           |

What the measurements show is that lowering `mBaumgarte` stops the cycle, and the lower it is,
the more often the cycle stops, without changing the equilibrium: the stored energy stays put.
Neither restitution, friction nor damping had that effect. The suspected mechanism is Jolt's
position correction at the crossings, each of which carries about 8 N. The correction moves the
bodies without changing their velocities, so while the weave rocks it can do net work on it. That
was not measured as an energy budget, and two results do not fit it simply:

- With no position steps at all, the cycle went on. Penetration is then never corrected and builds
  up, which may feed the rocking some other way.
- A smaller penetration slop, which means more correction, also stopped it. It does so by moving
  the weave to another equilibrium (+7–9% stored energy), so it changes the model and was not
  used.

`mBaumgarte` also sets how fast joint drift is corrected, not only contact penetration. Settling procedures were
measured too, across the 20 layouts on all four ground sizes (80 runs, a 15 s cap, then 5 s at
play damping). Body damping while loading hid the cycle rather than removing it: at 50–100/s,
bombs that "armed" started flapping again at play damping, at up to 9 cm/s. Restitution 0 and
doubled friction while loading did not help.

**Decision.** A world with a weave runs at `mBaumgarte` 0.05: `WEAVE_PHYSICS_SETTINGS`
(`src/sim/weave.ts`), which `buildWeave` sets on its world (`PhysicsWorld.setPhysicsSettings`).
That covers the woven bomb (#15) and woven builder scenes, while loading and in play. Every other
world keeps §4's settings, now with `mBaumgarte = 0.2` (Jolt's default) set explicitly. With 2
position steps at 3840 Hz, a penetration still closes within ~3 ms. 0.02 also stopped the cycle,
but it was too soft: after arming, the hold peaked at 0.29 cm/s, over the 0.05 cm/s rest speed.

| Basket weave, 80 runs | Armed    | Arm time            | Peak speed in the 5 s hold |
| --------------------- | -------- | ------------------- | -------------------------- |
| `mBaumgarte` 0.2      | 73 of 80 | 1.3–10.8 s or never | ≤ 0.010 cm/s               |
| **`mBaumgarte` 0.05** | 80 of 80 | 1.2–4.1 s           | ≤ 0.012 cm/s               |

Two other scopes were measured and rejected:

- **0.05 while loading only, back to 0.2 once armed.** On the 20 layouts on the 2 and 10 m
  grounds (40 runs), every one armed, but in 23 the hold then exceeded the rest speed. The worst
  rocked again at up to 14 cm/s. At 0.2, a weave at rest only stays at rest on some float paths.
- **0.05 for every world.** Every test passed but one. The frictionless stick in
  `user-press-layout.test.ts` (#35) is held only by a press guide (#55), and it slid sideways
  across its supports for ~2 s of the hold (143–275 µm, against a 50 µm bound), with a slip and
  catch. A guide constraint override of 8 position steps (Jolt applies the largest override to
  the whole island) helped, but not reliably: 16 steps was worse than 8. That scene is on a knife
  edge itself: at 0.2, one of five ±0.1–0.2 mm press positions already failed its KE bound. The
  other measured quantities barely moved at 0.05, measured on `stick-validation.test.ts`'s
  scenarios (standard / jumbo / mini):

  | Quantity                            | 0.2                    | 0.05                   |
  | ----------------------------------- | ---------------------- | ---------------------- |
  | Three-point bend error              | −2.02 / −2.47 / −3.77% | −2.03 / −2.48 / −3.75% |
  | Largest joint gap in a held 5% bend | 0.04 / 0.04 / 0.15 µm  | 0.20 / 0.16 / 0.81 µm  |
  | Release, peak KE ÷ stored           | 57.5 / 53.9 / 43.1%    | 58.8 / 54.0 / 44.0%    |

**Consequences.** Arming is bounded: 2.7–3.7 s on the app's 10 m ground for every layout, up from
1.9 s for the unperturbed one. It still varies (1.2–4.1 s over all the runs above), but it always
ends. The woven bomb's explosions run at 0.05 too. Their cascades' peak KE fell from 22–28% of the
stored energy to 15–26%, and every bound in `explosion.test.ts` holds. Each cascade starts from a
different armed state, so the spread is the explosion's own, not a measure of accuracy. At 0.05 a
held single-stick bend's joint gap was about 5× larger (≤ 0.81 µm, table above); a weave's own
joint drift was not measured separately. The world's settings now depend
on its contents: a scene that put a weave next to other sticks would run them all at 0.05. Every
`DemoScene` builds its own world, so a weave's setting never reaches another scene.
`weave.test.ts`'s 3 s settle cap is now 5 s (measured 3.3 s). This ADR's spike tables were
measured at 0.2 and still describe every world without a weave.
`woven-bomb-robustness.test.ts` and `woven-bomb-arming-*.test.ts` arm 24 perturbed bombs within
8 s, four of them on 2, 4 and 20 m grounds. Plan:
[`docs/plans/2026-11-30-issue-084-woven-settling.md`](../plans/2026-11-30-issue-084-woven-settling.md).

## Amendment: Gentler Contact Correction Measured, Nothing Changed (#132)

- **Date:** 2026-12-06

**Question.** [#132](https://github.com/ardalis/StickPhysics/issues/132) asked whether the #84
setting (`mBaumgarte` 0.05) should run in every scene, and whether more settling damping, play
damping or solver iterations would make Settle end sooner or scenes sit stiller, without hurting
the physics tests.

**How it was measured.** `npm run bench:settle` (`src/bench/settle-quality.bench.ts`, outside
`npm run verify`) builds every preset and four builder fixtures and applies each candidate to the
built scene. It reports the sim time until the scene is at rest: the equilibrium detector's
0.05 cm/s for 0.5 s, through `WeaveLoader`, the builder's `SceneSettler`, or for `drop` and
`three-point-bend` (which never run Settle) at play damping. It then idles 3 s at play damping and
reports peak and mean kinetic energy, peak point speed and drift. A woven bomb's settle time
depends on the last bits of its layout (#84), so `SETTLE_PERTURBED=1` also runs the basket weave
over #84's 20 perturbed layouts, and the Arrowhead and the X-Wing over the 5 their hold tests use.

Settle time, s (one layout each; idle motion after rest stayed under the rest speed in every
scene a variant settled, so it is left out of this table):

| Scene                             | shipped | `mBaumgarte` 0.05 | settle ζ 0.7 | settle ζ 1.0 | 4 position steps | 10 velocity steps |
| --------------------------------- | ------- | ----------------- | ------------ | ------------ | ---------------- | ----------------- |
| drop                              | 0.68    | 0.69              | —            | —            | 0.68             | 0.69              |
| three-point bend                  | 1.21    | 1.05              | —            | —            | 1.58             | 1.33              |
| basket weave                      | 4.13    | (already 0.05)    | 2.76         | 3.23         | never            | never             |
| Arrowhead                         | 3.12    | (already 0.05)    | 2.81         | 4.80         | 2.82             | came apart        |
| X-Wing                            | 3.33    | (already 0.05)    | 2.58         | 2.88         | 2.65             | 6.34              |
| 4-stick                           | 2.73    | (already 0.05)    | 2.67         | 2.85         | 1.77             | came apart        |
| builder: crossed sticks           | 1.52    | 1.23              | 1.51         | 1.49         | 1.23             | 2.57              |
| builder: held bent stick          | 1.00    | 1.00              | 1.00         | 1.00         | 1.00             | 1.00              |
| builder: bent-stick basket (flat) | 1.14    | 2.32              | 1.06         | 1.10         | 1.41             | 6.66              |
| builder: woven five sticks (#119) | 1.00    | (already 0.05)    | 1.00         | 1.00         | 1.00             | 1.00              |

1.00 s is the floor for a scene that loads: the 0.5 s bend or tension ramp, then 0.5 s at rest.
A scene with nothing to load can end at 0.5 s (`MIN_SETTLE_SECONDS`).
"Never" and "came apart": not at rest within the loader's 10 s, or at rest storing nothing
(`relaxed`, #143). Play ζ 0.1 only takes over once Settle ends in the woven and builder scenes,
so it cannot change their settle time; on `drop` and the three-point bend it changed it by under
0.05 s.

The single-layout gains at settling ζ 0.7 did not survive the perturbed layouts:

| Woven bomb, perturbed layouts | Settle ζ | Armed    | Settle s (min / median / max) | Peak idle speed after arming |
| ----------------------------- | -------- | -------- | ----------------------------- | ---------------------------- |
| basket weave, 20              | 0.5      | 20 of 20 | 2.45 / 2.98 / 4.18            | 0.012 cm/s                   |
| basket weave, 20              | 0.6      | 20 of 20 | 2.60 / 2.94 / 4.90            | 0.011 cm/s                   |
| basket weave, 20              | **0.7**  | 20 of 20 | 2.61 / 2.78 / 4.01            | 0.011 cm/s                   |
| basket weave, 20              | 0.8      | 20 of 20 | 2.40 / 2.85 / 4.93            | 0.010 cm/s                   |
| Arrowhead, 5                  | 0.5      | 5 of 5   | 2.85 / 3.12 / 3.40            | 0.010 cm/s                   |
| Arrowhead, 5                  | **0.7**  | 5 of 5   | 2.81 / 3.52 / 3.83            | **0.83 cm/s** (56 µm drift)  |
| X-Wing, 5                     | 0.5      | 5 of 5   | 2.22 / 3.33 / 6.70            | 0.007 cm/s                   |
| X-Wing, 5                     | **0.7**  | 5 of 5   | 2.33 / 2.58 / 3.51            | **0.33 cm/s** (10 µm drift)  |

**Decision.** No setting changes. Every world keeps §4's settings with `mBaumgarte` 0.2, a world
with a weave keeps 0.05 (#84), and `STICK_SIM_TUNING.settlingDampingRatio` stays 0.5. Body damping
stays 0 and play damping stays each stick's own ζ. Each candidate failed the issue's bar:

- **`mBaumgarte` 0.05 for every world.** It only changes scenes without a weave, and there it is
  mixed: the three-point bend and two crossed sticks come to rest 0.16 and 0.29 s sooner, but the
  builder's bent-stick basket (bent sticks pressing each other, no weave) takes twice as long
  (1.14 → 2.32 s). Idle motion in those scenes was already small at 0.2 (peak ≤ 0.004 cm/s,
  drift ≤ 0.3 µm over 3 s), so there was little to calm. The full sim suite still fails as #84 found:
  `user-press-layout.test.ts`'s frictionless stick, held only by a press guide (#55), reaches
  a kinetic energy of 4.4e-4 of its stored energy while held, against the test's bound of 1e-6
  of it. Passing it would need a wider
  tolerance, which #132 rules out.
- **Settling ζ above 0.5.** On the 20 perturbed basket weaves, ζ 0.7 moves the median settle
  only 2.98 → 2.78 s, and the other ratios do not follow a trend (0.6 and 0.8 have slower worst
  cases than 0.5). On the Arrowhead it is slower (median 3.12 → 3.52 s). On the Arrowhead and the
  X-Wing it also gives one layout each that "arms" and then moves again at play damping
  (0.83 and 0.33 cm/s, over the 0.05 cm/s rest speed), which is #84's flapping failure. The
  flat bent-stick basket's idle kinetic energy rose 4× at ζ 0.6–0.7. ζ 0.3 made that scene take
  11.3 s.
- **Play damping (ζ 0.1 instead of 0.05).** No scene settled or sat measurably stiller, and any
  play damping takes energy from a release (§4's energy bound, #2's flight), so it is not worth
  the cost.
- **Solver iterations.** 4 position steps broke the basket weave (rocking at 5.9 cm/s after 10 s),
  and Jolt's default 10 velocity steps let the Arrowhead and the 4-stick bomb come apart and the
  flat basket never settle. 20 velocity steps (§4) and 2 position steps stay.

**Consequences.** The physics, the shipped settled states (ADR 007) and every test are
unchanged. Settle's cost is already hidden by ADR 007 (shipped settled bombs, Settle out of
sight, frozen settled scenes), and under the shipped settings every scene measured that came to
rest stayed under 0.012 cm/s (drift ≤ 1.3 µm) over the 3 s idle. ADR 007's note that #132 would
change the settled states no longer applies. `npm run bench:settle` stays for the next change to contact or damping
settings. Plan:
[`docs/plans/2026-12-06-issue-132-gentler-contact-correction.md`](../plans/2026-12-06-issue-132-gentler-contact-correction.md).

## Related Links

- Issue [#5](https://github.com/ardalis/StickPhysics/issues/5) (this spike), plan
  [`docs/plans/2026-11-29-issue-005-physics-spike.md`](../plans/2026-11-29-issue-005-physics-spike.md)
- Follow-ups: [#19](https://github.com/ardalis/StickPhysics/issues/19) (add the engine),
  [#8](https://github.com/ardalis/StickPhysics/issues/8) (stick definition and mapping),
  [#9](https://github.com/ardalis/StickPhysics/issues/9) (flexible stick body),
  [#7](https://github.com/ardalis/StickPhysics/issues/7) (physics loop),
  [#17](https://github.com/ardalis/StickPhysics/issues/17) (performance)
- [JoltPhysics.js](https://github.com/jrouwe/JoltPhysics.js),
  [Jolt deterministic simulation](https://jrouwe.github.io/JoltPhysics/#deterministic-simulation)
- Spike code and full results: [`spikes/physics-engines/`](../../spikes/physics-engines/README.md)
