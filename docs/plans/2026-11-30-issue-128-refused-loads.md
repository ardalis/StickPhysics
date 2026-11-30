# Issue #128: Report and take back scene loads the worker refuses outside the builder

[#128](https://github.com/ardalis/StickPhysics/issues/128) (part of story #3, found in review of
#119; builds on #126's error paths).

## Problem

When the physics worker refuses to build a load that passed the main thread's checks
(`loadFailed`), only builder edits are taken back (`builder.rebuildFailed`). Otherwise the panels
show what never built:

1. Stick panel Apply (or a stick preset) on a woven bomb: "Applied …" while the old scene runs.
   For example 114 × 30 × 2 mm sticks, which `planWeave` refuses since #119.
2. Importing a scene file, or a share link, while a scene runs: `applyConfiguration` only undoes a
   synchronous error; the async refusal calls whatever `lastRevert` the last builder edit left
   (or nothing), so the builder can list sticks the world lacks and the preset, stick, settings and
   press layout keep the imported values.
3. A share link or first load ending the page: done in #126 (falls back to the default scene).

## Decisions

- **Every load says how to take itself back.** `loadScene` takes an `onRefused(message)` that is
  kept with the load (`loads` in `main.ts`). When the worker refuses a load and it is still the
  latest one sent (a later load replaces it, and its own outcome is what counts), that callback
  runs. Each origin restores what it changed and says why in its own panel:
  - scene preset (the select and the help's first-time choices): back to the running scene's
    preset; the message in the scene panel's status line;
  - stick panel Apply / stick preset: back to the applied stick the scene runs; "The stick was
    not applied: …" in the stick panel's status;
  - press layout editor: the user's layout goes back to the one that built; "Not applied: …" in
    its error line (the typed values stay, as for a refused edit today);
  - scene file import and share link: everything `applyConfiguration` showed (preset, stick,
    settings, builder description, press layout) goes back; the Save and share panel's error box
    says the scene could not be built and nothing was changed.
- **Builder edits only**: `builder.rebuildFailed` runs for loads a builder edit sent (`fromEdit`),
  not for every builder-preset load: choosing the builder, a file or a share link no longer
  triggers a stale `lastRevert`. `builder.load()` clears `lastRevert`.
- **A preset choice refused synchronously** is taken back the same way (the select used to stay
  on the preset that failed).
- **Not done (the issue's optional item):** checking a woven stick with `planWeave` on the main
  thread before sending. Another branch is changing the weave planning and presets (#120–#123);
  this stays out of that code. Every refusal is now reported and taken back, so the optional check
  would only make it immediate.

## Phases

### 1. Plumbing

- [x] `main.ts`: `loadScene(…, { fromEdit, onRefused })`; `loadFailed` runs the latest load's
      `onRefused`, or `builder.rebuildFailed` for builder edits; `builderLoads` goes (replaced
      by `fromEdit`).
- [x] Preset choice (scene select and help) through one `choosePreset` that takes itself back.
- [x] Stick panel: `refused(stick, message)`.
- [x] Press layout editor: `rebuild(onRefused)`; restores the built layout.
- [x] Scene file panel: `loadRefused(message)`; `applyConfiguration` registers its revert.
- [x] Builder: `load()` clears `lastRevert`.

### 2. Tests

- [x] E2E: Apply a 114 × 30 × 2 mm stick on the woven bomb → refusal message, the old stick back
      in the panel and the world.
- [x] E2E: import an unweavable file (woven bomb, 114 × 30 × 2 mm) → preset, stick, settings and
      builder all revert, and the error box says so.
- [x] E2E (forced refusal through `debug.failPhysics('load')`): a scene preset choice and a press
      layout edit are taken back with a message.
- [x] E2E: a builder edit is still taken back (`rebuildFailed`) and choosing the builder after
      a builder edit takes nothing back.

### 3. Independent review

- [ ] A separate agent reviews the full diff; significant findings addressed or recorded here.

### 4. Verification

- [ ] `npm run verify` passes.
- [ ] `npm run test:e2e -- --workers=2` passes.
