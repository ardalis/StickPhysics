# Issue #191: Block tower poke tool doesn't move any blocks

Issue: https://github.com/ardalis/StickPhysics/issues/191 (no body; title only)

## Root cause

A click with the Poke tool pushes along the camera's view ray (`pokeDirection` in
`render/scene.ts`). From the tower's starting view (`TOWER_HOME_CAMERA`, a high corner) that ray
points 15–45 % downward, into the tower, and mostly _across_ the block, into its neighbours. The
downward part presses the block onto the one below and the sideways part pushes the whole level,
so friction eats the push.

Measured headless (default 10 mN·s, one poke, 1 s later; scratch probe, not committed):

| Block           | Along view ray | Along the block's length |
| --------------- | -------------- | ------------------------ |
| level-3 middle  | 0.01 mm        | 0.8 mm                   |
| level-9 middle  | 0.05 mm        | 25.6 mm                  |
| level-15 middle | 3.5 mm         | 36.4 mm                  |
| level-9 side    | 0.05–1.3 mm    | 3.6–4.2 mm               |

Keyboard play (#178) already pushes along the block's length (`towerPushDirection`), which is
why it works and the pointer does not.

## Assumptions

- In the tower game the only useful push is along a block's length, so a pointer poke on a tower
  block (click _or_ drag) is turned onto the block's horizontal long axis, in the direction of
  the click/drag (sign from its dot product with the axis). A block standing on end (no
  horizontal axis) is pushed horizontally the way the pointer asked.
- The rod (#125) aims the same way the push goes, so what is drawn matches what happens.
- Other presets are unchanged.

## Phase 1: headless direction helper (TDD)

- [x] `towerPointerPushDirection(rotation, asked)` in `src/app/tower-poke.ts`.
- [x] Unit tests in `src/app/tower-poke.test.ts`: corner-view ray onto an x block and a z block,
      sign follows the asked direction, a turned block, an upright block, a straight-down ask.

## Phase 2: wire it into the pointer poke

- [x] Optional `aim(source, direction)` on `PokeTool` (`render/scene.ts`), applied to the rod's
      hover/press aim and to the click/drag direction sent with the poke.
- [x] `main.ts` supplies `aim` for the block tower from the block's pose.
- [x] Help text (help dialog, tower first-visit hint) says a tower poke pushes along the block.

## Phase 3: tests

- [x] Physics regression (Vitest, `src/app/tower-pointer-poke.test.ts`): a single default poke along the
      corner-view ray, turned by the helper, moves a mid-tower block at least several mm, where
      the raw ray moves it well under 1 mm (asserted as ≥ 5 mm and ≥ 10× the raw ray).
- [x] E2E (`e2e/block-tower.spec.ts`): a real pointer click with the Poke tool on a tower block
      sends a horizontal poke along the block's axis.

## Phase 4: review

- [x] Independent review agent (fresh context) of the full diff: correctness, tests, security,
      performance, accessibility. Address significant findings.

## Phase 5: verification

- [x] `npm run verify` clean; `npm run test:e2e -- block-tower` passes.

## Review outcome

An independent review agent found no blocking bugs. Addressed:

- Square-on asks (view facing a block's long side, or a drag across it) no longer pick the sign
  by a coin flip: the push goes in from the end the poke landed nearer (`offset`, unit-tested).
- The headless test no longer asserts the bug on its own; it compares the turned push with the raw
  ray, with named, justified thresholds.
- Dropped an unneeded `RemoteStick` cast in `main.ts`; clearer help text; this plan updated.

Not addressed here, deliberately:

- Low and outer blocks still slide only ~1–5 mm per default poke (they carry more load): filed
  as #193.
- The tower's "Poke selected stick" button still pokes straight down: pre-existing, filed as #194.
- The rod lying along a top/side face when a block is clicked there is cosmetic; the push still
  goes along the block. Small per-pointermove allocations in `aim` are negligible next to the
  raycast already done there.
- The e2e test checks the block's motion rather than exposing the poke direction in the test
  hook; the motion (along −x, on its level) is what the bug was about.
