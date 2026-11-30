# Issue #45: local e2e runs on fixed port 4173 silently reuse another worktree's preview server

Issue: https://github.com/ardalis/StickPhysics/issues/45 (part of story #2, test infrastructure;
found in #39)

## Problem

`playwright.config.ts` served the build on port 4173 with `reuseExistingServer: !process.env.CI`.
When several worktrees run e2e at once, a run that finds 4173 taken reuses the other worktree's
`vite preview` and tests that branch's build, with nothing reporting it.

## Decisions

- **Port.** `E2E_PORT` if set. Otherwise 4173 on CI (unchanged, one run per runner). Otherwise a
  free port picked by the OS when the config is first loaded. Playwright loads the config in the
  runner and again in every worker, so the runner writes the chosen port back to
  `process.env.E2E_PORT`; workers inherit the environment and read the same port.
- **No reuse by default.** `reuseExistingServer` is `false` unless `E2E_REUSE_SERVER=1` (which
  also requires `E2E_PORT`, since a fresh free port can never have a server to reuse). With
  reuse off, a port that is already taken makes Playwright fail before any test runs.
- **Build-id check.** A small Vite plugin adds `<meta name="stickphysics-build" content="<uuid>">`
  to `index.html` on every production build (a fresh random UUID per build; no paths, so nothing
  about the build machine reaches GitHub Pages). Playwright's `globalSetup` (which runs after the
  `webServer` is up) reads the id from this checkout's `dist/index.html`, fetches the served page
  and fails loudly if the ids differ. That catches a reused server from another checkout, and a
  reused server of this checkout serving a stale build.
- CI behaviour is unchanged apart from the extra check: same port, no reuse, same command.

## Phases

### 1. Build id

- [x] Vite plugin in `vite.config.ts` injecting the build-id meta tag (build only)

### 2. Port and server

- [x] `e2e/support/port.ts`-free logic in `playwright.config.ts`: `E2E_PORT` / CI 4173 / free port,
      shared with workers through `process.env.E2E_PORT`
- [x] `reuseExistingServer` only with `E2E_REUSE_SERVER=1` and an explicit `E2E_PORT`
- [x] `e2e/support/global-setup.ts`: compare served build id with `dist/index.html`

### 3. Docs

- [x] CLAUDE.md commands section and `physics-testing` skill: parallel runs, env vars

### 4. Tests

Test-infrastructure change; the e2e suite itself is the test.

- [x] `npm run test:e2e` passes in this worktree
- [x] Two suites at once (this worktree and a second checkout) each get their own port and pass
- [x] Mismatch check fails loudly: serve another build on a port, run with `E2E_REUSE_SERVER=1`
      and that `E2E_PORT`

### 5. Independent review

- [ ] Fresh-context agent reviews the full diff (correctness, security, performance,
      accessibility)
- [ ] Address significant findings, or record why not here

### 6. Verification

- [ ] `npm run verify` and `npm run test:e2e` pass after the last change
