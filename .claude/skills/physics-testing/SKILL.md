---
name: physics-testing
description: How to write deterministic, headless Vitest tests for StickPhysics simulation code - stepping the world, asserting against analytic formulas with tolerances, energy and stability checks, and avoiding flaky physics tests. Use when adding or reviewing tests for sticks, forces, friction, stability, or explosions.
---

# Physics Testing

## Rules

1. **Headless only.** Simulation tests import physics modules only, never Three.js or the DOM. If a test needs a renderer, the code is coupled wrong. Fix the coupling instead of mocking the renderer.
2. **Deterministic stepping.** Never use `requestAnimationFrame` or wall-clock time. Build a world, call `step(dt)` a fixed number of times, then assert. Fix any random seeds.
3. **Initialize WASM once.** If the engine is WASM-based (Rapier, Jolt), initialize it in a shared Vitest setup file or `beforeAll`, not inside each test.
4. **Assert against physics, not against snapshots of positions.** Compare results with the closed-form values in the `stick-physics-domain` skill:
   - three-point-bend deflection vs. `F·L³ / (48·EI)` (tolerance about 10–15%, documented in the test)
   - free-fall time vs. `sqrt(2h/g)`
   - mass vs. `ρ·L·w·t`
5. **Name the tolerance and justify it.** Use `expect(actual).toBeCloseTo(...)`, or a relative-error helper with a named constant like `const BEAM_THEORY_TOLERANCE = 0.15 // segmented approximation`. Never widen a tolerance just to get a test passing. If it fails, investigate the cause.
6. **Stability tests run long enough.** A "stays stable" test must simulate at least 5 s of sim time and check that both total kinetic energy and maximum displacement from the settled pose stay below thresholds.
7. **Explosion tests check outcomes, not exact trajectories.** For example: after the trigger, every stick moved more than X; peak kinetic energy is at most the stored elastic energy; after N seconds, every stick is resting on the ground.

## Helpers worth creating (in `src/sim/testing/` or similar)

- `stepFor(world, seconds, dt)`: steps a fixed number of times.
- `totalKineticEnergy(world)`, `storedElasticEnergy(stick)`. Sum over bodies still in the world
  (`isInWorld`, `src/sim/ground.ts`): a body that fell off the ground (#83) keeps speeding up.
- `relativeError(actual, expected)`
- `buildThreePointBend(def, load)`, `buildPreset(name)`: reusable fixtures.

## Performance tests

Keep benchmarks (`vitest bench`) separate from the `npm run verify` gate. Benchmarks report numbers; they must not fail CI because of machine speed.

## E2E (Playwright)

Use E2E tests only for UI flows: loading a preset, clicking to release a press point, operating the controls. Assert on visible UI state or on simulation state exposed through a test hook (e.g. `window.__stickPhysics`). Never assert on canvas pixels.

Several agents may run e2e on one machine at once. Each local run picks a free port, builds into its own `.e2e-dist/<port>-<pid>/` and starts its own `vite preview` of it, so runs in different worktrees (#45) or in the same checkout (#53) never share a server or a build. `e2e/support/global-setup.ts` fails the run if the served build id does not match the `index.html` the run built (with `E2E_REUSE_SERVER=1`, nothing is built and it checks `dist/index.html`). Do not hard-code `localhost:4173` in specs; use relative URLs against `baseURL`. Concurrent suites share the CPU, so keep the worker cap in mind (#39) and pass `--workers=N` when running more than one.
