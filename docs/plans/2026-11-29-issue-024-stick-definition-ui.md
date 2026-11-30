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
- **Overrides are the fields that differ from the selected preset**, passed to
  `createStickDefinition(overrides, base)`. So a changed width with an untouched end radius keeps
  the ends fully round, as the data model intends. A small non-throwing
  `mergeStickDefinition` is split out of `createStickDefinition` so the form can validate a
  candidate with `stickDefinitionErrors` without try/catch.
- **Validation messages** come from `stickDefinitionErrors`, with property names replaced by
  the field labels ("Thickness must not exceed width …"), shown next to the field each one is
  about (`aria-invalid`, `aria-describedby`). An empty or non-numeric field says "Enter a
  number." An invalid form is never applied.
- **Live derived values** (mass, EI, segments) update while typing when the values are valid.
  A to-scale top view of the stick (SVG, birch colour) is the panel's one visual flourish: it
  makes the difference between presets visible at a glance.
- **Layout.** The panel sits top-right, like the existing settings panel (same `.panel` look).
  The debug overlay moves to bottom-right so they don't overlap. The custom fields sit in a
  `<details>` disclosure ("Edit values") so the panel stays small over the 3D view.
- **Test hook** gains `sim.stick` (the applied definition plus segment count) so e2e can see
  what was applied without reading pixels.
- **Renderer:** `addStickView` returns a handle with `remove()` so a rebuild can drop the old
  mesh and free its geometry. (Kept minimal; #31 is reworking the mesh internals.)
- **Out of scope:** a custom stick with extreme values may be unstable at the fixed timestep
  (very small, very stiff). Warning about or limiting such values is a separate issue.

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

- [ ] Separate agent reviews the full diff: correctness, acceptance criteria, tests, security,
      performance, accessibility.
- [ ] Address all significant findings (or record why not, below).

## Phase 5 — Verification

- [ ] `npm run verify` passes.
- [ ] `npm run test:e2e` passes.
- [ ] Push, open PR with `Closes #24`.

## Review notes

(filled in after the review)
