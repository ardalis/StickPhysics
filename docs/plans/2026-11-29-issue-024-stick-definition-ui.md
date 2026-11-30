# Plan: Issue #24 — Stick definition UI: select presets and edit a custom stick

Issue: https://github.com/ardalis/StickPhysics/issues/24 (part of story #1)
Branch: `feat/24-stick-definition-ui`
Depends on #8 (data model, merged) and #7 (scene/UI shell, merged).

## Decisions and assumptions

- **"Applied" means the demo stick is rebuilt with the chosen definition.** `main.ts` builds a
  new `DemoScene` with the definition, and only once that has succeeded disposes the old
  controller, stick views and world. If the new scene fails to build, the old one keeps running
  and the panel shows the error. A rebuild changes the body topology, so every `WorldSnapshot`
  (saved state, initial state) is invalid; the new `SimController` starts with no saved state.
  The play/pause state and time scale carry over.
- **`DemoScene` takes the definition** (`DemoSceneOptions.stick`, default the standard preset).
  The ground's Jolt coefficient is solved against that stick's own μ, so the surface's pair
  friction stays right for any stick.
- **Segment counts are never hard-coded in the UI.** The derived values (mass, EI, segment
  count and length) come from `mapStickToSim(def)`, so #21's changes show up automatically.
- **Presets apply on selection.** Picking Standard, Jumbo or Mini fills the fields and rebuilds
  at once. Edited fields apply with the Apply button (or Enter in a field); Revert refills the
  fields from the applied stick. An applied edit shows "Custom" in the preset list.
- **Overrides are the fields the user typed in** since the fields were last filled, passed to
  `createStickDefinition(overrides, applied)` (the applied stick is the base). So a changed width
  with an untouched end radius keeps the ends fully round, as the data model intends, and an
  end radius the user typed is kept even if it equals the current one. If the edits add up to a
  preset's exact values, the preset is applied (and selected). A small non-throwing
  `mergeStickDefinition` is split out of `createStickDefinition` so the form can validate a
  candidate with `stickDefinitionErrors` without try/catch. (Changed after review; the first
  version diffed against the preset, which mishandled the end radius.)
- **Validation messages** come from `stickDefinitionErrors`, with property names replaced by
  the field labels ("Thickness must not exceed width …"), shown next to the field each one is
  about (`aria-invalid`, `aria-describedby`); a two-field rule goes on the field the user
  edited. An empty or non-numeric field says "Enter a number." An invalid form is never
  applied. Messages appear on Apply (focus moves to the first invalid field) and clear as soon as
  the value is fixed; they do not appear on blur, which would shift the Apply button under the
  pointer on its way to click it.
- **Live derived values** (mass, EI, segments) update while typing when the values are valid.
  A to-scale top view of the stick (SVG, birch colour) is the panel's one visual flourish: it
  makes the difference between presets visible at a glance.
- **Layout.** The panel sits top-right, like the existing settings panel (same `.panel` look).
  The debug overlay moves to bottom-right so they don't overlap (the stick panel leaves room
  for it while it shows). The custom fields sit in a `<details>` disclosure ("Edit values") so
  the panel stays small over the 3D view. On narrow screens the scene settings and stick panels
  stack in one scrolling column (a `.panel-stack` wrapper, `display: contents` when wide).
- **Test hook** gains `sim.stick` (the applied definition plus segment count) so e2e can see
  what was applied without reading pixels.
- **Renderer:** `addStickView` returns a handle with `remove()` so a rebuild can drop the old
  mesh and free its geometry. (Kept minimal; #31 is reworking the mesh internals.)
- **Out of scope:** a custom stick with extreme values may be unstable at the fixed timestep
  (very small, very stiff), and the data model has no upper bounds. Filed as #41 (sub-issue of
  story #1).

## Phase 1 — Sim and render support

- [x] `mergeStickDefinition` (unvalidated) in `stick-definition.ts`; `createStickDefinition`
      uses it. Unit test.
- [x] `DemoSceneOptions.stick`; per-scene stick friction. Unit test: jumbo builds jumbo-sized
      segments and the ground friction matches the surface pair for its μ.
- [x] `SceneHandle.addStickView` returns `{ remove() }`.

## Phase 2 — Stick panel

- [x] `src/ui/stick-form.ts` (pure, unit-tested): field list (key, label, unit, step), parse
      field strings, overrides vs. base, per-field errors with labels, derived summary text.
- [x] `src/ui/stick-panel.ts`: binds the markup in `index.html`, preset select, fields, Apply /
      Revert, errors, derived values, scale drawing, status announcements; disabled until
      physics loads.
- [x] `index.html` markup and `style.css` styles, consistent with the existing panels.
- [x] `main.ts`: minimal edits — `startScene(def)` rebuilds the scene; panel wired to it.
- [x] Test hook: `sim.stick`.

## Phase 3 — Automated tests

- [x] Vitest: `stick-form.test.ts` (parsing, overrides, round ends follow width, messages mapped
      to fields, cross-field errors, derived values), `stick-definition.test.ts`
      (`mergeStickDefinition`), `demo-scene.test.ts` (stick option).
- [x] Playwright `e2e/stick-panel.spec.ts`, kept lean (sim paused first so clicks don't wait on
      heavy frames): select each preset and see it applied; edit a value, apply, see it applied;
      an invalid value shows an error and is not applied.

## Phase 4 — Independent review

- [x] Separate agent reviews the full diff: correctness, acceptance criteria, tests, security,
      performance, accessibility.
- [x] Address all significant findings (or record why not, below).

## Phase 5 — Verification

- [x] `npm run verify` passes.
- [x] `npm run test:e2e` passes.
- [x] Push, open PR with `Closes #24`.

## Review notes

Independent review (fresh agent) found 2 medium, 6 low and 3 nits. Every acceptance item was
covered; security fine (all text via `textContent`).

- **Fixed — end-radius overrides (medium).** Overrides diffed against the preset, so successive
  width edits of a custom stick broke round ends, and a typed end radius equal to the preset's
  was dropped. Now overrides are the edited fields on top of the applied stick; unit tests cover
  all three cases.
- **Deferred — no upper bounds (medium).** Belongs in the data model; filed #41.
- **Fixed — swap failure path (low).** The new stick views are now built before the old scene
  is disposed; a failure there disposes the new controller and scene and keeps the old one.
- **Fixed — live region hidden while empty (low).** The status line now collapses visually but
  stays rendered.
- **Not changed — picking a preset discards unapplied edits (low).** Choosing a preset is an
  explicit choice of stick; a confirmation would make the common case slower. Documented in code.
- **Fixed — cross-field error on an unedited field (low).** Shown on the edited field.
- **Fixed — overlay overlap (low).** Stick panel leaves room for the overlay while it shows;
  checked by screenshot at 680×720 and 390×844.
- **Fixed — test gaps (low).** e2e now checks a rebuild drops the saved state, and opens "Edit
  values" with the keyboard. The `onApply` error path is not e2e-tested (no way to make a valid
  definition fail to build from the UI); its logic is small and reviewed.
- **Fixed — nits.** Pending check compares numbers; the Custom option is also `disabled` (Safari
  ignores `hidden` on options). Per-keystroke cost judged fine by the reviewer.

## Merge with #10, #21 and #31

`main` gained scene presets and press points (#10), per-stick segment tuning (#21) and the
allocation-free mesh deformer (#31) while this was open. Resolved as:

- **One rebuild path:** `loadScene(preset, stick)` in `main.ts` (from #10) takes both the scene
  preset and the stick definition, and still builds the new world and controller before
  disposing the old ones. It returns an error message for the stick panel. Picking a scene keeps
  the applied stick; applying a stick keeps the scene.
- **`DemoScene`** takes both `preset` and `stick`; the stick's friction stays per instance.
- **The three-point bend uses the chosen stick.** `threePointBendFor(def)` scales #10's layout
  to it: supports at the same fraction of the length (100/114), and a press depth for the same
  peak strain, δ = 0.006·span²/(6·t). The standard stick gets exactly `THREE_POINT_BEND`. The
  fixed ±5 cm supports would not fit a 65 mm mini stick. Tests: the layout, and jumbo and mini
  held bent by their press depth at rest.
- **Views:** took #10's `clearViews()` and dropped this branch's `StickViewHandle`. New views
  are added after the new scene is swapped in; if drawing fails, the half-built views are cleared
  and the simulation keeps running.
- **Layout:** #10's scene settings (scene select, press points) sit in the `.panel-stack` with
  the stick panel. Checked at 1280×800 and 390×844 with the bend scene.
