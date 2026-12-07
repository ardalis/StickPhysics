# Issue #178 — Keyboard play for the block tower

Issue: https://github.com/ardalis/StickPhysics/issues/178 (follow-up to #176)

The block tower is played with the poke rod, which needs a pointer. **Poke selected stick** pokes
straight down at the middle, which can never push a tower block out. This adds a keyboard route:
pick a block by level and position, and poke it along its long axis, either way.

## Design

- **Pure targeting** (`src/app/tower-poke.ts`, headless, no DOM): `towerBlockName(level, block)`
  and `towerPushDirection(rotation, way)`. The direction is the block's _current_ long axis (its
  segment's rotation applied to the stick frame's x), flattened to the ground plane, with its sign
  chosen against the tower's home camera (`(0.32, 0, 0.4)` in plan, `render/scene.ts`): `toward`
  points to the camera's side of the tower, `away` the other way. Both kinds of level (along x and
  along z) then read the same way from the starting view. A block standing on end (no horizontal
  axis) falls back to the level's laid-out axis.
- **UI** (`src/ui/tower-keys.ts`, markup in `index.html` under Explosion triggers): a `Pull a
block` fieldset, hidden outside the block tower: Level select (18 = top … 1 = bottom), Block
  select (1 back, 2 middle, 3 front, as seen from the starting view), and two buttons, **Push away
  from you** and **Push toward you**. A press pokes the block's centre with the Poke impulse
  slider's value, via the poke rod when it can be drawn (like Poke selected stick), else at once.
- **Announcing**: the poke goes through `triggers.poke`, so `#trigger-status` says what was poked
  and the existing `#game-status` (`role="status"`) announces pulled/fallen changes.
- Out of scope: showing the game status near the view on phones (#180).

## Review (independent agent) and follow-ups

- Pull a block poked during a replay: fixed, the push buttons are disabled while a replay is
  active (and a push refuses). The same gap in Poke selected stick is pre-existing: #181.
- Labels: the starting camera looks from a corner, so a level's axis runs partly sideways on
  screen. Fixed: `towerKeyLabels(level)` names blocks (e.g. "back right") and pushes (e.g. "toward
  you and left") per level.
- Silent no-op on a removed/held block: fixed, the trigger status line says it cannot be poked.
- Camera position duplicated: fixed, `TOWER_HOME_CAMERA` in `sim/tower-status.ts` is used by both
  the render home view and the push directions.
- Focus lost when the controls hide: fixed, focus goes to the Scene select.
- E2E chose the scene with `selectOption`: fixed, it now uses the keyboard.

## Phases

### 1. Targeting helper

- [x] `towerBlockName`, `towerPushDirection` in `src/app/tower-poke.ts`
- [x] Unit tests `src/app/tower-poke.test.ts`: names, both level orientations both ways, a turned
      block follows its axis, a block on end falls back, bad level/block rejected

### 2. UI

- [x] Markup in `index.html`, `bindTowerKeys` in `src/ui/tower-keys.ts`, wired in `src/main.ts`
      (shown and enabled only for `block-tower`, disabled on physics failure)
- [x] Help text: mode hint and the "Setting it off" how-to mention the keyboard route

### 3. Tests

- [x] E2E (`e2e/block-tower.spec.ts`): pull a top-level block with the keyboard alone (focus the
      controls with Tab/keys, press the button) until `#game-status` says 1 block pulled; the
      fieldset is hidden in other scenes

### 4. Review

- [x] Independent review agent over the full diff (correctness, a11y, security, performance);
      address significant findings

### 5. Verification

- [x] `npm run verify` and `npm run test:e2e -- block-tower` pass
