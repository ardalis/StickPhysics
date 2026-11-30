# Issue #17: Performance, scaling to many sticks

Issue: [#17](https://github.com/ardalis/StickPhysics/issues/17) (supports #3 and #4).

## Context

- ADR 001 measured ≈ 0.3× real time for a 5-stick bomb on one thread and says "60 fps with 50
  sticks" cannot be reached at the stiffness a birch stick needs (3840 Hz substeps, N = 9).
- Comments on the issue: instancing does not apply (every stick deforms differently, #9); the
  per-frame allocations were removed in #31 and #36; the loop already drops sim time under a
  25 ms budget per display frame and reports `simSpeed`.
- The UI caps a scene at `MAX_SCENE_STICKS` = 40, so 100 and 250 sticks exist only in benchmarks.

## Findings before any change (probe, Node 24, single thread, machine under load)

- Jolt's own `Step` is ≈ 90% of a frame. The skipped-rotation pass (`integrateSkippedRotations`,
  #34) is ≈ 5–10% (≈ 45% of a resting scene's segments take that path every substep) and the
  NaN guard (#87) ≈ 0.3%.
- No Jolt setting lowered the step cost measurably on a resting 50-stick field: the large-island
  splitter off, the body-pair cache threshold scaled to cm, `OptimizeBroadPhase` after building.
- N = 7 at 1920 Hz (ADR 001's large-scene fallback) is ≈ 2.5–3× cheaper per frame.
- Timings move ±40% between runs on this machine (other processes), so every comparison runs
  both variants interleaved in one process.

## Decisions

- **Benchmarks** (`vitest bench`, outside `npm run verify`): physics step and render CPU kept
  separate, 10 / 50 / 100 / 250 sticks.
- **Win in this PR: per-substep overhead in `world.ts`.** Keep every body with its Jolt body and
  ID in an array (rebuilt on topology change) instead of iterating the `Set` through the checked
  `SimBody.jolt` getter, and read Jolt's returned vectors and quaternions straight from
  `HEAPF32` (one WASM call per vector instead of four). Same arithmetic, so results stay
  bit-identical; tests compare whole runs against the getter-based passes and check the guard's
  reported values against what was written, so a Jolt upgrade that changes the layout fails
  loudly.
- **Not auto-selecting N = 7 at 1920 Hz.** It loses ≈ 26% of the release energy (ADR 001), the
  ADR 002 joint-frequency ceiling is anchored to 3840 Hz (mini and twisting joints would need a
  new rule and new validation), and every scene the UI can build has ≤ 40 sticks. The benchmark
  reports its cost so the trade-off is on record. Reasoning goes in the PR.
- **Web Worker deferred, justified in the PR** (not a vague issue): it buys UI responsiveness,
  not simulation throughput, and the main thread holds direct references into the world
  (builder drag and Settle, pokes and picking on segment bodies, press points, triggers,
  stability highlight, the test hook). Moving it is a protocol redesign of all of these.
- **Target** (replaces "60 fps with 50 sticks" on the issue), from the measurements below,
  single thread:
  - Simulation speed: ≥ 0.2× real time for a 10-stick bomb, ≥ 0.04× at the UI's 40-stick
    limit; 100–250 sticks are benchmark-only (≈ 0.03× and ≈ 0.01×). Slow motion is how a
    scene is watched; `simSpeed` reports it.
  - Rendering: stick view CPU ≤ 2 ms per frame at 100 sticks (measured 1.4 ms), so rendering is
    not what limits the frame rate.
  - Display rate while simulating: ≈ 11 fps at 40 sticks today (the main thread steps physics);
    ≥ 30 fps at 40 sticks needs the physics off the main thread (the Web Worker follow-up).

## Measurements

Node 24, single thread, Windows workstation with other agents running (±40% between runs, so
the two variants of each table are timed interleaved in one run). `npm run bench`.

**Physics, one 1/240 s frame** (`src/sim/scaling.bench.ts`, sticks resting criss-cross on the
ground). Real time needs 4.17 ms.

| Sticks | Bodies | N = 9, 3840 Hz (default) | Real time     | N = 7, 1920 Hz | Real time |
| ------ | ------ | ------------------------ | ------------- | -------------- | --------- |
| 10     | 91     | 10–18 ms                 | 0.23–0.4×     | 4.9–7.9 ms     | 0.5–0.85× |
| 50     | 451    | 75–92 ms                 | ≈ 0.05×       | 27–33 ms       | ≈ 0.14×   |
| 100    | 901    | ≈ 154 ms                 | ≈ 0.027×      | ≈ 64 ms        | ≈ 0.065×  |
| 250    | 2251   | 430–700 ms               | ≈ 0.006–0.01× | 170–280 ms     | ≈ 0.02×   |

**Frame overhead besides Jolt's `Step`** (16 skipped-rotation passes + the NaN guard), before
and after the heap reads, same run. "Before" is the pre-#17 code in
`testing/reference-step-passes.ts` (one reused temp, no per-pass copy of the body list):

| Sticks | Before  | After   | Passes | Share of the frame |
| ------ | ------- | ------- | ------ | ------------------ |
| 10     | 0.45 ms | 0.39 ms | −13%   | ≈ 3–4%             |
| 50     | 3.5 ms  | 3.2 ms  | −8%    | ≈ 4%               |
| 100    | 7.2 ms  | 6.4 ms  | −12%   | ≈ 4–5%             |
| 250    | 19.4 ms | 16.8 ms | −13%   | ≈ 3–4%             |

So the whole frame gets ≈ 0.5% faster: real, but within run-to-run noise of a full frame.
What is left of that pass is Jolt's `SetRotation` on the ≈ 45% of resting segments that need
it, plus `IsDynamic` and `GetAngularVelocity` per body.

**Render CPU per frame** (`src/render/scaling.bench.ts`: interpolate, deform, colour, bounds;
GPU upload and draw not included): 10 sticks 0.07 ms, 50: 0.5 ms, 100: 1.4 ms, 250: 5.9 ms.

**Browser** (production build in headless Chromium through Playwright, software WebGL, same
loaded machine; an ad-hoc probe, not committed). Builder scenes of crossed pairs, playing at 1×:

| Sticks | Display fps | Sim speed |
| ------ | ----------- | --------- |
| 1      | 20–38       | ≈ 1.0×    |
| 10     | 17          | 0.15×     |
| 20     | 17          | 0.08×     |
| 40     | 11–12       | 0.05×     |

A CPU profile of the 40-stick run: `FixedStepLoop.advance` → `world.step` is 74% of the main
thread (one Jolt solver function alone 38%), stick view JS ≈ 2%, `(program)` (native, WebGL,
GC) 22%. Jolt settings (worker threads 0, smaller body / pair / constraint limits) made no
difference in Node.

## Phases

### 1. Benchmarks

- [x] `src/sim/scaling.bench.ts`: one frame for 10 / 50 / 100 / 250 standard sticks resting
      criss-cross on the ground (ground and stick–stick contacts), N = 9 at 3840 Hz against
      N = 7 at 1920 Hz, plus the frame's overhead passes alone (old against new code)
- [x] `src/render/scaling.bench.ts`: the per-frame stick render CPU work `syncViews` does
      (interpolate, deform, colorize, bounds) for the same counts
- [x] Record numbers in this plan and the PR (and browser fps / profile, above)

### 2. Per-step overhead (`world.ts`)

- [x] Array of bodies with their Jolt handles, rebuilt when the topology changes (all bodies,
      not only non-static ones: each pass still asks for the motion type, which `setHeld`
      changes without a topology change)
- [x] `HEAPF32` reads for angular velocity, rotation, and the NaN guard's four vectors
- [x] Tests (`world-step-passes.test.ts`): heap reads equal the getters for a moving body; trajectories are bit-identical to
      reading through the getters (compare against a reference implementation in the test);
      the cache follows added and removed bodies and motion-type changes (kinematic ↔ dynamic);
      existing `world.test.ts` / NaN guard / #34 tests stay green
- [x] Before/after numbers from the bench (above): 8–13% off the passes, ≈ 0.5% of a frame.
      Mutation check: reading w from the wrong offset fails all three tests.

### 3. Docs and issue

- [x] Update the issue's target with measured numbers (comment + body task list)
- [x] PR description: Web Worker and N = 7 deferral reasoning, observations

### 4. Independent review

- [x] Review of the full diff by a separate agent (correctness, security, performance,
      accessibility). No correctness, security or accessibility findings (no UI change); it
      confirmed the bit-identity reasoning, the fixed 128 MB heap, and the cache invalidation
- [x] Addressed:
  - the "before" bench baseline copied the body list and allocated a temp every pass, which
    overstated the gain: now `ReferencePasses` (reused temp, list cached per topology), and the
    table above is re-measured;
  - guard tests did not pin which quantity or which components were read: one test per
    position / linear / angular velocity, called directly after poisoning, checking the
    reported values (a NaN rotation cannot be tested this way: `SetRotation` makes the
    position NaN first, noted in the test);
  - the fast-skip threshold had no near-cutoff test: free cubes at 0.5× … 2× the cutoff run
    bit-identical to the reference (mutation `(1 − 1e-3)` fails it);
  - doc nits (WASM call count, the fixed-heap assumption now stated, `>>> 2`), a bench world
    leaking if the second build threw, the plan's wording

### 5. Verification

- [x] `npm run verify` (after merging `origin/main`). Two earlier full runs failed on
      `explosion.test.ts` trial tests timing out at Vitest's 5 s default under machine load;
      they pass alone and are untouched here. Filed as #103.
- [x] `npm run test:e2e` (45 passed)
- [x] Merge `origin/main`, push, open PR with `Closes #17`

## Automated tests

- Unit (Vitest, `src/sim/world.test.ts` or a new `world-overhead.test.ts`): heap reads match
  getters, determinism against the reference implementation, body cache invalidation.
- Benchmarks are not tests: they report numbers and never fail CI.
- E2E: no UI change; the existing suite must stay green.
