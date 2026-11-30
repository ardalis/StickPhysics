# Issue #39: E2E engine-ready waits time out with many local Playwright workers

Issue: https://github.com/ardalis/StickPhysics/issues/39 (part of story #2, test infrastructure;
found in #10)

## Root cause (measured before choosing a fix)

A throwaway diagnostic spec (not committed) opened 30 pages with no other test work. For each page
it recorded the time from `page.goto` until `window.__stickPhysics.physics === 'ready'`, plus the
Resource Timing span of the Jolt `.wasm`. Machine: 10 cores / 20 threads, otherwise idle (≈ 2 %
load). Playwright's default here is 10 workers (50 % of the logical CPUs).

| Workers | Variant                              | Mean ready | Max ready | Mean `.wasm` span |
| ------: | ------------------------------------ | ---------: | --------: | ----------------: |
|       1 | as shipped                           |      0.5 s |     3.1 s |            0.08 s |
|       4 | as shipped                           |      1.2 s |     2.0 s |             0.5 s |
|       5 | as shipped                           |      1.5 s |     2.7 s |             0.8 s |
|       5 | page kept open 10 s, physics running |      2.4 s |     5.8 s |             1.3 s |
|       6 | as shipped                           |      4.0 s |     7.2 s |             2.5 s |
|       8 | as shipped                           |      6.1 s |     8.0 s |             4.6 s |
|      10 | as shipped                           |     11.9 s |    14.9 s |             7.6 s |
|      10 | page kept open 10 s, physics running |     ≈ 13 s |    20.9 s |            ≈ 12 s |
|      10 | V8 `--wasm-num-compilation-tasks=2`  |     15.1 s |    20.5 s |            11.3 s |
|      10 | V8 `--no-wasm-tier-up`               |      9.7 s |    15.5 s |             5.4 s |
|      10 | WebGL off (`--disable-3d-apis`)      |      0.5 s |     0.8 s |            0.16 s |
|      10 | WebGL off, physics running 10 s      |      0.5 s |     0.7 s |            0.13 s |

- **The WASM fetch is not the problem.** `vite preview` serves the 2 MB `.wasm` to 10 concurrent
  `curl`s in under 10 ms each. The long `.wasm` span in the browser is streaming compilation
  starved of CPU.
- **Running physics is not the problem.** With WebGL off, 10 pages that each run the 3840 Hz sim
  for 10 s still reach `ready` in about 0.5 s. Limiting V8's WASM compile threads does not help.
- **Software WebGL is the problem.** Headless Chromium renders WebGL with SwiftShader on the
  CPU, in each browser's GPU process. The scene draws an MSAA canvas with a 2048² PCF shadow map
  at full `requestAnimationFrame` rate. A CPU sample during a 10-worker run found the 10
  `gpu-process`es using about 184 CPU-seconds in 8.6 s, i.e. every core on the machine. That
  starves the renderers' WASM compile, so `physics` stays `'loading'` past the 15 s poll.
  Physics, the network service and the browser processes together used about 3 CPU-seconds.
- Each worker costs roughly 2 logical CPUs in rendering, so ready time climbs steeply once
  `workers × 2` nears the logical CPU count (between 5 and 6 workers on this machine). Load from
  other processes, such as other agents' test runs, moves that point lower.
- CI (GitHub `ubuntu-latest`, 4 vCPUs) runs 2 workers by Playwright's default and is green:
  main at def3e4a ran 19 tests in 1.8 min; 3613765 ran 16 tests in 1.1 min.

## Decisions

- Cap **local** workers at `max(1, floor(availableParallelism / 4))` (≈ 2 CPUs of rendering per
  worker, plus headroom for the physics, the preview server and other work on the machine). That
  gives 5 workers on 20 threads. CI keeps Playwright's default (2 on 4 vCPUs), which is proven
  green and would otherwise drop to 1 worker. `--workers=N` on the CLI still overrides.
- One shared wait in `e2e/support/sim.ts`, used by every spec:
  - `waitForEngine(page)` waits until `physics` is `'ready'`, and **fails fast** on `'error'`.
    On timeout its message names the observed status and points at worker count and CPU load.
  - `waitForSim(page)` waits for the engine, then for `window.__stickPhysics.sim`.
  - Both use `page.waitForFunction` with interval polling, not `requestAnimationFrame` polling,
    since rAF is exactly what is starved here.
- The engine-ready timeout stays at 15 s: the cause is fixed rather than outwaited.
- **No "start paused" URL flag.** The measurements show running physics is not what delays
  engine start, so a flag would add app code (which #12, #13 and #41 are also editing) without
  fixing anything. No app code changes in this PR.
- Out of scope, filed as new issues:
  - #44: rendering at full frame rate when nothing changes costs about 2 cores per page on software
    WebGL. Rendering on demand would help users without a GPU, and e2e.
  - #45: `reuseExistingServer` on fixed port 4173 makes a local run silently test another worktree's
    build if one is already serving there (several agents work in parallel on this machine).

## Phase 1: Shared wait helper

- [x] `e2e/support/sim.ts`: `ENGINE_READY_TIMEOUT_MS`, `waitForEngine`, `waitForSim`, with clear
      timeout and error messages
- [x] Replace the per-spec waits in `controls`, `press-points`, `scene`, `smoke` and
      `stick-panel` specs with the helper; drop the local `waitForSim` in `scene.spec.ts`

## Phase 2: Local worker cap

- [x] `playwright.config.ts`: `workers` = CI default, or `floor(availableParallelism() / 4)`
      locally (at least 1), with a comment summarising the measurements above

## Phase 3: Tests

- [x] There are no new automated tests: the change is test infrastructure. The worker formula is
      one line, and Playwright prints the count it uses ("Running N tests using 5 workers").
      Coverage comes from the existing e2e suite, which runs every changed wait.
- [x] Repeated runs of the full suite locally at the new default (5 workers): 3 of 3 runs passed,
      19 tests in 39.8 s, 38.7 s and 30.1 s. Before the change, 10 workers passed twice in 37.6 s
      and 47.9 s on an idle machine, so the cap costs no wall time.
- [x] Forced overload (`--workers=20`): 17 of 19 tests fail in `beforeEach` with the new message,
      which names the observed status (`'loading'`) and suggests fewer workers
- [x] Diagnostic spec deleted (not committed)

## Phase 4: Out-of-scope issues

- [x] File the render-on-demand / software-WebGL cost issue (`task`, `ui`), as a sub-issue of
      story #2: #44
- [x] File the shared-port `reuseExistingServer` issue (`task`), as a sub-issue of story #2: #45

## Phase 5: Independent review

- [x] Fresh-context review agent: full diff against #39 (correctness, regressions, test coverage,
      security, performance, accessibility). It found nothing significant and confirmed that no
      spec lost a wait (`controls` and `stick-panel` now also wait for `sim`, which is stricter).
- [x] Addressed the minor findings:
  - CI at 2 workers on 4 vCPUs sits at the edge of the "~2 CPUs per worker" estimate. The last 9
    CI runs on main passed with no retries or flaky tests; the config comment now says so and
    points at #44 as the real fix. CI is left unchanged.
  - `waitForSim`'s `sim` wait now has its own clear message.
  - The CPU-starvation hint is shown only when the status is still `'loading'`, and the message no
    longer contradicts itself if the engine became ready just after the timeout.
  - The `waitForFunction` handles are disposed.
- [x] Not changed: any non-empty `CI` (even `"false"`) counts as CI. That matches the existing
      `forbidOnly` and `retries` lines.

## Phase 6: Verification

- [x] `npm run verify` passes
- [x] `npm run test:e2e` passes
