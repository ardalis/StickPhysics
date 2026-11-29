# Engine spike results (issue #5)

Generated 2026-11-29T22:56:34.609Z on AMD Ryzen AI 9 365 w/ Radeon 880M              , Node v24.20.0.
Standard stick (114 × 10 × 2 mm, birch, E = 12 GPa, EI = 0.080 N·m²), single-threaded WASM.
Frame = 1/240 s; "substep Hz" = frame rate × substeps. Unit scale cm/kg unless noted.
"Jolt" = 20 velocity iterations (Jolt default is 10); "bend inertia × 10" multiplies each
segment's rotational inertia about the bending axis by 10.

## 1. One bending joint in isolation

Static joint angle under a known moment divided by the exact angle M/k, k = EI/ℓ (ℓ = 12.7 mm).
1.00 = the joint has exactly the requested stiffness; > 1 = softer; n/a = blew up.

| Engine | 960 Hz | 3840 Hz | 15360 Hz | 61440 Hz |
| --- | --- | --- | --- | --- |
| Rapier (revolute motor, ForceBased) | 125.20 | 11.43 | 2.15 | 1.12 |
| Rapier, 32 iterations, contact 10 kHz | 4.37 | 1.39 | 1.04 | 1.00 |
| Jolt (hinge motor spring) | 1.01 | 1.00 | 1.01 | 1.01 |
| Jolt, bend inertia × 10 | 0.99 | 1.00 | 0.99 | 0.96 |
| cannon-es (explicit torque spring) | n/a | n/a | n/a | 1.00 |

## 1b. Resting contact on the supports (no load)

A straight N=9 stick laid on the two 3 mm rollers under gravity alone for 1 s. "Sink" is
how far it went into the rollers; anything over ~0.1 mm means contacts are not holding.

| Engine | Units | Substep Hz | Stable | Sink (mm) |
| --- | --- | --- | --- | --- |
| Jolt | m, kg | 960 | yes | 0.002 |
| Jolt | m, kg | 15360 | yes | 0.100 |
| Jolt | cm, kg | 960 | yes | 0.002 |
| Jolt | cm, kg | 15360 | yes | 0.100 |
| Rapier | m, kg | 960 | **no** (fell through) | n/a |
| Rapier | m, kg | 15360 | **no** (fell through) | n/a |
| Rapier | cm, kg | 960 | yes | 0.394 |
| Rapier | cm, kg | 15360 | yes | 0.364 |
| Rapier, 32 iterations, contact 10 kHz | m, kg | 960 | **no** (fell through) | n/a |
| Rapier, 32 iterations, contact 10 kHz | m, kg | 15360 | **no** (fell through) | n/a |
| Rapier, 32 iterations, contact 10 kHz | cm, kg | 960 | yes | 0.405 |
| Rapier, 32 iterations, contact 10 kHz | cm, kg | 15360 | yes | 0.114 |

## 2. Three-point bend (force-controlled)

Span 100 mm on two rollers, F = 10 N at mid-span, δ_theory = F·L³/(48·EI) = 2.604 mm.
Residual KE = kinetic energy after 1.5 s divided by the work F·δ/2 (settling check).

| Engine | N | Substep Hz | Units | Stable | δ (mm) | Error vs theory | Residual KE | Wall ms / sim s |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Jolt | 5 | 960 | cm, kg | **no** | n/a | n/a | n/a | 98 |
| Jolt | 5 | 3840 | cm, kg | yes | 2.465 | -5.3% | 8.5e-13 | 273 |
| Jolt | 5 | 15360 | cm, kg | yes | 2.447 | -6.0% | 3.5e-12 | 1034 |
| Jolt | 5 | 61440 | cm, kg | yes | 2.443 | -6.2% | 3.4e-8 | 4301 |
| Jolt | 9 | 960 | cm, kg | **no** | n/a | n/a | n/a | 152 |
| Jolt | 9 | 3840 | cm, kg | **no** | n/a | n/a | n/a | 619 |
| Jolt | 9 | 15360 | cm, kg | yes | 2.527 | -2.9% | 1.3e-10 | 1912 |
| Jolt | 9 | 61440 | cm, kg | yes | 2.572 | -1.3% | 2.8e-10 | 7663 |
| Jolt | 17 | 960 | cm, kg | **no** | n/a | n/a | n/a | 297 |
| Jolt | 17 | 3840 | cm, kg | **no** | n/a | n/a | n/a | 1160 |
| Jolt | 17 | 15360 | cm, kg | **no** | n/a | n/a | n/a | 4917 |
| Jolt | 17 | 61440 | cm, kg | yes | 2.569 | -1.4% | 1.2e-7 | 15613 |
| Jolt, bend inertia × 10 | 5 | 960 | cm, kg | yes | 2.469 | -5.2% | 1.3e-12 | 70 |
| Jolt, bend inertia × 10 | 5 | 1920 | cm, kg | yes | 2.468 | -5.2% | 1.7e-12 | 139 |
| Jolt, bend inertia × 10 | 5 | 3840 | cm, kg | yes | 2.466 | -5.3% | 3.3e-10 | 256 |
| Jolt, bend inertia × 10 | 5 | 15360 | cm, kg | yes | 2.446 | -6.1% | 4.7e-10 | 1054 |
| Jolt, bend inertia × 10 | 7 | 960 | cm, kg | yes | 2.527 | -3.0% | 8.6e-14 | 113 |
| Jolt, bend inertia × 10 | 7 | 1920 | cm, kg | yes | 2.527 | -3.0% | 1.2e-11 | 205 |
| Jolt, bend inertia × 10 | 7 | 3840 | cm, kg | yes | 2.526 | -3.0% | 1.2e-11 | 376 |
| Jolt, bend inertia × 10 | 7 | 15360 | cm, kg | yes | 2.503 | -3.9% | 1.3e-10 | 1484 |
| Jolt, bend inertia × 10 | 9 | 960 | cm, kg | **no** | n/a | n/a | n/a | 155 |
| Jolt, bend inertia × 10 | 9 | 1920 | cm, kg | **no** | n/a | n/a | n/a | 343 |
| Jolt, bend inertia × 10 | 9 | 3840 | cm, kg | yes | 2.552 | -2.0% | 3.3e-12 | 559 |
| Jolt, bend inertia × 10 | 9 | 15360 | cm, kg | yes | 2.527 | -3.0% | 2.6e-11 | 2043 |
| Jolt, bend inertia × 10 | 17 | 960 | cm, kg | **no** | n/a | n/a | n/a | 301 |
| Jolt, bend inertia × 10 | 17 | 1920 | cm, kg | **no** | n/a | n/a | n/a | 616 |
| Jolt, bend inertia × 10 | 17 | 3840 | cm, kg | **no** | n/a | n/a | n/a | 1204 |
| Jolt, bend inertia × 10 | 17 | 15360 | cm, kg | yes | 2.576 | -1.1% | 9.3e-11 | 3851 |
| Jolt, bend inertia × 30 | 9 | 960 | cm, kg | **no** | n/a | n/a | n/a | 162 |
| Jolt, bend inertia × 30 | 9 | 1920 | cm, kg | yes | 2.552 | -2.0% | 1.6e-11 | 289 |
| Jolt, bend inertia × 30 | 9 | 3840 | cm, kg | yes | 2.551 | -2.0% | 1.1e-11 | 513 |
| Jolt, bend inertia × 100 | 9 | 960 | cm, kg | **no** | n/a | n/a | n/a | 156 |
| Jolt, bend inertia × 100 | 9 | 1920 | cm, kg | yes | 2.552 | -2.0% | 3.7e-11 | 269 |
| Jolt, bend inertia × 100 | 9 | 3840 | cm, kg | yes | 2.551 | -2.0% | 4.5e-10 | 507 |
| Jolt | 9 | 15360 | m, kg | yes | 2.529 | -2.9% | 1.2e-10 | 1956 |
| Jolt | 9 | 15360 | cm, g | yes | 2.527 | -2.9% | 7.0e-11 | 1940 |
| Rapier | 9 | 960 | cm, kg | **no** | n/a | n/a | n/a | 62 |
| Rapier | 9 | 15360 | cm, kg | **no** | n/a | n/a | n/a | 1057 |
| Rapier | 9 | 61440 | cm, kg | **no** | n/a | n/a | n/a | 3503 |
| Rapier, 32 iterations, contact 10 kHz | 9 | 960 | cm, kg | **no** | n/a | n/a | n/a | 282 |
| Rapier, 32 iterations, contact 10 kHz | 9 | 15360 | cm, kg | **no** | n/a | n/a | n/a | 4654 |
| Rapier, 32 iterations, contact 10 kHz | 9 | 61440 | cm, kg | **no** | n/a | n/a | n/a | 18971 |
| cannon-es | 9 | 15360 | cm, kg | **no** | n/a | n/a | n/a | 1014 |
| cannon-es | 9 | 61440 | cm, kg | **no** | n/a | n/a | n/a | 4396 |

### Rapier FEM soft body (same load and supports)

| Mesh | Substep Hz | Stable | δ (mm) | Error vs theory | Wall ms / sim s |
| --- | --- | --- | --- | --- | --- |
| 135 particles (15×3×3) | 960 | **no** | n/a | n/a | 1102 |
| 135 particles (15×3×3) | 15360 | **no** | n/a | n/a | 64120 |

## 3. Release: bent stick held by three points, one support removed

Kinematic roller presses mid-span down 5 mm between two rollers (lower 0.4 s, hold 0.6 s),
then the +x roller is removed and the stick is tracked for 0.5 s. Joint damping 5% of
critical, restitution 0.3. Stored energy: model = Σ½kθ², theory = 24·EI·δ²/L³.

| Config | Substep Hz | Stable | Held δ (mm) | Stored, model (mJ) | Stored, theory (mJ) | Peak KE (mJ) | Peak KE / stored | Peak speed (m/s) | Peak spin (rad/s) | COM rise (mm) | Wall ms / sim s |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Jolt N=9 | 15360 | yes | 5.016 | 48.44 | 48.00 | 53.29 | 110.0% | 8.35 | 171 | 0.000 | 2024 |
| Jolt N=9, ×10 inertia, default 10 velocity iterations | 3840 | yes | 4.845 | 45.25 | 48.00 | 53.06 | 117.3% | 8.30 | 186 | 0.000 | 600 |
| Jolt N=9, ×10 inertia | 3840 | yes | 4.842 | 45.20 | 48.00 | 45.26 | 100.1% | 7.69 | 147 | 0.000 | 603 |
| Jolt N=7, ×10 inertia | 1920 | yes | 4.843 | 45.64 | 48.00 | 33.93 | 74.3% | 6.64 | 152 | 0.000 | 264 |
| Jolt N=9, ×10 inertia | 15360 | yes | 5.034 | 48.79 | 48.00 | 49.32 | 101.1% | 8.00 | 156 | 0.000 | 2004 |
| Jolt N=17, ×10 inertia | 15360 | yes | 4.968 | 47.00 | 48.00 | 54.54 | 116.1% | 8.44 | 169 | 0.000 | 4169 |

## 4. Static friction holds (no creep over 5 s)

Incline: straight stick resting on a 15° slope, μ = 0.4 (tan 15° = 0.27 < 0.4).
Held bend: the 5 mm three-point bend above (μ = 0.4 at all three contacts), then an axial
pull equal to a fraction of the friction capacity μ·(P + P/2 + P/2), P = 48·EI·δ/L³ = 19.2 N.
Below capacity the stick must not move; above it, it must slip. "Shift on load" is the
elastic give in the first 0.5 s after the pull starts; "creep after" is the drift over the
following window.

| Config | Substep Hz | Test | Pull | Result | Shift on load (mm) | Creep after (mm) | Window |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Jolt N=1 (rigid stick) | 3840 | incline 15° | – | held | – | 0.000 | 5 s |
| Jolt N=9, ×10 inertia | 3840 | incline 15° | – | held | – | 0.000 | 5 s |
| Jolt N=9 | 15360 | incline 15° | – | held | – | 0.000 | 5 s |
| Jolt N=9, ×10 inertia | 3840 | held bend | 7.7 N (0.5× capacity) | held | 0.017 | -0.000 | 5 s |
| Jolt N=9, ×10 inertia | 3840 | held bend | 13.8 N (0.9× capacity) | held | 0.086 | -0.000 | 5 s |
| Jolt N=9, ×10 inertia | 3840 | held bend | 16.9 N (1.1× capacity) | slipped | n/a | n/a | 5 s |
| Jolt N=9, ×10 inertia | 3840 | held bend | 23.0 N (1.5× capacity) | slipped | n/a | n/a | 5 s |
| Jolt N=9 | 15360 | held bend | 7.7 N (0.5× capacity) | held | 0.002 | 0.000 | 5 s |
| Jolt N=9 | 15360 | held bend | 13.8 N (0.9× capacity) | held | 0.013 | 0.000 | 5 s |
| Jolt N=9 | 15360 | held bend | 16.9 N (1.1× capacity) | slipped | n/a | n/a | 5 s |
| Jolt N=9 | 15360 | held bend | 23.0 N (1.5× capacity) | slipped | n/a | n/a | 5 s |

## 5. Time per step: many sticks

Sticks in crossed layers of 5, dropped onto the ground and left to settle (1 s measured
after 0.2 s warm-up). Bend inertia × 10, single-threaded WASM in Node. Rapier rows are
cost only: its contacts do not hold these sticks (section 1b), so its piles are not valid.

| Engine | Sticks | N | Bodies | Substep Hz | Stable | Wall ms / substep | Wall ms / sim s | Real-time factor |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Jolt | 5 | 9 | 45 | 3840 | yes | 0.888 | 3408 | 0.293 |
| Jolt | 20 | 9 | 180 | 3840 | yes | 4.847 | 18614 | 0.054 |
| Jolt | 40 | 9 | 360 | 3840 | yes | 10.760 | 41319 | 0.024 |
| Jolt | 40 | 7 | 280 | 1920 | yes | 9.545 | 18326 | 0.055 |
| Jolt, 10 velocity iterations | 20 | 9 | 180 | 3840 | yes | 4.233 | 16253 | 0.062 |
| Rapier | 5 | 9 | 45 | 3840 | yes | 0.481 | 1846 | 0.542 |
| Rapier | 20 | 9 | 180 | 3840 | yes | 2.510 | 9637 | 0.104 |
| Rapier, 32 iterations | 20 | 9 | 180 | 3840 | yes | 14.384 | 55234 | 0.018 |

## 6. Determinism

The release scenario run twice in fresh worlds in the same process; final segment
positions and rotations compared bit for bit.

| Config | Substep Hz | Result |
| --- | --- | --- |
| Jolt N=9 | 15360 | bit-identical |
| Jolt N=9, ×10 inertia, default 10 velocity iterations | 3840 | bit-identical |
| Jolt N=9, ×10 inertia | 3840 | bit-identical |
| Jolt N=7, ×10 inertia | 1920 | bit-identical |
| Jolt N=9, ×10 inertia | 15360 | bit-identical |
| Jolt N=17, ×10 inertia | 15360 | bit-identical |

## 7. Package size

| Package | File | Kind | Raw (KiB) | gzip (KiB) |
| --- | --- | --- | --- | --- |
| @dimforge/rapier3d-compat@0.21.0 | dist/rapier.mjs | JS with inlined WASM | 4239 | 1607 |
| jolt-physics@1.1.2 | dist/jolt-physics.wasm-compat.js | JS with inlined WASM (default export) | 3160 | 901 |
| jolt-physics@1.1.2 | dist/jolt-physics.wasm.js | JS loader | 947 | 136 |
| jolt-physics@1.1.2 | dist/jolt-physics.wasm.wasm | separate WASM | 1980 | 737 |
| cannon-es@0.20.0 | dist/cannon-es.js | pure JS | 338 | 73 |
