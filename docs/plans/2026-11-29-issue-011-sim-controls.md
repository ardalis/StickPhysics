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
  - Cost: a snapshot only fits a world with the same bodies and constraints. `PhysicsWorld`
    counts body and constraint additions/removals (`topologyVersion`; constraints therefore go
    through the new `PhysicsWorld.addConstraint` / `removeConstraint`); a snapshot taken before
    a change is rejected, and the controller drops it. #12 (builder) must re-save after
    editing. Documented in code.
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
  - Contact count: contact pairs reported by a Jolt contact listener in the last substep
    (`src/sim/contacts.ts`), including speculative pairs within 1 mm. It costs a WASM→JS call
    per pair per substep, so it runs only while the overlay is visible, and reads "—" after a
    reset until the next step. Jolt allows one contact listener per system; #13 will need
    contact callbacks too, so the counter is written to be extended there.
  - Kinetic energy: Σ ½·m·v² + ½·ωᵀIω over dynamic bodies (`src/sim/energy.ts`), shown in mJ
    (converted with `energyFromSim` at the UI boundary). Unit-tested against analytic values.
  - Elastic energy: depends on #9's stick model. The controller accepts an optional
    `ElasticEnergySource` (sim energy units); the overlay shows "n/a" until one is set.
    Comment on #9 / #13 explains how to plug it in.
  - Also sim time, sim speed and a "behind real time" flag (from the loop).
- **UI** (`src/ui/sim-controls.ts`, `src/ui/debug-overlay.ts`, `src/ui/shortcuts.ts`):
  a "Simulation controls" panel with labelled buttons (Pause/Play, Step, Save state,
  Reset simulation, Clear saved state) and a visible line saying where Reset goes, a labelled
  time-scale range input with a visible `<output>` and `aria-valuetext`, a "Show debug
  overlay" checkbox and a "Keyboard shortcuts" checkbox (WCAG 2.1.4: single-key shortcuts can
  be turned off; remembered in `localStorage`). Shortcuts (ignored while typing in a form
  control or with Ctrl/Alt/Meta): Space or K play/pause, `.` step, R reset, S save state,
  `[` / `]` slower / faster, D toggle overlay. Advertised via `aria-keyshortcuts` and a hint
  line. Step and Clear use `aria-disabled` (not `disabled`) when they do not apply, so focus is
  not lost. A polite status region announces actions (step announcements debounced). The
  overlay updates at ≈ 4 Hz and is not a live region (it would flood screen readers).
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

- [x] `PhysicsWorld.saveState()` / `restoreState()` with `WorldSnapshot` (owned Jolt recorder,
      frame count, topology version; disposed with the world)
- [x] `energy.ts`: per-body and total kinetic energy
- [x] `contacts.ts`: `ContactCounter`
- [x] `sim-controller.ts`: `SimController` (play/pause/step/timeScale/save/reset/stats/onReset)
- [x] Export from `sim/index.ts`

## Phase 2 — UI (`src/ui/`, `src/app/`, `index.html`, `src/style.css`)

- [x] `fps-meter.ts`, `shortcuts.ts` (pure, unit-tested)
- [x] `sim-controls.ts`: panel binding and keyboard shortcuts
- [x] `debug-overlay.ts`: overlay with optional elastic energy
- [x] Minimal `main.ts` wiring; test hook gains `playing`, `bodyCount`, `contactCount`,
      `kineticEnergy`

## Phase 3 — Automated tests

- [x] Vitest (headless, deterministic):
  - snapshot restore is bit-exact (re-stepping reproduces positions/velocities exactly)
  - restore rewinds `frameCount`/`time`; keeps gravity and friction
  - snapshot rejected after body or constraint add/remove; constraint state restored exactly;
    snapshots freed on dispose
  - kinetic energy: ½mv² for a free-falling box vs. analytic v = g·t; rotational term vs.
    ½Iω² for a spinning box with gravity off; static bodies contribute 0
  - contact counter: 0 in free fall, ≥ 1 once resting on the ground, 0 after detach
  - controller: paused ignores wall time; `stepOnce` advances exactly one frame and only while
    paused; time scale clamps to [0.05, 1]; reset to initial vs saved; `onReset` fires;
    stale snapshot falls back to initial; `stats()` fields
  - FPS meter and shortcut mapping
- [x] Playwright (`e2e/controls.spec.ts`): pause stops sim time, Step advances exactly one
      frame, play resumes, the time-scale slider changes `timeScale` (mouse/keyboard), reset
      returns the box to its spawn pose and time 0, save + reset returns to the saved time,
      keyboard shortcuts, debug overlay shows FPS/bodies/contacts/energy

## Phase 4 — Follow-up issues and coordination

- [x] New issue: record and play back the last N seconds → #29 (sub-issue of #4)
- [x] New issue: render pose interpolation for slow motion → #30 (sub-issue of #4)
- [x] Comment on #9 / #13: plugging in an `ElasticEnergySource`; contact listener ownership
- [x] Comment on #10: `onReset` for press-point state; #12: re-save after topology changes

## Phase 5 — Independent review

- [x] Separate agent (fresh context) reviews the full diff against #11: correctness, missed
      requirements, coverage gaps, regressions, security, performance, accessibility
- [x] Address all significant findings; record any deliberately skipped below

## Phase 6 — Verification

- [x] `npm run verify` passes (typecheck, lint, format, unit tests, build)
- [x] `npm run test:e2e` passes
- [ ] Push and open PR with `Closes #11`

## Review results

An independent agent reviewed the full diff (no blocking bugs; kinetic-energy math, snapshot
lifetimes and excluding Jolt's global state confirmed by probes). Addressed:

1. Constraint add/remove did not invalidate snapshots (Jolt would half-restore) → constraints
   now go through `PhysicsWorld.addConstraint` / `removeConstraint`, which bump
   `topologyVersion`; unit tests with a point-constraint pendulum.
2. No way back to the initial state after saving, and no visible saved state → "Clear saved
   state" button and a visible "Reset returns to …" line; e2e covered.
3. WCAG 2.1.4 (single-character shortcuts) → "Keyboard shortcuts" checkbox, persisted.
4. Focus lost when Step disabled itself → `aria-disabled` for Step and Clear; e2e asserts focus.
5. Contact count stale after reset → `ContactCounter.markStale()`; shown as "—" until a step.
6. Contact counter cost while overlay hidden → counting runs only while the overlay is visible.
7. Doc comment now says contact _pairs_, including speculative ones.
8. Overlay update outside the error handler → moved inside the frame's try/catch.
9. Test hook `simSpeed` disagreed with the overlay while paused → both use
   `SimController.simSpeed` (0 when paused).
10. Slider's accessible name included its value → `aria-labelledby` on a plain label; step
    announcements debounced; e2e sim-speed check made a single tolerant poll.

Not addressed:

- e2e under heavy machine load: with other agents' Playwright runs on the same machine, some
  runs saw every test (including the existing `scene.spec.ts`) stuck at physics "loading". The
  long reset test was trimmed (6 steps instead of 12) so it does less sequential work; the full
  suite then passed repeatedly at default parallelism.
- Overlap on short landscape phones: not reproduced at 390 × 800; the overlay is optional and
  can be hidden. Revisit with the UI polish in #12/#16 if it shows up.
- No DOM unit tests for the panel binding: Vitest runs in Node without a DOM here, and the
  Playwright specs cover the binding end to end.
