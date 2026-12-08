# Issue #177 — Vary tower block sizes so some blocks are loose

Issue: https://github.com/ardalis/StickPhysics/issues/177 (follow-up to #176)

The 54 simulated blocks are exactly equal, so every level shares its load evenly and the low
blocks are held hard by friction. Real blocks vary by a fraction of a millimetre in thickness, so
in many levels one block is thinner than the rest and carries no load: it is loose.

## Design

- **Seeded, deterministic variation per level** (`towerLayout` in `src/sim/tower-status.ts`). A
  small PRNG (mulberry32) with a fixed seed picks, for each level, one of four patterns: all
  three blocks full thickness, or one block (left edge, middle, or right edge) thinner by
  0.1–0.3 mm. Only these patterns are used so the level above always rests on either both edge
  blocks or on two side-by-side blocks that include the middle one: its centre of mass is always
  over its support and the tower never rocks on a single block.
- Each level rests on the thickest block(s) of the level below: a level's base height is the sum
  of the thickest block of every level below it, and each block's centre is half its own
  thickness above that base. Nothing is built overlapping or floating.
- `TowerBlockPlacement` gains `thicknessMm` (real units stay at the definition layer);
  `mapBlockToSim(thicknessMm)` builds that block's params (mass, inertia, half extents). The
  params flow to the renderer per stick already, so drawn blocks match.
- The same seed is used every time, so a tower is the same on every Reset, share link and test.

## Assumptions

- "Some blocks loose" is met by a thinner block in roughly three levels of four; the exact
  pattern is fixed by the seed.
- "Place on top" and turns/players (optional in the issue) are out of scope.

## Phase 1 — Varied layout

- [ ] `towerLayout`: seeded per-level pattern, per-block `thicknessMm`, stacked heights.
- [ ] `mapBlockToSim(thicknessMm)`; `buildTower` uses each placement's thickness.

## Phase 2 — Tests (`src/sim/block-tower.test.ts`)

- [ ] Layout: deterministic; every thickness in [14.7, 15] mm; at most one thinner block per
      level, never leaving a lone supporting block; each level's base is the top of the
      thickest block below; at least some lower levels (1–6) have a loose block.
- [ ] Block params: mass ρ·L·w·t and half extents follow the block's own thickness.
- [ ] Existing: the tower stands still for 5 s (drift, kinetic energy, no sinking).
- [ ] New: a loose block in a lower level (≤ level 6) comes out with default 10 mN·s pokes
      within the poke budget, and the tower keeps standing.

## Phase 3 — Independent review

- [ ] A separate agent reviews the full diff (correctness, security, performance,
      accessibility); address significant findings or record why not.

## Phase 4 — Verification

- [ ] `npm run verify` passes; the block tower e2e spec passes.
