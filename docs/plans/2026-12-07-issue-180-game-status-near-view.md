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
  `main.ts`. The quick bar requires the element, so a wrong order fails loudly.

Assumption: the drawer measures the quick bar's height with a ResizeObserver, so an extra line
moves the drawer up with no further change.

## Phase 1 — Implementation

- [x] `index.html`: add `#quick-game-status` to the quick bar.
- [x] `src/ui/quick-bar.ts`: mirror `#game-status` text into it (MutationObserver on text), and
      add `#game-status` to the relayed live regions.
- [x] `src/main.ts`: bind the quick bar after `createHelp`.

## Phase 2 — Tests

- [x] E2E `@mobile` (`e2e/mobile.spec.ts`): pick the block tower with the drawer, close the
      drawer. The quick bar's game status shows `0 blocks pulled. The tower is standing.` and is
      in the viewport. Choosing another scene hides it again.
- [x] No unit test: the mirroring is DOM wiring, and `src/ui/` has no DOM test harness.
      The behaviour is covered end to end.

## Phase 3 — Independent review

- [x] A separate agent reviews the diff (correctness, accessibility (no double announcement),
      performance, security). Address significant findings.

## Phase 4 — Verification

- [x] `npm run verify` passes. `e2e/mobile.spec.ts` and `e2e/block-tower.spec.ts` pass.

## Review notes

The independent review found no significant issues. Its nits:

- Done: `#game-status` is looked up with `requireElement`, not as optional, so binding the quick
  bar before `createHelp` throws instead of silently dropping the line and the relay.
- Not done: an e2e check that the relay reaches `#quick-announcer`. The first status may be
  announced by either region, depending on whether the tower loads before the drawer closes, and
  Reset at 0 pulled doesn't rewrite the status. A deterministic check needs a full block pull
  (up to 60 s) with the drawer closed. The relay is the existing mechanism (#111), and this change
  only adds `#game-status` to its list.
- Not done: making `#quick-game-status` readable in screen-reader browse mode. It follows
  `#quick-status`, which is also `aria-hidden`. Changing that is a design choice for both lines.
