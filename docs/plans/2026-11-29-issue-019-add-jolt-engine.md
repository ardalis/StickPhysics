# Plan: Issue #19 — Add the physics engine chosen in the spike (Jolt)

Issue: https://github.com/ardalis/StickPhysics/issues/19
Branch: `feat/19-add-jolt-engine`
Decision record: [ADR 001](../adr/adr-001-jolt-segmented-stick-bending.md) and the
[owner's comment on #19](https://github.com/ardalis/StickPhysics/issues/19#issuecomment-7264239345).

## Decisions and assumptions

- **Engine:** `jolt-physics@1.1.2` (the version the spike measured), pinned exactly. Single-threaded
  only; the multithreaded builds need COOP/COEP headers that GitHub Pages cannot send.
- **Build flavour: `jolt-physics/wasm`** (separate `.wasm` file) rather than the default
  `wasm-compat` (WASM inlined as base64 in the JS). It is ~0.1 MiB smaller gzipped, the browser
  can compile it with `instantiateStreaming`, and it caches separately from app code. The `.wasm`
  URL is resolved by Vite (`?url` import in `src/main.ts`) and handed to Emscripten's
  `locateFile`, so it gets a hashed name under `/StickPhysics/assets/`. `src/sim` itself never
  uses Vite-specific imports: in Node (Vitest), Emscripten reads the `.wasm` next to its JS.
- **The app loads Jolt now, lazily** (dynamic `import()` after the placeholder scene renders),
  and exposes the result on a test hook `window.__stickPhysics.physics` (`'loading' | 'ready' |
'error'`). That is the only way to prove in e2e that the `.wasm` resolves under
  `/StickPhysics/`. No world is created in the app yet: the physics loop is #7.
- **Unit scale:** 1 sim length unit = 1 cm, mass kg, time s (ADR 001 §3). One module,
  `src/sim/units.ts`, converts SI ↔ sim. Millimetre and GPa values stay in the stick
  definition (#8), which converts to SI and then calls this module.
- **Step loop:** `PhysicsWorld.step()` advances one fixed frame of 1/240 s as 16 separate
  `JoltInterface.Step(1/3840, 1)` calls. Frame and substep counts are configurable for the
  large-scene fallback (ADR: N = 7 with 8 substeps), with the ADR values as defaults.
- **Physics settings** (ADR 001 §4) applied in the world constructor; per-body defaults
  (`mMaxLinearVelocity = 1e4`, `mMaxAngularVelocity = 1e4`, zero damping, sleeping off) applied
  by one exported helper so the segmented stick (#9) can reuse it on its own creation settings.
- **Sleeping off** for the world and every body (ADR Open Issues: sleeping is decided in #13).
- **Seams, not features:** no stick definition (#8), no segmented stick/hinges/group filter
  (#9), no scene or render loop (#7). The world exposes the Jolt `PhysicsSystem` and
  `BodyInterface` so #9 can add constraints without changing the wrapper.
- **Vitest setup:** `src/sim/testing/setup-jolt.ts` (in `test.setupFiles`) awaits `loadJolt()`.
  Vitest isolates modules per test file, so the WASM is instantiated once per test file (not per
  test); `loadJolt()` is memoized within a module graph.

## Phase 1 — Dependency and build

- [x] `npm install --save-exact jolt-physics@1.1.2`
- [x] `src/sim/jolt.ts`: memoized `loadJolt({ wasmUrl? })`, `getJolt()`, `JoltModule` type
- [x] `src/main.ts`: lazy-load Jolt with the Vite-resolved `.wasm` URL; set the test hook
- [x] `vite build` emits the `.wasm` under `dist/assets/` and the JS references
      `/StickPhysics/assets/...`; record bundle sizes (below)

## Phase 2 — Headless sim foundation (`src/sim/`)

- [x] `units.ts`: SI ↔ sim conversions (length, velocity, acceleration, mass, force, torque /
      energy / angular stiffness, linear stiffness, density, inertia), `GRAVITY_SIM`
- [x] `jolt-memory.ts`: `withTemps` scope that destroys every Jolt temporary it created (also
      on throw), and readers that copy Jolt `Vec3`/`RVec3`/`Quat` into plain objects
- [x] `math.ts`: plain `Vec3`/`Quat` value types (no Jolt, no Three.js)
- [x] `world.ts`: `PhysicsWorld` with object layers (static/moving), the ADR physics settings,
      gravity in sim units, fixed-substep `step()`, sim time/frame counter, `addBox`,
      `removeBody` (RemoveBody + DestroyBody), `applyBodyDefaults`, `dispose()`
- [x] `index.ts` re-exports the public API and documents the rules
- [x] `testing/setup-jolt.ts` (Vitest `setupFiles`) and `testing/helpers.ts`
      (`relativeError`, `stepFor`)

## Automated tests

- Unit (Vitest, headless, `src/sim/**/*.test.ts`):
  - `units.test.ts`: gravity is 981 cm/s²; 1 N = 100 force units; 1 N·m = 1e4 torque units;
    every conversion round-trips; density/inertia scale correctly.
  - `jolt-memory.test.ts`: `withTemps` destroys every kept temporary, also when the callback
    throws; readers return plain copies.
  - `world.test.ts`:
    - the ADR physics settings and gravity are applied;
    - `step()` advances time by exactly one frame and performs 16 substeps;
    - **free fall**: a body dropped from h = 10 cm reaches the drop height at
      `t = sqrt(2h/g)` (≈ 0.1428 s) within a named tolerance, and its height at 0.1 s
      matches `½gt²`;
    - a body falling for 1 s reaches 981 cm/s (not clipped by Jolt's 500 cm/s default);
    - a box dropped on a static floor comes to rest on it (layers and contacts work);
    - two fresh worlds give bit-identical results (determinism within a build);
    - `removeBody` removes and destroys the body.
  - `index.test.ts` (existing): the module still imports in a DOM-less environment.
- E2E (Playwright): smoke test also waits for `window.__stickPhysics.physics === 'ready'` and
  checks that the `.wasm` was served from under `/StickPhysics/` with HTTP 200.

## Phase 3 — Docs

- [x] README: physics engine and `src/sim` layout
- [x] Comment on #7/#8/#9 if this changes what they should do

## Phase 4 — Independent review

- [x] Separate agent (fresh context) reviews the full diff against #19 and ADR 001:
      correctness, memory leaks, missed requirements, test gaps, security, performance,
      accessibility
- [x] Address all significant findings (record skipped ones below)
  - Fixed: dynamic boxes without `mass` would get Jolt's default density, read as
    1000 kg/cm³ in sim units (10⁶× too heavy). `BoxSpec` now requires `mass` for dynamic
    boxes (type and runtime check), with tests.
  - Fixed: `addBodyFromSettings` throws a clear error when Jolt returns a null body.
  - Fixed: `createJoltInterface` destroys the layer filters if setup fails before the
    `JoltInterface` takes ownership.
  - Fixed: the free-fall tolerance comment now justifies both the time and distance tests.
  - Fixed: the `withTemps` doc says async callbacks are detected, not prevented.

## Phase 5 — Verification

- [x] `npm run verify` passes
- [x] `npm run test:e2e` passes
- [x] PR opened with `Closes #19` and the bundle-size impact

## Bundle size

`vite build`, `main` (265b352/81ee960) vs. this branch:

| Asset                              | `main`                | This branch            | Loaded                     |
| ---------------------------------- | --------------------- | ---------------------- | -------------------------- |
| `index-*.js` (app + Three.js)      | 535.26 kB / 132.42 gz | 537.42 kB / 133.43 gz  | at startup                 |
| `sim-*.js` (Jolt glue + `src/sim`) | –                     | 936.76 kB / 135.81 gz  | lazily, after first render |
| `jolt-physics.wasm-*.wasm`         | –                     | 2027.83 kB / 762.95 gz | lazily                     |
| `__vite-browser-external-*.js`     | –                     | 0.09 kB / 0.10 gz      | never (Node-only branch)   |

Startup JS grows by ~1 kB gzip (Vite's preload helper and the loader). The engine adds
~899 kB gzip, downloaded after the scene renders. Build warnings: Vite reports that
`node:module` is externalized for the browser; that import sits behind Emscripten's Node-only
branch and never runs in the browser. `chunkSizeWarningLimit` is raised from 700 to 1000 kB
for the Jolt glue chunk.

## Review findings not addressed

- **The `Set` iterator in `step()`** allocates a small iterator per substep (3840/s).
  Negligible next to a Jolt step; revisit in #17 if profiling shows it.
- **The `.wasm` downloads at startup though nothing uses it yet.** This is deliberate, so e2e
  proves the asset resolves under `/StickPhysics/`, and it starts after first render. #7 may
  defer it further (e.g. on idle) once it owns the loop.
