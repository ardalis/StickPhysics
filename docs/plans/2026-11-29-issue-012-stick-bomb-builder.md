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
  scene. Size select + Add stick; stick list (select); selected stick's X, Z, Height (mm), Yaw,
  Tilt (°), Held; Duplicate, Delete; Undo, Redo; Settle / Back to building; status line.
- `src/ui/builder-format.ts`: pure unit conversions and nudge steps (unit tested).
- `src/ui/builder.ts`: owns the description and history, binds the panel, tells `main.ts` to
  rebuild, runs the settler each frame, exposes `window.__stickPhysics.builder`.
- Keyboard: number fields step with ↑/↓ (Shift ×10); with shortcuts on and focus outside a text
  field: Delete removes the selected stick, Ctrl/⌘+Z undo, Ctrl/⌘+Shift+Z or Ctrl+Y redo.
- `src/render/scene.ts`: `addStickView` takes an optional `onPick` (click a stick to select it)
  and returns a handle with `setColor` (selected stick highlighted).
- `src/main.ts`: minimal wiring only.

## Phases

### 1. Headless model

- [ ] `scene-description.ts` + tests (add/update/remove/duplicate, ids, validation, rotation)
- [ ] `scene-history.ts` + tests (undo/redo, coalescing, depth limit, redo cleared by edit)

### 2. Physics

- [ ] `jointDampingFor` in `stick-mapping.ts` (+ test: equals `mapStickToSim`'s damping)
- [ ] `SegmentedStick.setHeld` / `setDampingRatio` (+ tests: a held stick stays put under gravity,
      released it falls; damping read back from the hinge motor)
- [ ] `DemoScene` builder preset from a description (+ tests: poses, held/kinematic, empty scene)
- [ ] `SimController.onSave` (+ test)
- [ ] `SceneSettler` (+ tests: release, phase change after `SETTLE_SECONDS`, damping restored,
      a dropped stick comes to rest, restore after reset)

### 3. UI

- [ ] Load the `frontend-design` skill; builder section markup and styles
- [ ] `builder-format.ts` + tests
- [ ] `builder-panel.ts`, `builder.ts`, picking/highlight in `scene.ts`, wiring in `main.ts`
- [ ] Test hook: `builder` (phase, sticks, selection)

### 4. Tests (automated test requirements)

- Vitest (unit/physics, headless): phases 1–2 above, `builder-format.test.ts`.
- Playwright `e2e/builder.spec.ts`, lean and paused where possible: choose the builder scene,
  add sticks, edit a pose through the fields, duplicate, delete, undo/redo; one Settle run with
  two sticks that ends `settled` with a saved state.

### 5. Follow-up issues (out of scope)

- [ ] Drag gizmos with snapping for move/rotate in the 3D view (ui, story #3)
- [ ] Spawn sticks pre-bent (initial curvature) for weaving (physics, story #3)
- [ ] (If #43 has not merged by the end) use the stick panel's applied definition in the builder

### 6. Independent review

- [ ] Fresh-context review agent over the full diff: correctness against the issue, missed
      requirements, test gaps, regressions, security, performance, accessibility
- [ ] Address all significant findings (or record why not, below)

### 7. Verification

- [ ] `npm run verify` clean (typecheck, lint, format, unit tests, build)
- [ ] `npm run test:e2e` passes

## Assumptions

- Settle runs for a fixed `SETTLE_SECONDS` of sim time; #13 adds the equilibrium check.
- Settled positions are not written back into the description: the description is what you
  built; Back to building (or any edit) rebuilds it held.
- The builder scene starts empty and paused-agnostic: playback state carries over like any scene.

## Review notes

(filled in after the review)
