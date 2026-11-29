# Plan: Issue #5 — Spike: choose a 3D physics library and a stick-bending approach

Issue: https://github.com/ardalis/StickPhysics/issues/5
Branch: `feat/5-physics-spike`

## Decisions and assumptions

- **Measure, don't decide on paper.** Rapier and Jolt are installed and run headless in Node,
  plus cannon-es as a pure-JS baseline. Ammo.js is evaluated on paper only (unmaintained npm
  package, `0.0.10`; Bullet's soft bodies are not a fit for a stiff, thin rod).
- Rapier 0.21 turned out to ship FEM soft bodies. One FEM variant is measured too, so the ADR
  can compare a segmented chain against a real continuum model.
- Experiments live in `spikes/physics-engines/`, a separate private npm package with its own
  `package.json` and lockfile. The root app does **not** gain a physics dependency (that is
  #19). The root Vite build only bundles `index.html` → `src/`, and Vitest only includes
  `src/**/*.test.ts`, so the spike is excluded from the production build and test run.
- The spike scripts are TypeScript run directly by Node 22.18+ type stripping
  (`node src/run.ts`), so they need no build step. They are linted and formatted by the root
  `npm run verify` like any other file, with Node globals enabled for `spikes/**`. They are not
  type-checked by the root `tsc` (they import packages that only the spike package installs).
- The "throwaway prototype" deliverable (one bent stick held by three points that springs free
  when one is removed) is the headless release experiment, not a rendered page. Rendering is
  #7/#9.
- The engine is **not** wired into `src/sim` or the app (that is #19).

## Phase 1 — Experiment harness

- [x] `spikes/physics-engines/package.json` with Rapier (`@dimforge/rapier3d-compat`; the
      `-deterministic-compat` build was dropped as unused), `jolt-physics`, and `cannon-es`
- [x] Shared stick model (standard stick, birch) in SI, with one unit-scale object that converts
      length, mass, force, and torque into sim units
- [x] Engine adapter interface: boxes, capsules, fixed/kinematic/dynamic bodies, hinge with an
      angular spring, constant forces, remove body, step, read state
- [x] Adapters for Rapier, Jolt, and cannon-es (explicit spring torques, since cannon-es has
      no implicit joint springs)

## Phase 2 — Experiments (one runner, `npm start`, prints markdown tables)

- [x] Three-point bend (force-controlled): span 100 mm, center load F; measured deflection vs.
      `F·L³/(48·EI)`, across N segments, timestep, and substeps
- [x] Stiff-joint behavior: does the chain settle, stay stable, or blow up at each timestep;
      residual kinetic energy after settling
- [x] Release (displacement-controlled bend held by three points; remove one support): the
      stick launches; peak KE vs. stored elastic energy
- [x] Static friction: a resting segmented stick on a 15° incline with μs = 0.4
      (tan 15° = 0.27 < 0.4): creep over 5 s
- [x] Time per step: one stick and a many-stick pile (≥ 300 bodies)
- [x] Added during the spike: one-joint stiffness check, resting-contact check, and a bend
      inertia scaling option, after the first runs showed every engine failing at 1/240 s
- [x] Determinism: same scenario twice → bitwise identical state
- [x] Bundle size of each package (measured from `node_modules`)
- [x] Rapier FEM soft-body variant of the three-point bend
- [x] Static friction measured on a held bend (the stick-bomb case), not only an incline

## Phase 3 — ADR and docs

- [x] `docs/adr/README.md` index and `docs/adr/adr-001-…md` (via `architecture:adr-writing`):
      chosen engine, bending model and joint type, internal unit scale, timestep and substeps,
      with the measured numbers
- [x] `spikes/physics-engines/README.md`: how to run, what each experiment measures
- [x] Root README/CLAUDE.md pointers where useful (`spikes/` is not app code)
- [x] Comment on #19, #8, #9 with specifics that change their scope

## Automated test requirements

- This is a research spike; no production code changes, so there are no new Vitest tests in
  `src/`. The experiments themselves are the measurement and are reproducible via
  `cd spikes/physics-engines && npm ci && npm start`.
- Tests that encode the ADR's tolerances (three-point bend within 10–15%, free fall, no-creep)
  belong to #19 / #9 once the engine is wired into `src/sim`. The plan for those is written in
  the comments on those issues.
- `npm run verify` must stay green with the `spikes/` folder present (lint + format cover it).

## Phase 4 — Independent review

- [x] Separate agent (fresh context) reviews the full diff against issue #5: correctness of the
      experiments and physics, whether the ADR's claims match the measured numbers, missed
      requirements, security, performance, accessibility (n/a: no UI)
- [x] Address all significant findings (or record why not, below)

## Phase 5 — Verification and PR

- [x] `npm run verify` passes
- [ ] Push branch, open PR `docs: choose Rapier ... (spike #5)` with `Closes #5`

## Review findings not addressed

The review found no bug that invalidated a reported deflection, energy, or friction number. Fixed:
`npm run verify` failing on the generated `results.md` (now in `.prettierignore`). Rapier given a
tuned configuration (32 iterations, contact frequency 10 kHz) in the joint, contact, bend, and pile
tables, with the ADR reworded accordingly. ADR claims that overstated the evidence (energy ≤ 100%,
residual KE, per-body cost, "Rapier about the same cost", inertia × 30/100) corrected to the
regenerated results. Joint test now runs without gravity. Friction threshold now measured at
0.9× and 1.1× capacity. Jolt body damping set to 0 for parity. Jolt adapter WASM temporaries
destroyed. `results/results.md` committed. Plan and README drift fixed. Jolt's friction combine
rule and the slop floor recorded.

Not changed, by choice:

- Joint damping still uses I_eff without the parallel-axis term. Documented in the ADR and in
  the #8 comment as "true ζ ≈ half the nominal value". Changing it would not affect any static
  result, and damping is tuned by behavior in #9.
- Rapier's `AccelerationBased` motor with rescaled stiffness was not explored. Recorded in the
  ADR. Rapier's contact failure under load is the deciding reason and is independent of the
  motor model.
