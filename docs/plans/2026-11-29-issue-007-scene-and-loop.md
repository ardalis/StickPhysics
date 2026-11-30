# Plan: Issue #7 — 3D scene: ground, lighting, camera controls, and the physics loop

Issue: https://github.com/ardalis/StickPhysics/issues/7
Branch: `feat/7-scene-and-loop`
Inputs: [ADR 001](../adr/adr-001-jolt-segmented-stick-bending.md) §3–4 and the two owner comments
on #7 (unit scale is settled in `src/sim/units.ts`; `PhysicsWorld.step()` already runs one fixed
1/240 s frame as 16 substeps, so this issue only adds the accumulator that decouples it from
`requestAnimationFrame`).

## Decisions and assumptions

- **Unit scale (task 6) is already done** in #19: 1 sim unit = 1 cm, kg, s (ADR 001 §3,
  `src/sim/units.ts`). Nothing new to choose; this PR uses it.
- **Substeps (task 4)** already live in `PhysicsWorld.step()`. The new piece is a headless
  `FixedStepLoop` (`src/sim/loop.ts`) that turns wall-clock time into whole `step()` calls:
  - accumulator of `realDt × timeScale`, stepping while it holds a whole frame;
  - `maxStepsPerTick` cap (default 24 frames = 0.1 s of sim time per tick; raised from 8 after
    review so a slow display with cheap physics still runs in real time);
  - optional wall-clock `budgetSeconds` per tick with an injected `now()` clock (the browser
    uses 25 ms), so a heavy scene keeps the page responsive;
  - when the cap or budget stops it, the remaining whole frames are **dropped** (sim time falls
    behind real time) instead of carried over, so the loop can never spiral; the fractional
    remainder is kept;
  - real-time ticks are clamped to 0.25 s (tab switches, breakpoints); the clamped-away time
    counts as dropped and as elapsed for `simSpeed`;
  - `simSpeed`: sim seconds advanced ÷ wall seconds elapsed over a 0.5 s window, for the #11
    debug overlay; `timeScale` (default 1) is the knob #11's slow-motion slider will set.
  - No render interpolation: a 1/240 s frame is a quarter of a 60 Hz display frame, so the
    error is invisible. Noted for #11/#17 if slow motion at 0.05× looks steppy.
- **Rendering units.** The Three.js scene is in metres. The render layer converts every sim
  position with `lengthFromSim` (sim cm → m) at its boundary; it imports only `sim/units` and
  `sim/math` types, so the lazy-loaded Jolt chunk stays separate.
- **Ground** is a static box in the sim (200 × 200 cm, 2 cm thick, top face at y = 0).
- **Surface friction.** Jolt has one coefficient per body and combines pairs as √(μ₁μ₂)
  (ADR 001 §4). Surface presets (`src/sim/ground.ts`) store the **pair** static μ against wood
  from the `stick-physics-domain` table: laminate table 0.35, carpet 0.60, and wood floor 0.40
  (wood on wood). The ground body's coefficient is solved as μ_ground = μ_pair² / μ_stick,
  so it needs the stick's own coefficient: `DEFAULT_STICK.staticFriction` from #8 (merged into
  this branch while it was in progress). This covers the first two tasks of #25 (filed by #8);
  #25's incline hold/slide test remains for that issue.
- **Gravity** is on by default (9.81 m/s²) and configurable in the UI in m/s², converted with
  `accelerationToSim` and applied with a new `PhysicsWorld.setGravity()`.
- **Placeholder body.** To prove the loop, the demo scene drops one rigid box with the default
  stick's size, mass and friction (114 × 2 × 10 mm, ≈ 1.5 g, from #8's `DEFAULT_STICK`) from
  10 cm with a small tilt. It is clearly marked `PLACEHOLDER (#9)` and lives in the demo-scene
  module; no stick-definition code was added here. #9 replaces it with a segmented stick.
- **Camera.** OrbitControls (rotate, pan, zoom; keyboard: arrows pan, Shift + arrows rotate,
  - / − zoom, on the focused canvas, which has `role="application"`), damping, distance limits,
    polar limit so the camera stays above the ground, and a "Reset view" button.
- **Lighting.** Hemisphere fill + one shadow-casting directional light with a tight shadow
  camera around the work area (sticks are 2 mm thick, so shadows need resolution, not range).
- **Test hook.** `window.__stickPhysics` gains a `sim` object (time, frame count, simSpeed,
  timeScale, gravity in m/s², ground friction, and each body's position/velocity in sim units
  plus its spawn position). Getters read live state; no pixels asserted.
- **Controls panel.** Minimal and accessible (labelled `<select>`, `<input type=number>`,
  `<button>`). The real controls UI is #11.

## Phase 1 — Headless loop and scene (`src/sim/`)

- [x] `loop.ts`: `FixedStepLoop` (accumulator, timeScale, cap, budget, drop-not-spiral,
      clamp, simSpeed window)
- [x] `world.ts`: `setGravity()` / `gravity()`; `SimBody.friction` getter/setter
- [x] `ground.ts`: surface presets, `combinedFriction`, `groundFrictionFor(pairMu, stickMu)`
- [x] `demo-scene.ts`: `createDemoScene()` — world, ground, placeholder box, `setSurface`,
      `setGravitySI`, `dispose`
- [x] Export from `index.ts`

## Phase 2 — Rendering, UI, and wiring

- [x] `render/scene.ts`: renderer with shadows, lights, ground mesh + grid, OrbitControls,
      `resetView()`, `addBoxView(body, halfExtents)` syncing from sim state with unit conversion,
      surface colour, `render()`, `dispose()`
- [x] `ui/controls.ts`: surface select, gravity input (m/s²), reset-view button
- [x] `app/frame-driver.ts`: rAF driver calling `loop.advance(dt)` then rendering
- [x] `test-hook.ts`: hook types; `main.ts` wires it all, keeping physics lazy-loaded

## Phase 3 — Automated tests

- [x] Vitest `src/sim/loop.test.ts`: steps per tick at 60 Hz; remainder carried; timeScale;
      cap drops backlog and does not spiral; budget with a fake clock; large-dt clamp;
      invalid dt; simSpeed under real time and under overload (~0.33×)
- [x] Vitest `src/sim/ground.test.ts`: √(μ₁μ₂) combination; ground coefficient reproduces the
      pair value for each preset
- [x] Vitest `src/sim/demo-scene.test.ts`: placeholder falls 10 cm in ≈ √(2h/g) and comes to
      rest on the ground (y ≈ half thickness, KE ≈ 0) within 2 s; `setSurface` changes the
      ground body's friction; `setGravitySI` changes the world gravity
- [x] Vitest `world.test.ts`: `setGravity` round trip
- [x] Playwright `e2e/scene.spec.ts`: placeholder falls and comes to rest on the ground via the
      test hook; sim time advances; gravity and surface controls update sim state; reset-view
      button is present and works with the keyboard

## Phase 4 — Independent review

- [x] Separate agent (fresh context) reviews the full diff against #7: correctness, missed
      requirements, test gaps, regressions, security, performance, accessibility
- [x] Address all significant findings (record skipped ones below)

## Phase 5 — Verification and PR

- [x] `npm run verify` clean
- [x] `npm run test:e2e` clean
- [x] Comment on #9/#11/#25 where this changes their scope
- [x] Push, open PR with `Closes #7`

## Review findings

Independent review (fresh-context agent) found no high-severity issues. Dispositions:

| #   | Finding                                                      | Disposition                                                                                                             |
| --- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| 1   | 8-step cap slows cheap scenes on displays slower than 30 fps | Fixed: default cap 24 (0.1 s); the 25 ms budget limits heavy scenes                                                     |
| 2   | Canvas `role="img"` takes keys; no keyboard rotate/zoom      | Fixed: `role="application"` + `aria-roledescription`; Shift + arrows rotate, + / − zoom; hint lists keys; e2e covers it |
| 3   | Invalid gravity shown only by colour                         | Fixed: `role="alert"` message linked by `aria-describedby`; e2e covers it                                               |
| 4   | `simSpeed` used the clamped dt                               | Fixed: measures raw elapsed time; clamped-away time counts as dropped; tested                                           |
| 5   | Scene build failure left hook at `ready` with no message     | Fixed: hook → `error`, visible status line (`role="status"`, also shows "Loading…")                                     |
| 6   | A throwing `step()` would repeat every frame                 | Fixed: loop stops and reports once                                                                                      |
| 7   | `alpha` exposed but unused                                   | Removed; interpolation noted for #11/#17                                                                                |
| 8   | Per-frame allocations in pose reads                          | Not changed: one body now; noted on #17 for segment-heavy scenes                                                        |
| 9   | Loop test gaps (budget drop, timeScale > 1, clamp drop)      | Fixed: tests added                                                                                                      |
| 10  | Surface test only read the coefficient back                  | Fixed: slide-distance test v²/(2μg) on table vs carpet after changing surface under a resting box                       |
| 11  | e2e rest threshold looser than unit test                     | Kept: browser timing is noisier; unit test holds the strict bound                                                       |
| 12  | Test hook ships in production                                | Kept, intentional (same as #19): plain read-only state, no secrets                                                      |

Also found while testing: Reset view drifted because damping momentum survived `controls.reset()`;
fixed by flushing it first (e2e covers it). Headless Chromium (SwiftShader) does not draw grid
lines that cross behind the camera; this is a software-renderer clipping quirk, not app code.
