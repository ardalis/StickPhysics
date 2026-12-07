# Issue #180 — Show the block tower's game status near the view on phones

Issue: https://github.com/ardalis/StickPhysics/issues/180 (follow-up to #176 and #178)

On phones the block tower's status line (`#game-status`, created by `src/ui/help.ts` under the
Scene select) is inside the drawer, so a player can't see it in the view.

## Approach

The quick bar already mirrors the settings panel's `#status` into its own `#quick-status` line
(`aria-hidden`). It also relays the panels' live regions through one `#quick-announcer` while
their panel is not rendered. The game status works the same way:

- A second mirrored line, `#quick-game-status` (`aria-hidden="true"`, hidden while empty), shows
  `#game-status`'s text on the quick bar. The quick bar shows only on phones, so wide screens are
  unchanged.
- `#game-status` joins the relay list. With the drawer closed (or showing another panel) the
  region is not rendered, so only `#quick-announcer` speaks. With the Scene panel open, the
  region speaks itself and the relay skips it. One `role="status"` region announces each change.
- `#game-status` is created by `createHelp`, so `bindQuickBar()` now runs after `createHelp` in
  `main.ts`. The quick bar looks the element up as optional, as it does for its other relayed
  regions.

Assumption: the drawer measures the quick bar's height with a ResizeObserver, so an extra line
moves the drawer up with no further change.

## Phase 1 — Implementation

- [ ] `index.html`: add `#quick-game-status` to the quick bar.
- [ ] `src/ui/quick-bar.ts`: mirror `#game-status` text into it (MutationObserver on text), and
      add `#game-status` to the relayed live regions.
- [ ] `src/main.ts`: bind the quick bar after `createHelp`.

## Phase 2 — Tests

- [ ] E2E `@mobile` (`e2e/mobile.spec.ts`): pick the block tower with the drawer, close the
      drawer. The quick bar's game status shows `0 blocks pulled. The tower is standing.` and is
      in the viewport. Choosing another scene hides it again.
- [ ] No unit test: the mirroring is DOM wiring, and `src/ui/` has no DOM test harness.
      The behaviour is covered end to end.

## Phase 3 — Independent review

- [ ] A separate agent reviews the diff (correctness, accessibility (no double announcement),
      performance, security). Address significant findings.

## Phase 4 — Verification

- [ ] `npm run verify` passes. `e2e/mobile.spec.ts` and `e2e/block-tower.spec.ts` pass.
