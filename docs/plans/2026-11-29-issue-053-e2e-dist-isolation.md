# Issue #53: two e2e runs in the same checkout share dist/ and can rebuild it under each other

Issue: https://github.com/ardalis/StickPhysics/issues/53 (part of story #2, test infrastructure;
found in the review of #45)

## Problem

Since #45 every local `npm run test:e2e` gets its own port and its own `vite preview`, but both
build into and serve the checkout's single `dist/`. A second run in the same checkout (VS Code's
Playwright extension plus a terminal, or two agents in one worktree) empties and rewrites `dist`
under the first run's live server, after the first run's build-id check has passed. Result:
flaky 404s and missing assets.

## Decisions

- **Support it** rather than documenting "one run per checkout": the fix is small and agents
  cannot easily know whether another run is live in the same checkout.
- **Per-run output directory.** Locally, each run builds into `.e2e-dist/<port>-<pid>/`
  (`vite build --outDir`) and serves that directory (`vite preview --outDir`). Port alone is not
  enough: two runs pinned to the same `E2E_PORT` would both build before the second one fails on
  the taken port. The runner stores the directory in `process.env.E2E_DIST_DIR`, as it does for
  `E2E_PORT`, so workers (which reload the config) agree on it.
- **Not under `test-results/`** (as the issue suggested): Playwright empties its `outputDir` at
  the start of every run, which would delete a concurrent run's build. `.e2e-dist/` is gitignored
  and ignored by ESLint and Prettier.
- **Build-id check points at the served directory.** `e2e/support/global-setup.ts` reads
  `$E2E_DIST_DIR/index.html` instead of `dist/index.html`.
- **Cleanup.** A `globalTeardown` deletes the run's own directory (only if it is inside
  `.e2e-dist/`), warning rather than failing if a file is locked. Global setup also removes
  sibling `<port>-<pid>` directories whose runner pid is no longer alive: runs that were killed,
  or whose web server failed to start (Playwright skips global teardown then).
- **Vite 8's command lock.** Vite allows one `vite build` and one `vite preview` per project
  (keyed by root, config and mode, not outDir), so the second run in a checkout failed to start
  its server. Found while testing two concurrent runs. Runs with their own directory pass
  `--bypass-lock`; CI and `npm run build` do not.
- **Unchanged:** CI (one run per runner) keeps building into and serving `dist/`, with the same
  port and command shape. `E2E_REUSE_SERVER=1` reuses a `npm run preview` server, which serves
  `dist/`, so the check reads `dist/index.html` then. `npm run build` / deploys are untouched.

## Phases

### 1. Config

- [x] `playwright.config.ts`: pick `E2E_DIST_DIR` (CI or reuse: `dist`; else
      `.e2e-dist/<port>-<pid>`), share via `process.env`, pass `--outDir` to build and preview
- [x] `.gitignore`, `.prettierignore`, ESLint ignores: `.e2e-dist/`

### 2. Global setup / teardown

- [x] `global-setup.ts`: read the build id from `E2E_DIST_DIR`; prune stale `.e2e-dist` dirs
- [x] `global-teardown.ts`: remove this run's directory

### 3. Docs

- [x] CLAUDE.md commands section and `physics-testing` skill

### 4. Tests

Test-infrastructure change; the e2e suite itself is the test.

- [x] `npm run test:e2e` passes, and leaves no `.e2e-dist/<run>` behind
- [x] Two suites at once in this same checkout both pass, each with its own directory
- [x] CI-style run (`CI=1`) still builds into and serves `dist/`

### 5. Independent review

- [x] Fresh-context agent reviews the full diff (correctness, security, performance,
      accessibility). Nothing blocking; it confirmed against Playwright 1.65.1 and Vite 8.4.0
      that teardown runs before the web server stops, workers inherit `E2E_DIST_DIR`, and
      `--outDir` / `--bypass-lock` apply to both `build` and `preview`.
- [x] Addressed:
  - `npm run dev` would watch `.e2e-dist/` builds; `server.watch.ignored` now excludes it.
  - A locked file in teardown would fail a green run; teardown now warns instead.
  - Plan described an age-based prune; corrected to the pid rule above.
  - `E2E_DIST_DIR` accepted any `[\w./-]+` path (e.g. `src`, which `vite build` would empty);
    now only `dist` or `.e2e-dist/<name>`.
  - Missing-meta message and CLAUDE.md / skill wording for the reuse case.
- Not addressed, with reasons:
  - Windows can reuse a dead runner's pid, so its directory may be kept until that pid exits;
    harmless (never deletes a live run's directory).
  - The empty `.e2e-dist/` parent is left in place; it is gitignored and reused.

### 6. Verification

- [x] `npm run verify` and `npm run test:e2e` pass after the last change (two concurrent suites
      in this checkout, after merging origin/main)
