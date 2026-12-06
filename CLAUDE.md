# StickPhysics

A browser-based simulator for popsicle stick "bombs": sticks bent against each other, held in
place by friction, that explode when released. See the GitHub issues for the roadmap; stories are
labeled `story` and the tasks that implement them are their sub-issues.

## Stack (planned; confirm against package.json once scaffolding lands)

- TypeScript + Vite, rendering with Three.js
- Physics engine chosen in the spike issue (see `docs/adr/`) — do not add a second engine
- Vitest for unit/physics tests, Playwright for end-to-end tests
- GitHub Actions CI, deployed to GitHub Pages

## Commands

- `npm run verify` — the single gate: typecheck, lint, format check, unit tests, build.
  It must pass before any PR is opened. (Defined by the scaffolding issue; if it does not exist
  yet, that issue is the first one to implement.)
- `npm run dev` — local dev server
- `npm run bake:settled` — regenerates the shipped settled woven bomb states
  (`src/sim/settled-states.data.ts`, ADR 007). Run it after any change to the physics; until then
  `settled-states.test.ts` fails.
- `npm run bench:settle` — settle time and idle motion for every preset and builder fixture under
  candidate contact/damping settings (ADR 001's #132 amendment). Outside `verify`; run it before
  changing Baumgarte, damping ratios or solver iterations.
- `npm run test:e2e` — Playwright tests. Each local run builds into its own gitignored
  `.e2e-dist/<port>-<pid>/` and serves it on a free port, so parallel worktrees never share a
  server (#45) and two runs in one checkout never rebuild each other's files (#53); `dist/` is
  left alone. CI builds into and serves `dist/`. `E2E_PORT` pins the port; reusing a running
  `npm run preview` (which serves `dist/`) needs `E2E_REUSE_SERVER=1` plus its `E2E_PORT`. The
  run fails if the served page's build id (`<meta name="stickphysics-build">`) differs from the
  `index.html` it built (with reuse: `dist/index.html`).

## Working on issues

- Use the `workflow:implement-feature` skill for every issue. Plans go in `docs/plans/`,
  specs in `docs/specs/`, ADRs in `docs/adr/` (use `architecture:adr-writing`).
- One issue per branch and PR. Branch names: `feat/<issue>-<slug>` or `fix/<issue>-<slug>`.
  PR titles use Conventional Commits; PR bodies say `Closes #<issue>`.
- **Out-of-scope work you discover gets a new GitHub issue** (labels `task` plus `physics`/`ui`
  as appropriate, linked to the relevant story) — do not expand the current PR to cover it.
- Respect dependencies noted in issues. If a prerequisite is not merged, stop and say so.

## Project conventions

- Real-world units (mm, kg/m³, GPa, N) live only in the stick definition / UI layer.
  The simulation uses one documented internal unit scale; convert at the boundary.
- Physics code must be runnable headless (no DOM, no Three.js) so Vitest can test it.
  Rendering reads simulation state; it never owns it.
- Fixed physics timestep, independent of frame rate. Tests step the world deterministically.
- See the `stick-physics-domain` and `physics-testing` project skills before touching
  simulation code or its tests.
