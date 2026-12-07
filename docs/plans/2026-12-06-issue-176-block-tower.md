# Issue #176 — Block tower game preset

Issue: https://github.com/ardalis/StickPhysics/issues/176

An optional `block-tower` scene preset: 54 standard tumbling-tower blocks (75 × 25 × 15 mm) in 18
levels of 3, alternating 90° per level, standing on the ground. The player pulls blocks with the
poke rod; a status line under the scene hint reports how many blocks are out and whether the tower
has fallen.

## Design

- **A block is a rigid one-segment `SegmentedStick`.** Every part of the app that moves, draws,
  pokes, records or freezes a body works on `SegmentedStick`s (worker pose layout, renderer stick
  view, `pokeStick`, `StickFriction`, the pose recorder). A stick with one segment has no joints,
  so it is rigid, its elastic energy and stress ratios are zero, and nothing new crosses the
  worker boundary. `mapBlockToSim` (`src/sim/block-tower.ts`) builds its `StickSimParameters`
  directly: the stick-definition limits (thickness ≤ 5 mm, ADR 003) are for bending sticks and do
  not apply to a rigid block, which has no joint to resolve. `createStick` now delegates to a new
  `createStickFromParams`, which also accepts one segment.
- **Material** follows the project's wood policy: `BIRCH_MATERIAL` (650 kg/m³, μs 0.4, μk 0.3,
  restitution 0.3, so 18.3 g a block); ground friction is solved against the block's μ like a
  stick's. Gravity, the surface select and the Stick friction slider apply unchanged.
- **Layout**: blocks touch side by side (no gaps) and each level sits exactly on the one below.
- **Rules** (`src/sim/tower-status.ts`, no Jolt imports so the main thread can use them): a block
  is _out of place_ when it has dropped more than half a block thickness or its centre is clear of
  the footprint (half the footprint plus the block's plan half-diagonal, along x or z). A poked
  block out of place is _pulled_; the tower has _fallen_ when a block the player never poked has
  dropped. `app/tower-game.ts` follows the poked blocks (`onPoked`) and the mirrored poses
  (`onState`); after a Reset, blocks already out of place (a saved mid-game state) count as
  pulled. The status shows in a `role="status"` line under the scene hint.
- **Rendering**: blocks are drawn square-cut (`squareEnds`, a closed box mesh from the stick mesh
  template) in three birch shades so touching blocks read separately; the camera frames the whole
  tower (`setHomeView('tower')`), and returns to the work-area view in other scenes.
- The stick panel's definition does not change the blocks (they are not popsicle sticks).
- Performance: the tower steps at ~2.1 s wall per simulated second headless (16 substeps), faster
  than the woven bomb (~3.0 s), so the project's substep policy is kept.

## Assumptions

- "Jenga" is a trademark; the preset is called **Block tower** and uses the generic standard
  tumbling-tower block size and count.
- "Basic game" = pull blocks and see the count and a fallen state; placing pulled blocks on top
  is out of scope (see issue).
- Simulated blocks are exactly equal, so each level shares its load evenly and low blocks are held
  hard; real towers have looser blocks from manufacturing variation. Upper blocks come out with a
  few default (10 mN·s) pokes. Block size variation is left for a follow-up issue.

## Phase 1 — Headless tower

- [x] `src/sim/tower-status.ts`: block constants, `towerLayout`, `isOutOfPlace`, `towerStatus`,
      `towerStatusText`. `src/sim/block-tower.ts`: `mapBlockToSim`, `buildTower`.
- [x] `createStickFromParams` in `stick-body.ts` (one segment: no joints).
- [x] `ScenePreset` gains `'block-tower'`; `DemoScene` builds it.

## Phase 2 — UI

- [x] Scene hint for the preset (`first-visit.ts`) and the live status line (`help.setStatus`).
- [x] Blocks drawn square-cut in birch shades; tower camera framing.

## Phase 3 — Tests

- [x] Unit (`src/sim/block-tower.test.ts`): block mass = ρ·L·w·t; 54 blocks in 18 alternating
      levels of 3, touching; the tower stands still for 5 s after 1 s to settle (kinetic energy
      and drift thresholds); a middle block poked out with 10 mN·s pokes leaves it standing and
      counts as pulled; a tower knocked over reports fallen; `towerStatus` thresholds.
- [x] Unit (`src/app/tower-game.test.ts`): status reports, Reset handling, unsubscribe.
- [x] Unit (`src/render/stick-curve.test.ts`): the square-ended mesh is a closed, outward-facing
      box with full width at the tips.
- [x] E2E (`e2e/block-tower.spec.ts`): choose Block tower, 54 blocks via the test hook, the status
      line counts a block poked off the top, Reset starts over.

## Phase 4 — Independent review

- [x] A separate agent reviewed the full diff (correctness, security, performance,
      accessibility). Findings and what was done:
  1. The tower never froze at rest and stepped forever: the worker now watches it for rest and
     freezes it (#131), and a poke thaws it (`sim-host-freeze.test.ts`).
  2. "Fallen" was not latched and could flip back, and the pulled count grew with the rubble: the
     game is over once the tower falls, with the count from before the fall (`tower-game.ts`).
  3. Reset to a state saved after a fall reported it standing: on Reset only blocks outside the
     footprint count as pulled, so rubble still reads as fallen.
  4. The "lower level" pull criterion: equal blocks hold low levels too hard for the poke range;
     the issue's criterion was narrowed to a middle block near the top, and loosening low blocks
     is #177.
  5. Accessibility: the status line now stays rendered (empty) so its first text is announced.
     Keyboard play and the status on phones are #178 (out of scope here).
  6. The friction test now builds the scene with a μ = 0.8 stick, so the blocks' own μ is
     actually checked.
  7. The Stick panel stays enabled in this scene (Apply rebuilds the tower): left as is, noted in
     the PR; it matches how other presets treat the panel.
  8. Test time: the standing test settles 0.5 s instead of 1 s.
  9. The e2e spec locates `#game-status` directly.
  10. "The tower fell after 0 blocks" now reads "fell before any block was pulled".

## Phase 5 — Verification

- [x] `npm run verify` passes (1298 unit tests); the full e2e suite passes (144 tests).
