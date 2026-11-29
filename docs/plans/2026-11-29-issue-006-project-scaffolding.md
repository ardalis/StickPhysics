# Plan: Issue #6 — Project scaffolding

Issue: https://github.com/ardalis/StickPhysics/issues/6
Branch: `feat/6-project-scaffolding`

## Decisions and assumptions

- **Vanilla TypeScript + Three.js, no React.** Nothing in the roadmap needs a component
  framework yet; the UI is one canvas plus a few controls. No ADR needed, since this is the
  default suggested in CLAUDE.md.
- **No physics engine yet.** Spike #5 is still open. `src/sim/` is created as an empty,
  headless seam (no DOM or Three.js imports). Adding the engine is tracked in a new follow-up
  issue rather than in this PR.
- `npm run verify` = typecheck → ESLint (flat config) → Prettier check → Vitest → Vite build.
  CI runs exactly this command.
- Vite `base` is `/StickPhysics/` for GitHub Pages; the dev server and Playwright use the same
  base so the e2e test exercises the real path.
- Line endings normalized to LF via `.gitattributes` (dev machine is Windows).

## Phase 1 — Project skeleton

- [x] `package.json` with scripts: `dev`, `build`, `preview`, `typecheck`, `lint`,
      `format`, `format:check`, `test`, `test:e2e`, `verify`
- [x] TypeScript (`strict`), Vite config with `base: '/StickPhysics/'`
- [x] `index.html` + `src/main.ts` rendering a minimal Three.js scene into a canvas
- [x] `src/render/` (Three.js) and `src/sim/` (headless seam) folders
- [x] `.gitattributes` (LF), `.editorconfig`, `.prettierrc`, `.prettierignore`

## Phase 2 — Quality tooling

- [x] ESLint flat config with typescript-eslint and Prettier compatibility
- [x] Prettier
- [x] Vitest (node environment) with a unit test for the sim seam
- [x] Playwright config (webServer = `vite preview` of the production build) and a smoke test

## Phase 3 — CI/CD

- [x] `.github/workflows/ci.yml`: on PR and push to main, `npm ci && npm run verify`; separate
      `e2e` job running Playwright with browser install
- [x] `.github/workflows/deploy.yml`: on push to main, build and deploy with
      `actions/upload-pages-artifact` + `actions/deploy-pages`
- [x] Try enabling Pages via `gh api -X POST repos/ardalis/StickPhysics/pages -f build_type=workflow` (succeeded: build_type=workflow)

## Phase 4 — Docs

- [x] README with prerequisites, setup, commands, project layout, deploy notes
- [x] Follow-up issue for adding the physics engine after #5 (#19, sub-issue of #2)

## Automated tests

- Unit (Vitest, `src/**/*.test.ts`): the `src/sim` seam exposes a headless module that can be
  imported in the Node test environment (no DOM). ESLint `no-restricted-imports` forbids
  `three` and DOM-coupled imports under `src/sim/`, enforcing the headless rule statically.
  The unit scale is NOT defined here; it belongs to the #5 ADR.
- E2E (Playwright, `e2e/`): page loads at `/StickPhysics/`, has the expected title, and a
  `<canvas>` is visible.

## Phase 5 — Independent review

- [x] Separate agent (fresh context) reviews the full diff against issue #6: correctness,
      missed requirements, test gaps, security, performance, accessibility
- [x] Address all significant findings (record skipped ones below)

## Phase 6 — Final verification

- [x] `npm run verify` passes
- [x] `npm run test:e2e` passes

## Review notes

An independent review agent found no blockers. All findings were addressed:

1. **Deploy token scope (security):** `pages: write` / `id-token: write` moved from the workflow
   level to the `deploy` job only, so the `build` job (which runs `npm ci` install scripts)
   cannot mint a Pages token.
2. **Headless boundary for `src/sim` was only partly enforced:** added `tsconfig.sim.json`
   (lib `ES2022`, no DOM or Node types) run by `npm run typecheck`, excluded `src/sim` from the
   main tsconfig, and gave `src/sim` ES globals only in ESLint. Checked with a probe file:
   `self`, `navigator`, and `process` are now type errors.
3. **No message when WebGL is unavailable:** `main.ts` now replaces the canvas with a visible
   `role="alert"` message if renderer creation throws. Kept here because it is a few lines and
   part of "the page loads".
4. **CI:** pushes to `main` are no longer cancelled by later pushes, and the Playwright browser
   cache is keyed on the installed Playwright version instead of the whole lockfile.
