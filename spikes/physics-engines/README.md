# Physics engine spike (issue #5)

Throwaway, headless Node experiments that informed
[ADR 001](../../docs/adr/adr-001-jolt-segmented-stick-bending.md). They are kept for reference
and for re-running if an engine is upgraded. **This is not app code:** it is a separate npm
package with its own dependencies. The app's Vite build and Vitest run never include it. The
root `npm run verify` lints and format-checks these files but does not type-check or run them.

## Run

Requires Node 22.18+ (it runs the TypeScript directly with Node's type stripping).

```sh
cd spikes/physics-engines
npm ci
npm run start:quick   # ~20 s, reduced matrix, writes results/results-quick.md
npm start             # full matrix (several minutes), writes results/results.md
npm run typecheck     # uses the root TypeScript install
```

`results/results.md` is the run that the ADR quotes. Timings depend on the machine.

## What is measured

The stick is a standard craft stick (114 × 10 × 2 mm, birch, E = 12 GPa, EI = 0.080 N·m²) split
into N rigid boxes joined by hinges about the thin axis. Each hinge holds an angular spring
`k = EI/ℓ` (ℓ = segment length). Every scenario builds a fresh world and steps it a fixed number
of times. Nothing depends on wall-clock time except the timing columns.

| Section | Scenario                   | Question                                                       |
| ------- | -------------------------- | -------------------------------------------------------------- |
| 1       | `jointStiffness`           | Does one spring joint have the stiffness it was given?         |
| 1b      | `restOnRollers`            | Do contacts hold a light stick on small supports?              |
| 2       | `threePointBend`           | Deflection under a 10 N center load vs. `F·L³/(48·EI)`         |
| 2       | `femThreePointBend`        | Same, with Rapier's FEM soft body instead of segments          |
| 3       | `release`                  | Bent stick held by three points; remove one support; energy    |
| 4       | `inclineCreep`             | Resting stick on a 15° incline (μ = 0.4): creep over 5 s       |
| 4       | `heldBendCreep`            | Bent stick pulled along its axis below/above friction capacity |
| 5       | `pile`                     | Time per step with 45–360 segment bodies in contact            |
| 6       | `release` twice            | Bit-identical replay                                           |
| 7       | file sizes in node_modules | Bundle cost                                                    |

## Layout

```text
src/model.ts            Stick constants, beam formulas, unit scales (SI ↔ sim units)
src/engine.ts           Minimal engine-agnostic adapter interface + quaternion helpers
src/engines/rapier.ts   @dimforge/rapier3d-compat: revolute impulse joints + position motor
src/engines/jolt.ts     jolt-physics: hinge constraints + StiffnessAndDamping motor spring
src/engines/cannon.ts   cannon-es: hinges + explicit spring torques (no joint springs exist)
src/engines/rapier-fem.ts  Rapier FEM soft-body stick
src/scenarios.ts        The experiments
src/run.ts              Runs everything and prints markdown tables
```

Engine-specific tuning lives in the adapters and is commented there (for example, Jolt's length
tolerances scaled to a 1 cm object, and its velocity clamps raised).
