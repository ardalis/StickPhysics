# Issue #112: First-time use help

https://github.com/ardalis/StickPhysics/issues/112

## Decisions and assumptions

- The welcome dialog is a native `<dialog>` opened with `showModal()`: the browser makes the rest
  of the page inert, sets `aria-modal`, and fires `cancel` on Escape. We add `aria-modal="true"`
  explicitly, a Tab/Shift+Tab focus wrap, and restore focus to the element that had it.
- All help markup is built in `src/ui/help.ts` (one module, one CSS block at the end of
  `style.css`), so `index.html` is untouched and the merge with #111 (mobile layout) stays easy.
- Seen flag: `localStorage['stickphysics.welcome-seen'] = '1'`, every access in try/catch. With no
  storage the dialog still shows on each visit and closes normally; it never blocks the app.
- The dialog does not open by itself when the page opens a share link (`#scene=`): the visitor
  came for that scene, and a starting point would replace it. The flag stays unset, so their next
  plain visit gets the welcome. Help is one click away.
- Starting points: "Bend and release a stick" → Three-point bend, "Explode a stick bomb" → Woven
  bomb (3 × 3), "Build your own" → Stick bomb builder. Each selects the preset (and builds it once
  the engine is ready) and closes the dialog.
- Contextual hints: a per-mode hint under the Scene select says what to do next in that mode. The
  builder keeps its existing empty-state `.hint` (`#builder-empty`).
- The persistent Help button ("?", 44 px) floats bottom-right on wide screens (the debug overlay
  moves up above it) and top-right on narrow ones, where the settings column is inset to make room
  beside it. #111 may move it when it reworks the phone layout.
- Keys pressed inside the dialog do not reach the page's keyboard shortcuts.
- E2E: `playwright.config.ts` presets the seen flag through `use.storageState`, so existing specs
  never see the dialog; `e2e/help.spec.ts` clears it with `test.use({ storageState: ... })`.

## Phase 1: Pure logic (unit tested)

- [x] `src/ui/first-visit.ts`: storage key, `shouldShowWelcome(storage, hash)`, `markWelcomeSeen`,
      `modeHint(preset)`, starting points list; all storage errors swallowed.
- [x] `src/ui/first-visit.test.ts`: storage present/absent/throwing, share-link hash, hints for
      every preset, starting points map to real presets.

## Phase 2: Dialog and Help button

- [x] `src/ui/help.ts`: builds the dialog (labelled title, intro, starting points, how-to sections
      for press points, builder, triggering, camera), close button, Escape, click outside, focus
      wrap and return, Help button, mode hint element.
- [x] Wire in `src/main.ts`: choose preset callback, mode hint on scene attach.
- [x] CSS block in `src/style.css`: phone widths fit the viewport, scroll inside, 44 px close.

## Phase 3: E2E

- [x] Config presets the seen flag for all existing specs.
- [x] `e2e/help.spec.ts`: first visit shows it; close button, Escape and click outside dismiss it;
      reload does not show it again; Help reopens it; each starting point lands in its mode;
      focus returns to Help; phone viewport fits with a 44 px close target.

## Phase 4: Review

- [x] Independent review agent (fresh context) over the full diff: correctness, a11y, security,
      performance, regressions. Address significant findings.

## Phase 5: Verification

- [x] `npm run verify` passes.
- [x] `npm run test:e2e` passes.

## Review findings

Fixed:

- Wide screens: the Help button covered the Stick panel's bottom when it was at full height; the
  panel now always leaves room for the button.
- The starting-point e2e checks the exact hint for the chosen scene, not just a non-empty one.
- The "chosen before the engine is ready" e2e holds the WASM back with `page.route`, so it always
  exercises the not-ready path.
- "Moving around" also explains the touch gestures (OrbitControls' defaults).
- Dropped redundant `#app:has(.help-button)` selectors.

Not changed:

- The scene hint adds a few lines to the settings panel, which already scrolls. The settings and
  simulation panels overlapping at short window heights predates this change and is part of the
  layout work in #111.
- The Help button shows "?" and is named "Help" (`aria-label`, plus a `title` tooltip). "?" is a
  conventional help symbol; a visible text label would cost space on phones.
