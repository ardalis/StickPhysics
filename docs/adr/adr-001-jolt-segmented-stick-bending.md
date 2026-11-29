---
title: ADR 001 - Jolt Physics With Segmented Spring-Hinge Sticks
weight: 1
---

- **Date:** 2026-11-29
- **Status:** Proposed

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

| Engine                             | 960 Hz   | 3840 Hz  | 15360 Hz | 61440 Hz |
| ---------------------------------- | -------- | -------- | -------- | -------- |
| Rapier revolute motor (ForceBased) | 127.22   | 11.61    | 2.18     | 1.14     |
| Jolt hinge motor spring            | 1.02     | 1.02     | 1.02     | 1.03     |
| cannon-es explicit torque spring   | blows up | blows up | blows up | 1.02     |

Rapier's position motor is 127× too soft at 960 Hz and only converges near 60 kHz. cannon-es
has no joint springs, and explicit spring torques are only stable when h·ω < 2. Jolt's
`StiffnessAndDamping` spring is implicit and exact for a single joint at any rate.

**Resting contact** (straight N = 9 stick on two 3 mm rollers, gravity only, 1 s):

| Engine                   | m, kg                  | cm, kg                                      |
| ------------------------ | ---------------------- | ------------------------------------------- |
| Jolt (960 Hz / 15 kHz)   | sinks 0.002 / 0.100 mm | sinks 0.002 / 0.100 mm                      |
| Rapier (960 Hz / 15 kHz) | **falls through**      | sinks 0.39 / 0.36 mm, then fails under load |

At SI scale Rapier generated no contact pair at all between a mm-sized box and a small box or
capsule, even with `lengthUnit` set. At cm scale contacts exist, but they are mass-normalized soft
constraints (natural frequency ~30 Hz by default). On a 0.16 g segment that is a few N/m of
contact stiffness, so a 10 N load pushes the stick through the rollers. Raising
`contact_natural_frequency` to 10 kHz and solver iterations to 32 did not fix it.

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
     `mStiffness = EI/ℓ`, `mDamping = ζ·2·√(k·I_eff)`, with `I_eff` half a segment's bend-axis
     inertia. Use ζ ≈ 0.05 for normal play, higher (0.3–0.7) while settling.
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
   `mNumVelocitySteps = 20` (default 10), `mNumPositionSteps = 2`,
   `mPenetrationSlop = 0.01` cm, `mSpeculativeContactDistance = 0.1` cm,
   `mLinearCastThreshold = 0.1` cm, `mManifoldTolerance = 0.001` cm,
   `mMaxPenetrationDistance = 0.2` cm. Per body: `mMaxLinearVelocity` ≥ 10,000 cm/s and
   `mMaxAngularVelocity` ≈ 1e4 rad/s (the defaults, 500 units/s and 47 rad/s, clip a released
   stick). Sleeping is off for every measurement here; see Open Issues.

## Options Considered

### Option 1: Rapier (`@dimforge/rapier3d-compat`), segmented with motor springs

Revolute impulse joints whose position motor (`MotorModel.ForceBased`) acts as the spring.

**Rejected because:** measured, not assumed. (a) The motor spring is far too soft at usable rates
(127× at 960 Hz, 2.2× at 15 kHz; see Context). (b) Contacts between the light segments and
small supports do not hold: at SI scale no contact pair forms at all, and at cm scale a 10 N
three-point load pushed the stick through the rollers at every rate tried up to 61 kHz. No
three-point-bend run was stable. Rapier's speed, determinism and API were not the problem. A
stiffer joint model (multibody joints) has no motor in the JS API at 0.21.

### Option 2: Rapier FEM soft body

One corotational tetrahedral soft body per stick (`SoftBodyDesc.cuboid`, `SoftBodySolver.Fem`,
E = 12 GPa).

**Rejected because:** with a 15 × 3 × 3 particle mesh (135 particles) the three-point bend
blew up at both 960 Hz and 15 kHz. A 0.1 N load sagged it 100× more than theory at 960 Hz, and
15 kHz cost 59 s of wall time per simulated second for one stick. It is also a brand-new API
surface (0.21) with many tangle and tear options to tune.

### Option 3: cannon-es, segmented with explicit spring torques

Pure JS, small (73 KiB gzip). cannon-es has no joint springs, so the spike applied spring
torques itself every substep.

**Rejected because:** explicit springs need h < 2/ω, so the stick only held together at
61 kHz, and the three-point bend still failed at 15 and 61 kHz. Its friction is also unsuitable
in principle: cannon-es caps each friction equation at μ·|g|·(reduced mass) rather than
μ·(normal force) (`mug * reducedMass` in its narrowphase). A
stick bomb is held by normal forces from bending that are ~1000× the stick's weight, so cannon
friction would not hold one.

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

Jolt is the only candidate whose bending joints have the requested stiffness at any timestep and
whose contacts hold a light stick under a large load. With bend inertia × 10 it reaches the beam
theory target at 3840 Hz.

**Three-point bend** (span 100 mm, F = 10 N at mid-span, δ_theory = F·L³/(48·EI) = 2.604 mm,
settled for 1.5 s, cm/kg):

| Config                            | 960 Hz   | 1920 Hz  | 3840 Hz   | 15360 Hz | 61440 Hz |
| --------------------------------- | -------- | -------- | --------- | -------- | -------- |
| Jolt N = 5                        | unstable | –        | −5.3%     | −6.0%    | −6.2%    |
| Jolt N = 9                        | unstable | –        | unstable  | −3.0%    | −1.2%    |
| Jolt N = 17                       | unstable | –        | unstable  | unstable | −1.4%    |
| Jolt N = 5, bend inertia × 10     | −5.2%    | −5.2%    | −5.3%     | −6.1%    | –        |
| Jolt N = 7, bend inertia × 10     | −3.0%    | −3.0%    | −3.0%     | −3.9%    | –        |
| **Jolt N = 9, bend inertia × 10** | unstable | unstable | **−2.0%** | −3.0%    | –        |
| Jolt N = 17, bend inertia × 10    | unstable | unstable | unstable  | −1.1%    | –        |
| Rapier N = 9                      | unstable | –        | –         | unstable | unstable |
| cannon-es N = 9                   | –        | –        | –         | unstable | unstable |

Residual kinetic energy after settling is ≤ 1e-10 of the stored work in every stable Jolt run,
so a held stick truly comes to rest. Raising bend inertia beyond 10× (30×, 100×) did not lower
the stable rate further for N = 9. The remaining limit comes from mass, not rotary inertia.

**Release** ("one bent stick held by three points that springs free when one is removed"): a
kinematic roller presses mid-span down 5 mm between two rollers, holds, then the +x roller is
removed. Stored energy, theory 24·EI·δ²/L³ = 48.0 mJ:

| Config                                           | Substep Hz | Stored (model Σ½kθ²) | Peak KE | Peak KE / stored | Peak speed | Peak spin |
| ------------------------------------------------ | ---------- | -------------------- | ------- | ---------------- | ---------- | --------- |
| Jolt N = 9                                       | 15360      | 48.4 mJ              | 51.3 mJ | 106%             | 8.2 m/s    | 171 rad/s |
| Jolt N = 9, × 10, default 10 velocity iterations | 3840       | 45.4 mJ              | 53.3 mJ | **118%**         | 8.3 m/s    | 185 rad/s |
| **Jolt N = 9, × 10 (recommended)**               | 3840       | 45.2 mJ              | 44.6 mJ | **98.6%**        | 7.6 m/s    | 147 rad/s |
| Jolt N = 9, × 10                                 | 15360      | 48.8 mJ              | 47.4 mJ | 97.1%            | 7.8 m/s    | 156 rad/s |
| Jolt N = 7, × 10                                 | 1920       | 45.6 mJ              | 32.8 mJ | 71.9%            | 6.5 m/s    | 153 rad/s |
| Jolt N = 17, × 10                                | 15360      | 47.0 mJ              | 51.5 mJ | 110%             | 8.2 m/s    | 169 rad/s |

Every configuration held the bend stably and launched the stick. Inertia scaling does not
distort the release: N = 9 × 10 at 3840 Hz and N = 9 × 1 at 15 kHz agree within ~7% on speed.
The default Jolt solver _creates_ energy on release (118%); 20 velocity iterations fix that, and
the stored energy is within 6% of beam theory. N = 7 at 1920 Hz loses ~28% of the energy, which
is why it is only the large-scene fallback.

**Static friction** (μ = 0.4, recommended config unless noted, sleeping off):

| Test                                                           | Load                           | Result                                                                         |
| -------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------ |
| Straight stick on a 15° incline (tan 15° = 0.27 < μ), N = 1, 9 | gravity                        | 0.000 mm creep in 5 s                                                          |
| Held 5 mm bend, axial pull                                     | 7.7 N = 0.5 × μ·ΣN (ΣN = 38 N) | 0.017 mm elastic shift on load, then 0.000 mm in 5 s (also 0.000 mm over 10 s) |
| Held 5 mm bend, axial pull                                     | 23 N = 1.5 × μ·ΣN              | slips out, as it should                                                        |
| Same, N = 9 without inertia scaling, 15 kHz                    | 0.5× / 1.5×                    | 0.002 mm shift, held / slips                                                   |

The held-bend case is the stick-bomb condition: contact normal forces from bending (~19 N at the
press, ~10 N at each support) are ~1300× the stick's weight, and friction scales with them.

**Time per step** (Jolt, N = 9 × 10 at 3840 Hz unless noted, crossed piles settling on the
ground, single-threaded WASM in Node):

| Sticks               | Bodies | Substep Hz | ms / substep | Wall ms / sim s | Real-time factor |
| -------------------- | ------ | ---------- | ------------ | --------------- | ---------------- |
| 1 (three-point bend) | 9      | 3840       | 0.12         | 452             | 2.2×             |
| 5 (a basic bomb)     | 45     | 3840       | 0.56         | 2151            | 0.47×            |
| 20                   | 180    | 3840       | 3.7          | 14272           | 0.07×            |
| 40                   | 360    | 3840       | 7.1          | 27136           | 0.04×            |
| 40 (N = 7)           | 280    | 1920       | 6.9          | 13340           | 0.08×            |

A spot check of Rapier on the same piles measured about the same per-body cost (0.68 ms vs.
0.83 ms per substep for 90 bodies), so the cost comes from the required substep rate, not from
the choice of engine.

**Determinism.** Running the release scenario twice in fresh worlds gave bit-identical final states in all six configurations. Jolt documents cross-platform determinism only for builds with
`CROSS_PLATFORM_DETERMINISTIC`; the npm package is not advertised as built that way. So
"same build, same inputs, same results" is the guarantee to rely on for replays and shared
configurations. Replays should record inputs (configuration + user actions + step count), not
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
  10–15% tolerance in the `physics-testing` skill, with room to spare for jumbo/mini presets.
- Spring stiffness maps directly from material data (k = EI/ℓ in N·m/rad), with no
  timestep-dependent fudge factors. #8's mapping is one formula.
- Static friction holds a bent stick under large normal forces with no measurable creep, and
  slips when the load exceeds μ·N, which is what #13 and #15 need.
- One fixed-step loop works the same in Vitest and in the browser; runs are bit-identical
  within a build.

### Negative

- **The physics is expensive.** 3840 substeps per simulated second at ~8–10 µs per body per
  substep (Jolt and Rapier cost about the same) means a 5-stick bomb runs at about
  0.47× real time and 40 sticks at 0.04×. Mitigations: run physics in a Web Worker
  (#17), show explosions in slow motion (#11; 0.1× is the natural way to watch one anyway),
  let "settle" run faster than real time without rendering every step, use N = 7 at 1920 Hz
  for large scenes, and keep the 60 fps / 50-stick target in #17 as a stretch goal.
- **Bend inertia × 10 is a deliberate non-physical tweak.** For N = 9 it adds ~11% to a
  stick's moment of inertia about its width axis, so free-flight spin after release is
  slightly slower than real. It must be documented in the stick definition and kept out of the
  mass, the energy formulas and the friction.
- **Energy accounting needs the tuned solver.** With Jolt's default 10 velocity iterations, a
  released stick's peak kinetic energy exceeded the stored elastic energy by ~15–20%. 20
  iterations bring it to ≤ 100%. Tests for "peak KE ≤ stored energy" (#9, #15) must use the
  recommended settings.
- **Segment count is capped by the timestep.** N = 17 needs 15 kHz even with inertia scaling,
  so smoothness has to come from rendering, not from more segments.
- **Low-level WASM API.** Memory must be managed by hand (reuse temporaries, `Jolt.destroy`),
  and `Step(dt, n)` with large n stalls the job system. The `src/sim` wrapper owns this.
- **Contacts sit in the penetration slop.** At 15 kHz a resting stick settles 0.1 mm (= the
  slop) into its support. This is invisible at stick scale but sets a floor for contact-based
  measurements.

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
