# Issue #12: Stick bomb builder — place, rotate, and layer multiple sticks

Issue: https://github.com/ardalis/StickPhysics/issues/12 (part of story #3)
Branch: `feat/12-builder`

## Scope

From the issue's tasks and the brief:

- Add a stick from the selected definition.
- Select, move and rotate sticks. **First version: numeric fields and keyboard nudges** (the brief
  allows this). Drag gizmos and snapping go to a follow-up issue.
- Over/under ordering: each stick's height offset and tilt are set precisely, so a stick can sit
  over or under a neighbour.
- Hold sticks in place while building (per-stick "held" flag, kinematic in the world).
- Delete, duplicate, undo/redo.
- Settle: release every stick into a damped run (`STICK_SIM_TUNING.settlingDampingRatio`), then
  return to play damping and save the state so Reset returns to the settled structure.

Not here (other issues):

- Equilibrium detection, slip and tension visualisation: #13 (in progress on another branch).
  Settle is a fixed-length damped run until #13 replaces its end condition.
- Presets (#14), save/load (#16): the scene description is plain data so #16 can serialise it.
- The stick panel (#24, PR #43): until it merges, the builder has its own size select
  (`STICK_PRESETS`). Once merged, "Add stick" uses the panel's applied definition.

## Design

### Scene description (`src/sim/scene-description.ts`, headless, no Jolt)

```ts
interface StickPose {
  x;
  z;
  height;
  /* cm, stick centre */ yaw;
  tilt; /* rad */
}
interface SceneStickDescription {
  id;
  definition: StickDefinition;
  pose: StickPose;
  held;
}
interface SceneDescription {
  version: 1;
  sticks: readonly SceneStickDescription[];
}
```

- Sim units (cm, rad), like the rest of `src/sim`; the UI shows mm and degrees.
- `height` is the stick centre above the ground; `yaw` turns about the vertical axis; `tilt`
  raises the stick's +x end (rotation about its width axis). Rotation = yaw · tilt.
- Immutable: every edit returns a new description. Pure functions: `addStick`, `updateStick`,
  `removeStick`, `duplicateStick`, `setAllHeld`, `stickRotation`, `sceneDescriptionErrors`.
- IDs are `stick-N`, never reused within a description.

### History (`src/sim/scene-history.ts`)

Undo/redo stack of descriptions. Consecutive edits with the same coalesce key (e.g. typing in
one field, or repeated nudges of one field) merge into one undo step. Bounded depth.

### World (`DemoScene` preset `'builder'`)

- `DemoScene` gets a `'builder'` preset and a `description` option: the ground, gravity and
  surface as before, then one segmented stick per description entry at its pose, named by id.
- `SegmentedStick` gains `setHeld(held)` (kinematic with zero velocity / dynamic) and
  `setDampingRatio(ζ)` (rewrites each hinge's spring damping via
  `jointDampingFor(params, ζ)` in `stick-mapping.ts`, which `mapStickToSim` also uses).
- Every description edit rebuilds the world from the description (the brief's design; the world
  is small). Rebuilding also gives a fresh `SimController`, so Reset fits the edited scene.

### Settle (`src/sim/scene-settler.ts`)

- `SceneSettler(scene)`: phases `building → settling → settled`.
  - `startSettle()`: release every stick, damping → settling ratio, remember the start time.
  - `update()`: after `SETTLE_SECONDS` of sim time, damping → play ratio, phase `settled`;
    returns true once, so the caller can `controller.saveState()`.
  - `captureForSave()` / `restore(captured)`: Jolt snapshots hold neither motion types nor spring
    settings, so after a Reset the settler re-applies the configuration that was active when the
    target state was saved (initial state = building holds).
- `SimController` gets `onSave(listener)`, mirroring `onReset`, so a manual Save state records the
  settler's configuration too.

### UI

- `src/ui/builder-panel.ts`: the builder section of the settings panel, shown for the builder
  scene. Add stick (the Stick panel's applied stick, #24); a to-scale top view; stick list (select); selected stick's X, Z, Lift (mm, gap under the lowest point), Turn,
  Tilt (°), Held; Duplicate, Delete; Undo, Redo; Settle / Back to building; status line.
- `src/ui/builder-format.ts`: pure unit conversions and nudge steps (unit tested).
- `src/ui/builder.ts`: owns the description and history, binds the panel, tells `main.ts` to
  rebuild, runs the settler each frame, exposes `window.__stickPhysics.builder`.
- Keyboard: number fields step with ↑/↓ (Shift: coarse step), snapped to the step grid; with
  focus outside a text field: Delete removes the selected stick, Ctrl/⌘+Z undo, Ctrl/⌘+Shift+Z or Ctrl+Y redo.
- `src/render/scene.ts`: `addStickView` takes an optional `onPick` (click a stick to select it)
  and returns a handle with `setColor` (selected stick highlighted).
- `src/main.ts`: minimal wiring only.

## Phases

### 1. Headless model

- [x] `scene-description.ts` + tests (add/update/remove/duplicate, ids, validation, rotation)
- [x] `scene-history.ts` + tests (undo/redo, coalescing, depth limit, redo cleared by edit)

### 2. Physics

- [x] `jointDampingFor` in `stick-mapping.ts` (+ test: equals `mapStickToSim`'s damping)
- [x] `SegmentedStick.setHeld` / `setDampingRatio` (+ tests: a held stick stays put under gravity,
      released it falls; damping read back from the hinge motor)
- [x] `DemoScene` builder preset from a description (+ tests: poses, held/kinematic, empty scene)
- [x] `SimController.onSave` (+ test)
- [x] `SceneSettler` (+ tests: release, phase change after `SETTLE_SECONDS`, damping restored,
      a dropped stick comes to rest, restore after reset)

### 3. UI

- [x] Load the `frontend-design` skill; builder section markup and styles
- [x] `builder-format.ts` + tests
- [x] `builder-panel.ts`, `builder.ts`, picking/highlight in `scene.ts`, wiring in `main.ts`
- [x] Test hook: `builder` (phase, sticks, selection)

### 4. Tests (automated test requirements)

- Vitest (unit/physics, headless): phases 1–2 above, `builder-format.test.ts`.
- Playwright `e2e/builder.spec.ts`, lean and paused where possible: choose the builder scene,
  add sticks, edit a pose through the fields, duplicate, delete, undo/redo; one Settle run with
  two sticks that ends `settled` with a saved state.

### 5. Follow-up issues (out of scope)

- [x] #46 Drag gizmos with snapping for move/rotate in the 3D view (ui, story #3)
- [x] #47 Spawn sticks pre-bent (initial curvature) for weaving (physics, story #3)
- [x] Not needed: #43 merged during this work; main was merged in and "Add stick" now adds
      the Stick panel's applied stick (the builder's own size select was removed)

### 6. Independent review

- [x] Fresh-context review agent over the full diff: correctness against the issue, missed
      requirements, test gaps, regressions, security, performance, accessibility
- [x] Address all significant findings (or record why not, below)

### 7. Verification

- [x] `npm run verify` clean (typecheck, lint, format, unit tests, build)
- [x] `npm run test:e2e` passes

## Assumptions

- Settle runs for a fixed `SETTLE_SECONDS` of sim time; #13 adds the equilibrium check.
- Settled positions are not written back into the description: the description is what you
  built; Back to building (or any edit) rebuilds it held.
- The builder scene starts empty and paused-agnostic: playback state carries over like any scene.

## Review notes

A fresh-context review agent read the full diff. It found no high-severity bugs and confirmed
the snapshot/Reset handling of holds and damping. Findings and what was done:

1. **Failed rebuild left the panel and world out of step** (medium): fixed. `rebuild()` returns
   `loadScene`'s error; the builder discards the edit (`History.discard`, tested), rebuilds the
   restored description, and shows the error.
2. **Every keystroke/arrow repeat rebuilt the world** (medium): fixed. Field edits rebuild at
   most every 0.1 s (`FIELD_REBUILD_INTERVAL`); Settle flushes a pending edit first; undo/redo
   ignore key repeat.
3. **Assertive error announcements while typing** (medium): fixed. The field error is a polite
   live region, and validation messages say "Stick 3", not `stick-3`.
4. **Focus lost after a delete** (low): fixed; focus moves to the selected stick's radio, or to
   Add stick when none is left.
5. **Separate edits of one field merged into one undo step** (low): fixed; leaving a field
   (`change`) ends the coalescing run.
6. **Builder keys ignored the keyboard-shortcuts toggle** (low): fixed; Delete and Ctrl/⌘+Z
   follow it, and `aria-keyshortcuts` lists every combination.
7. **Stale status after Reset** (low): fixed; a Reset that changes the phase says so.
8. **No overlap warning** (low): out of scope; filed as #49.
9. **Test gaps**: the e2e Settle test now presses Reset simulation and checks it returns to the
   settled state. A failed rebuild is not reproducible from valid input through the UI, so it is
   covered by `History.discard`'s unit test and code review only.

## Verification

- `npm run verify`: clean (311 unit tests).
- Playwright: all 21 tests pass. Port 4173 (the config's) was held by another worktree's
  preview server, so the suite ran with a local copy of `playwright.config.ts` on port 4187 and
  its own server (`reuseExistingServer: false`); nothing else differs.
