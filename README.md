# StickPhysics

A browser-based simulator for popsicle stick "bombs": sticks bent against each other, held in
place by friction, that explode when released.

Live site (after the first deploy from `main`): <https://ardalis.github.io/StickPhysics/>

## Stack

- [Vite](https://vite.dev/) + TypeScript (strict), no UI framework
- [Three.js](https://threejs.org/) for rendering
- Physics engine: [Jolt Physics](https://github.com/jrouwe/JoltPhysics.js) (`jolt-physics`,
  single-threaded WASM build), chosen in [ADR 001](docs/adr/adr-001-jolt-segmented-stick-bending.md).
  The app loads it lazily; the `.wasm` is emitted as a hashed asset under `/StickPhysics/assets/`.
- [Vitest](https://vitest.dev/) for unit and physics tests, [Playwright](https://playwright.dev/)
  for end-to-end tests
- ESLint (flat config) and Prettier
- GitHub Actions for CI and deployment to GitHub Pages

## Getting started

Prerequisites: Node.js 24 (see `.nvmrc`; CI uses the same version) and npm. Physics results can differ in the last bits between Node versions, so match CI when a physics test behaves differently locally.

```sh
npm install
npm run dev
```

Then open the URL Vite prints (by default <http://localhost:5173/StickPhysics/>). The app is
served under `/StickPhysics/` locally too, matching GitHub Pages.

## Commands

| Command                | What it does                                                          |
| ---------------------- | --------------------------------------------------------------------- |
| `npm run dev`          | Start the Vite dev server with hot reload                             |
| `npm run verify`       | **The gate:** typecheck, lint, format check, unit tests, and build    |
| `npm run test`         | Run Vitest unit tests once (`npm run test:watch` to watch)            |
| `npm run test:e2e`     | Build, serve the production bundle, and run Playwright tests          |
| `npm run lint`         | Run ESLint                                                            |
| `npm run format`       | Format all files with Prettier (`npm run format:check` to only check) |
| `npm run typecheck`    | Type-check with `tsc`                                                 |
| `npm run build`        | Production build into `dist/`                                         |
| `npm run preview`      | Serve the production build locally                                    |
| `npm run bench`        | Run the performance benchmarks (not part of `verify`)                 |
| `npm run bench:settle` | Settle time and idle motion per scene under candidate settings (#132) |

`npm run verify` must pass before opening a pull request; CI runs the same command.

Before running the end-to-end tests for the first time, install the Playwright browser:

```sh
npx playwright install chromium
```

## Project layout

```text
src/
  main.ts         App entry point: finds the canvas, starts rendering, loads physics
  physics-loader.ts  Loads Jolt in the browser with the Vite-resolved .wasm URL
  render/         Three.js rendering. Reads simulation state; never owns it
  sim/            Headless simulation (no DOM, no Three.js), tested with Vitest
    jolt.ts         loadJolt(): instantiates the Jolt WASM module once
    world.ts        PhysicsWorld: ADR 001 settings, fixed 1/240 s frame × 16 substeps
    units.ts        The only SI <-> sim conversion (1 sim unit = 1 cm, kg, s)
    jolt-memory.ts  withTemps() and readers for Jolt's Vec3/RVec3/Quat temporaries
    testing/        Vitest setup (loads Jolt) and shared physics-test helpers
e2e/              Playwright end-to-end tests
docs/
  plans/          Implementation plans, one per issue
  adr/            Architecture decision records
spikes/           Throwaway experiments with their own package.json; not part of the app build
.github/workflows CI (verify + e2e) and GitHub Pages deployment
```

Simulation code uses internal units of 1 cm, kg and s (gravity is 981). Convert real-world
values to SI at the stick-definition/UI boundary, then through `src/sim/units.ts`. Every Jolt
`Vec3`/`RVec3`/`Quat` you create must be destroyed: build one-off temporaries in `withTemps`,
and reuse per-substep temporaries with `.Set(...)`.

ESLint enforces that `src/sim/` does not import Three.js or rendering code and does not touch
`window`, `document`, or `requestAnimationFrame`.

## Line endings

The repository stores text files with LF line endings (see `.gitattributes`), and Prettier
checks for LF. If you cloned before `.gitattributes` existed and Prettier reports every file,
refresh your working tree:

```sh
git rm --cached -r -q . && git reset --hard
```

## Deployment

Every push to `main` runs `.github/workflows/deploy.yml`, which builds the site and publishes
`dist/` to GitHub Pages with `actions/deploy-pages`. Pages must be set to deploy from
**GitHub Actions** (Settings → Pages → Build and deployment → Source).

## Contributing

Work is tracked in GitHub issues: stories are labeled `story`, and the tasks that implement them
are their sub-issues. Use one branch and one PR per issue (`feat/<issue>-<slug>` or
`fix/<issue>-<slug>`), with a Conventional Commits PR title and `Closes #<issue>` in the body.
