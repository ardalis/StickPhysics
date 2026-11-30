---
name: stick-physics-domain
description: Domain reference for StickPhysics - popsicle stick dimensions, birch wood material constants, beam-bending formulas, friction values, unit scaling, and how stick bombs hold and release tension. Use before writing or reviewing any stick definition, physics, stability, or explosion code, or when choosing default values or test tolerances.
---

# Stick Physics Domain Reference

## Stick sizes (craft / popsicle sticks)

| Preset   | Length | Width | Thickness | End shape            |
|----------|--------|-------|-----------|----------------------|
| standard | 114 mm | 10 mm | 2.0 mm    | rounded, r = width/2 |
| jumbo    | 150 mm | 18 mm | 1.8 mm    | rounded, r = width/2 |
| mini     | 65 mm  | 6 mm  | 1.5 mm    | rounded, r = width/2 |

Real sticks vary by ±5%; use the table values as defaults.

## Material: birch, along the grain

| Property                    | Default    | Plausible range |
|-----------------------------|------------|-----------------|
| Density ρ                   | 650 kg/m³  | 600–700         |
| Young's modulus E           | 12 GPa     | 10–14           |
| Modulus of rupture (strength) | 100 MPa  | 80–120          |
| Restitution                 | 0.3        | 0.2–0.5         |

- Mass of a standard stick ≈ ρ·L·w·t ≈ 1.5 g.
- A stick bends easily about its **thin** axis (the one through its thickness) and is about 25× stiffer across its width. Only bending about the thin axis matters here; treat twisting as secondary. The sim locks twist (hinge joints, ADR 001) except in weaves and for the builder's bent sticks, which use twisting joints (ADR 004); a straight stick stays on hinges even where it crosses a weave. ADR 005 keeps hinges as the default, and a stick with fewer than 5 segments always gets hinges (`MIN_TWIST_SEGMENT_COUNT`, #86): on twisting joints, stiff three-segment sticks lost most of their energy when released.

## Bending formulas (Euler–Bernoulli)

- Second moment of area, thin axis: `I = w·t³ / 12` (standard stick: 6.67e-12 m⁴)
- Bending stiffness: `EI` (standard stick: ≈ 0.08 N·m²)
- Three-point bend, span `L`, center load `F`: deflection `δ = F·L³ / (48·EI)`
- Cantilever, tip load: `δ = F·L³ / (3·EI)`
- Max bending stress: `σ = M·c / I`, where `c = t/2`. The stick snaps when σ exceeds the modulus of rupture.
- Stored elastic energy: `U = ∫ M² / (2·EI) ds`. For a uniform curvature κ, `U = EI·κ²·L / 2`.

### Segmented-stick mapping

For N rigid segments of length `ℓ = L/N` connected by angular springs, give each joint a bending stiffness of `k = EI / ℓ` (N·m/rad). Check the result against the three-point-bend formula. Use N ≥ 8 for visibly smooth bending.

Unlike a continuous beam, the chain is not neutral along its length: how much energy a bend stores depends on where its loads fall between joints, so it is pushed along its length towards less stored energy (off centre, in the three-point bend). In the three-point bend, friction holds it if μ ≳ 0.3·θ_c, with θ_c the centred bend's largest joint angle in radians: 0.018–0.027 for the presets at their default tunings, up to 0.037 at rupture strain. Below that, the model slips where a real stick would hold. Weaves were not measured against this rule (#70, ADR 001).

## Friction

| Pair                       | Static μs | Kinetic μk |
|----------------------------|-----------|------------|
| wood on wood (dry)         | 0.40      | 0.30       |
| wood on table (laminate)   | 0.35      | 0.25       |
| wood on carpet             | 0.60      | 0.50       |

A contact holds while `|F_tangential| ≤ μs·F_normal`. Stick bombs work because a bent stick presses hard on its neighbors (large normal force), so friction can hold them in place.

## How a stick bomb works

- Each stick is woven over-under-over through its neighbors and bent into an S or C shape. Those neighbors are the only thing holding it bent.
- Equilibrium: every contact is inside its friction cone, and the total kinetic energy settles to roughly 0.
- In the sim, a woven stick's crossings should each fit on one segment: a crossing over a joint can split into slivers at the friction limit that never stop chattering (the jumbo bomb did; some other wide sticks hold anyway). So `buildWeave` weaves a stick on fewer segments when a stick crossing it is wider than its segments (`wovenSegmentCount`, #99, ADR 004): jumbo sticks on 7 instead of 9.
- Explosion: once one contact slips (lower friction, or a poke), that stick straightens and releases its neighbors, which straighten in turn. The cascade takes only milliseconds of simulated time, so slow-motion playback matters.

## Units and simulation scale

- Store real-world values (mm, g, GPa) only in `StickDefinition` and the UI.
- At mm scale, physics engines tend to tunnel and jitter. Prefer an internal scale of 1 sim unit = 1 cm, or simulate in SI meters with small timesteps and many substeps. Document whichever choice is made in the ADR, and use one shared conversion module.
- Stiff springs need a small timestep. Start at 1/240 s with 4+ substeps and tune from there, measuring the effect.

## Sanity checks for reviews

- Gravity is 9.81 m/s² in sim units.
- A stick dropped flat from 10 cm lands in about 0.14 s.
- Three-point-bend deflection matches the formula within the tolerance set in tests.
- A released bent stick conserves energy within damping limits: kinetic + potential after release ≤ stored elastic energy before.
