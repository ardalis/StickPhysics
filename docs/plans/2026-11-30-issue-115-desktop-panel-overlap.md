# Issue #115 — Desktop: simulation controls overlap the scene settings panel

Issue: https://github.com/ardalis/StickPhysics/issues/115 · Branch: `fix/115-desktop-panel-overlap`

## Problem

`.settings-panel { max-height: calc(100% - 17.5rem) }` guesses the simulation panel's height.
Measured on main (Chromium, welcome dismissed): the sim panel is 300 px (18.75rem) tall, so at
1280×720, 1366×768 and 1024×600 it covers the bottom 76 px of the settings panel (Slow motion,
Surface, Gravity). The height also changes when the replay controls show or buttons wrap.

## Decision

Measure the sim panel instead of guessing. A small layout binder (`src/ui/panel-layout.ts`)
watches `#sim-panel` with a `ResizeObserver` and writes its border-box height to the
`--sim-panel-height` custom property on `#app`. The settings panel's max-height becomes
`100% − top gap − bottom gap − gap between the panels − its own padding − --sim-panel-height`,
so the two always keep a 0.5rem gap and the settings panel scrolls internally when short.
The fallback for the property stays the old 17.5rem estimate (before the observer's first call).

Rejected: moving the sim panel into a shared flex column with the settings panel — it changes the
DOM order (tab and screen-reader order: settings → stick → sim) or requires restructuring
`.panel-stack`, which phones (#111, `mobile.css`) rely on as `display: contents`. CSS anchor
positioning can't size `max-height`.

Phones: `mobile.css` already overrides the settings panel's `max-height` (drawer); the variable
is ignored there.

## Phases

### 1. Implement

- [x] Baseline screenshots at 1280×720, 1366×768, 1024×600, 1920×1080
- [x] `src/ui/panel-layout.ts`: ResizeObserver → `--sim-panel-height` on `#app`; wired in `main.ts`
- [x] `style.css`: settings panel max-height from the variable

### 2. Tests

- [x] e2e (`chromium` project, `e2e/layout.spec.ts`): at 1280×720 and 1024×600 the settings and
      sim panels' boxes do not intersect, the bottom settings controls (Gravity, Reset view) are
      reachable by scrolling within the panel, and showing the replay controls keeps them apart
- [x] Mobile projects (`mobile-portrait`, `mobile-landscape`) still pass

### 3. Screenshots

- [x] After screenshots at the four sizes, inspected

### 4. Independent review

- [ ] Separate agent reviews the diff (correctness, regressions incl. phones, a11y, perf)
- [ ] Address significant findings

### 5. Verification

- [ ] `npm run verify` and `npm run test:e2e` pass; CI green
