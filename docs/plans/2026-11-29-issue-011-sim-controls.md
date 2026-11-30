# Plan: Issue #11 — Simulation controls: play/pause/step, slow motion, reset, and replay

Issue: https://github.com/ardalis/StickPhysics/issues/11 (supports stories #2, #3, #4)
Branch: `feat/11-sim-controls`
Inputs: ADR 001, `src/sim/loop.ts` (`FixedStepLoop.timeScale`, `simSpeed`, `reset()`), the owner
comment on #11 (hooks the loop already has; single-step may call `world.step()` directly;
render interpolation only if 0.05× looks steppy).

## Decisions and assumptions

- **Reset uses Jolt snapshots, not a scene rebuild.** Jolt exposes
  `PhysicsSystem.SaveState(StateRecorderImpl, EStateRecorderState)` / `RestoreState`, the
  mechanism Jolt itself provides for deterministic rollback. Compared with rebuilding the scene
  from a description and re-stepping deterministically:
  - Restore is O(bodies) and instant. Rebuild-and-fast-forward to a _saved_ state means
    re-simulating every frame up to it, which for a 5-stick bomb (≈ 0.3× real time, ADR 001)
    takes ≈ 3× as long as the time being skipped.
  - The `SimBody` objects stay the same, so the renderer, the test hook and later features
    (#10 press points, #13 contact readouts) keep their references. A rebuild would have to
    re-wire every view and listener, and would touch the scene setup that #9 is rewriting.
  - Restoring is bit-exact: stepping after a restore reproduces the original run exactly
    (unit test), which is what "replay" needs.
  - Cost: a snapshot only fits a world with the same bodies. `PhysicsWorld` counts body
    additions/removals (`topologyVersion`); a snapshot taken before a change is rejected, and
    the controller drops it. #12 (builder) must re-save after editing. Documented in code.
- **What a snapshot holds.** Bodies, contacts and constraints (`EStateRecorderState` Bodies |
  Contacts | Constraints) plus our frame counter, so sim time rewinds too. **Not** Jolt's
  global state (gravity) and not body friction: gravity and surface are user settings, and a
  reset keeps the current values the panel shows. Unit-tested.
- **External sim state** (e.g. #10's press-point forces in substep listeners) is not in Jolt's
  snapshot. The controller has an `onReset` hook for such owners. Noted on #10.
- **Controller** (`src/sim/sim-controller.ts`, headless): wraps a `PhysicsWorld` and a
  `FixedStepLoop`. Play/pause (paused: `advance()` ignores wall time, so the loop accumulates
  nothing), `stepOnce()` (one fixed 1/240 s frame, only while paused), `timeScale` clamped to
  0.05×–1×, `saveState()` / `reset()` ("reset to the last saved or initial state"; an initial
  snapshot is taken at construction), `stats()` for the overlay.
- **Debug overlay values** (headless where possible):
  - FPS: measured from display-frame times in `src/app/fps-meter.ts` (pure, unit-tested).
  - Body count: `world.bodyCount` (includes the static ground).
  - Contact count: touching shape pairs reported by a Jolt contact listener in the last
    substep (`src/sim/contacts.ts`). Jolt allows one contact listener per system; #13 will
    need contact callbacks too, so the counter is written to be extended there.
  - Kinetic energy: Σ ½·m·v² + ½·ωᵀIω over dynamic bodies (`src/sim/energy.ts`), shown in mJ
    (converted with `energyFromSim` at the UI boundary). Unit-tested against analytic values.
  - Elastic energy: depends on #9's stick model. The controller accepts an optional
    `ElasticEnergySource` (sim energy units); the overlay shows "n/a" until one is set.
    Comment on #9 / #13 explains how to plug it in.
  - Also sim time, sim speed and a "behind real time" flag (from the loop).
- **UI** (`src/ui/sim-controls.ts`, `src/ui/debug-overlay.ts`, `src/ui/shortcuts.ts`):
  a "Simulation controls" panel with labelled buttons (Pause/Play, Step, Save state,
  Reset simulation), a labelled time-scale range input with a visible `<output>` and
  `aria-valuetext`, and a "Show debug overlay" checkbox. Keyboard shortcuts (ignored while
  typing in a form control or with Ctrl/Alt/Meta): Space or K play/pause, `.` step, R reset,
  S save state, `[` / `]` slower / faster, D toggle overlay. Advertised via
  `aria-keyshortcuts` and a hint line. The overlay updates at ≈ 4 Hz and is not a live region
  (it would flood screen readers).
- **main.ts / scene setup** change only where the loop is created and advanced, so merges
  with #9 and #25 stay small. No change to `render/scene.ts` or `demo-scene.ts`.
- **Out of scope → new issues:**
  - Record and play back the last N seconds (optional task): needs a pose ring buffer, a
    playback mode for the renderer and a scrubber UI. Split into a new issue under #4. Reset
    to a saved state already lets a user replay a release from the same starting point.
  - Render pose interpolation for slow motion: at 0.05× a 60 Hz display sees a new physics
    frame only every 5 display frames (12 Hz), so motion is steppy. It touches the renderer
    that #9 is rewriting, so it becomes its own issue under #4.

## Phase 1 — Headless sim (`src/sim/`)

- [ ] `PhysicsWorld.saveState()` / `restoreState()` with `WorldSnapshot` (owned Jolt recorder,
      frame count, topology version; disposed with the world)
- [ ] `energy.ts`: per-body and total kinetic energy
- [ ] `contacts.ts`: `ContactCounter`
- [ ] `sim-controller.ts`: `SimController` (play/pause/step/timeScale/save/reset/stats/onReset)
- [ ] Export from `sim/index.ts`

## Phase 2 — UI (`src/ui/`, `src/app/`, `index.html`, `src/style.css`)

- [ ] `fps-meter.ts`, `shortcuts.ts` (pure, unit-tested)
- [ ] `sim-controls.ts`: panel binding and keyboard shortcuts
- [ ] `debug-overlay.ts`: overlay with optional elastic energy
- [ ] Minimal `main.ts` wiring; test hook gains `playing`, `bodyCount`, `contactCount`,
      `kineticEnergy`

## Phase 3 — Automated tests

- [ ] Vitest (headless, deterministic):
  - snapshot restore is bit-exact (re-stepping reproduces positions/velocities exactly)
  - restore rewinds `frameCount`/`time`; keeps gravity and friction
  - snapshot rejected after body add/remove; snapshots freed on dispose
  - kinetic energy: ½mv² for a free-falling box vs. analytic v = g·t; rotational term vs.
    ½Iω² for a spinning box with gravity off; static bodies contribute 0
  - contact counter: 0 in free fall, ≥ 1 once resting on the ground, 0 after detach
  - controller: paused ignores wall time; `stepOnce` advances exactly one frame and only while
    paused; time scale clamps to [0.05, 1]; reset to initial vs saved; `onReset` fires;
    stale snapshot falls back to initial; `stats()` fields
  - FPS meter and shortcut mapping
- [ ] Playwright (`e2e/controls.spec.ts`): pause stops sim time, Step advances exactly one
      frame, play resumes, the time-scale slider changes `timeScale` (mouse/keyboard), reset
      returns the box to its spawn pose and time 0, save + reset returns to the saved time,
      keyboard shortcuts, debug overlay shows FPS/bodies/contacts/energy

## Phase 4 — Follow-up issues and coordination

- [ ] New issue: record and play back the last N seconds (task, ui; sub-issue of #4)
- [ ] New issue: render pose interpolation for slow motion (task, ui; sub-issue of #4)
- [ ] Comment on #9 / #13: plugging in an `ElasticEnergySource`; contact listener ownership
- [ ] Comment on #10: `onReset` for press-point state; #12: re-save after topology changes

## Phase 5 — Independent review

- [ ] Separate agent (fresh context) reviews the full diff against #11: correctness, missed
      requirements, coverage gaps, regressions, security, performance, accessibility
- [ ] Address all significant findings; record any deliberately skipped below

## Phase 6 — Verification

- [ ] `npm run verify` passes (typecheck, lint, format, unit tests, build)
- [ ] `npm run test:e2e` passes
- [ ] Push and open PR with `Closes #11`

## Review findings not addressed

(filled in after review)
