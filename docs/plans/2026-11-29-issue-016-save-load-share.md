# Issue #16: Save, load, and share configurations

Issue: https://github.com/ardalis/StickPhysics/issues/16 (supports stories #3 and #4)
Branch: `feat/16-save-load-share`

## Scope

From the issue's tasks and the brief:

- Serialise the configuration to JSON: the scene preset, the Stick panel's applied stick, the
  builder's scene description (stick definitions, poses, held flags) and the settings (surface,
  gravity). Physics state (positions, velocities, a saved Reset state, a settled structure) is
  **not** serialised: loading rebuilds the world from the description.
- Export to a `.json` file and import one.
- A shareable URL: the JSON, deflate-raw compressed and base64url encoded, in the URL hash. It is
  read at startup (and when the hash changes in an open tab).
- A schema version, with a migration step, so old files keep working.

Not here: playback settings (paused, time scale, debug overlay) are viewer preferences, not
part of a configuration. Saving a settled structure would need physics state and is out of scope.

## Design

### File format (`src/sim/scene-file.ts`, headless, no DOM, no Jolt)

```jsonc
{
  "format": "stick-physics-scene",
  "version": 1,
  "preset": "builder",
  "settings": { "surface": "table", "gravity": 9.81 }, // gravity in m/s² (the UI's unit)
  "stick": { /* StickDefinition, mm / kg/m³ / GPa */ },
  "scene": { "sticks": [{ "id": "stick-1", "definition": { ... },
                          "pose": { "x": 0, "z": 0, "height": 0.1, "yaw": 0, "tilt": 0 },
                          "held": true }] }
}
```

- Poses stay in sim units (cm, rad), as the scene description already documents them; the file
  is a serialisation of that model, so the docs in `scene-description.ts` describe it.
- `SCENE_FILE_VERSION = 1`. `parseSceneFile` runs a list of migrations (`vN → vN+1`) on older
  versions before validating; v1 has none. A version newer than the app's is rejected with a
  "made by a newer version" message. **Coordination with #13/#50:** if either adds per-stick data
  (pre-bend, twist, press depth), it bumps the version to 2 and adds a v1 → v2 migration that
  fills the default, so v1 files and links keep loading.
- `serializeSceneFile(config)` → pretty JSON string. `parseSceneFile(text)` →
  `{ ok: true, config } | { ok: false, errors: string[] }`. It never throws: it checks size
  (`MAX_SCENE_FILE_CHARS`), JSON syntax, shape (objects, types, known enum values), then the
  #41 limits (`stickSimulationErrors` for the panel stick and every builder stick, which
  includes `stickDefinitionErrors`), the builder limits (`sceneDescriptionErrors`: stick count,
  ids, poses), and gravity 0–100 m/s². Unknown keys are dropped; the result is a freshly built,
  frozen object (never the parsed input), so prototype keys such as `__proto__` cannot leak in.
  Stick names are bounded (`MAX_STICK_NAME_LENGTH`) and ids must match `stick-N`.
- Errors are friendly, path-prefixed ("Stick 2: lengthMm must be between 40 and 300 mm").

### Share links (`src/app/share-link.ts`, no DOM: uses `CompressionStream`, `TextEncoder`)

- `encodeShareHash(json)` → `scene=<base64url(deflate-raw(json))>`;
  `decodeShareHash(hash)` → `{ ok, text } | { ok: false, error }`, never throws.
- Decompression reads the stream with a byte cap (`MAX_SCENE_FILE_CHARS`), so a small hash cannot
  expand into a huge string (zip bomb).
- `MAX_SHARE_HASH_CHARS = 8000`: longer links are refused with "too large to share as a link;
  export a file instead" (most browsers and chat apps handle URLs well past this; 40 sticks
  compress to well under it).

### UI (`src/ui/scene-file-panel.ts`, a "Save and share" section in the settings panel)

- Buttons: Export file (downloads `stick-physics-scene.json`), Import file (a file input,
  labelled), Copy share link (writes the URL to the clipboard and shows it in a read-only text
  field, so it can be copied by hand if the clipboard is refused). A `role="status"` line reports
  success; errors go to an `role="alert"` line and list the first few problems.
- Disabled until physics loads.

### Applying a configuration (`main.ts`, kept small)

- New setters: `controls.setSettings(surface, gravity)`, `sceneControls.setPreset(preset)`,
  `stickPanel.setApplied(definition)` (shows it, no rebuild), `builder.load(description)` (one
  undoable history step, no rebuild).
- `applyConfiguration(config)`: remember the current configuration, set every part, then
  `loadScene` once. If the build fails, restore every part and rebuild the previous scene, so a
  configuration is applied completely or not at all.
- Startup: the hash is decoded and parsed while the engine loads; once it is ready, a valid
  shared configuration is applied instead of the default scene, an invalid one shows an error and
  the default scene loads. After loading, the hash is removed (`history.replaceState`) so the
  address bar does not claim edits made afterwards are the shared scene.

## Phases

### Phase 1 — format and parser (TDD)

- [x] `src/sim/scene-file.ts`: types, `SCENE_FILE_VERSION`, migrations, `serializeSceneFile`,
      `parseSceneFile`, `sceneFileErrors`.
- [x] `src/sim/scene-file.test.ts`: round trip (presets, custom stick, builder sticks); every
      rejection path (bad JSON, too large, wrong format, newer/older/missing version, wrong
      types, unknown enum, out-of-range stick, too-stiff stick, too many sticks, duplicate ids,
      bad pose, bad gravity, `__proto__` keys); never throws on arbitrary input (fuzz-ish loop).

### Phase 2 — share links (TDD)

- [x] `src/app/share-link.ts`: encode/decode, base64url, size caps.
- [x] `src/app/share-link.test.ts`: round trip, rejects garbage base64, non-deflate data, an
      oversized link, a decompression bomb; a 40-stick scene fits.

### Phase 3 — UI and wiring

- [x] Setters on controls, scene controls, stick panel and builder.
- [x] `src/ui/scene-file-panel.ts` and the `index.html` section; styles.
- [x] `main.ts`: `applyConfiguration`, startup and `hashchange` loading.

### Phase 4 — e2e (`e2e/save-load.spec.ts`, lean)

- [x] Build a scene, change surface/gravity/stick, export; reload; import the file; the scene,
      stick and settings match.
- [x] Open a share link (copied from the app) in a fresh page: the scene loads; a broken link
      shows an error and the default scene.

### Phase 5 — independent review

- [x] Review the full diff by a separate agent (fresh context): correctness against the issue,
      security (untrusted input), performance, accessibility, tests.
- [x] Address all significant findings (record skipped ones below).

### Phase 6 — verification

- [ ] `npm run verify` passes.
- [ ] `npm run test:e2e` passes.
- [ ] Merge `origin/main`, re-verify, open the PR (`Closes #16`).

## Review findings

Independent review (fresh-context agent) of the full diff. Addressed:

1. **(Significant) A loaded preset stick showed as "Custom".** The Stick panel recognises presets
   by identity; `parseSceneFile` now returns the preset object when a definition has exactly a
   preset's name and values. Unit test (`toBe`) and an e2e check of the Preset select.
2. A share link could rebuild the scene after a fatal error: `loadHash` does nothing while the
   panel is disabled.
3. A failed apply rebuilt the old scene, losing its motion and Settle state: the revert now only
   restores the panels (the running scene was never swapped out), and `builder.load`'s undo
   restores a pending field rebuild too.
4. A share link arriving while an import ran was dropped: panel tasks now queue.
5. Keyboard focus was lost when the busy buttons were disabled: they use `aria-disabled` while
   busy instead.
6. The error alert was revealed with its content already in it; it is now an assertive live
   region (not `role="alert"`, which an e2e test counts) that stays rendered (empty
   when there is no error), as does the status line. The builder no longer posts its own
   "Loaded" message alongside the panel's.
7. Loading an unchanged builder scene added an empty undo step, and always selected the last
   stick: both fixed.
8. A file with `stick-999999` loaded, then Add stick made an id the file format refused: loaded
   sticks are renumbered `stick-1…N`.
9. Tests added: migration loop (a pretend v3 schema), preset identity, renumbering, Undo after an
   import (e2e).

Not addressed, with reasons:

- Redo steps cleared by a load stay cleared if the load's rebuild fails (`History` has no way to
  restore them; a failed build of a validated configuration is an engine error, rare).
- Repeating the same status message (a second Export) is not re-announced. Minor; the download
  itself is the feedback.
- No automated test of the failed-build revert in `main.ts`: a validated configuration does not
  fail to build, so it would need a stubbed engine failure.
