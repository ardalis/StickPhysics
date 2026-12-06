# Issue #171: Clean captures leave out builder selection, overlap and slip highlights

Issue: https://github.com/ardalis/StickPhysics/issues/171
Branch: `feat/171-clean-capture-colours`
Follow-up to #169 (`docs/plans/2026-12-06-issue-169-clean-image-capture.md`, decision 1).

## Goal

A clean capture (`SceneHandle.capture()`, `src/render/scene.ts`) shows every stick in its
relaxed base colour plus the tension colours, with no slip glow, whatever the builder has
selected or flagged as overlapping. The view itself is unchanged by a capture.

## Decisions and assumptions

1. **Base colour** is the colour a stick view was created with (`addStickView`'s `color`,
   birch for every caller today). `setColor` changes only the shown relaxed colour; the base is
   remembered apart from it.
2. **Tension colours are kept**: the capture repaints the vertex colours from the stress ratios
   the colorizer already holds (no new pose read), with the base colour as the relaxed stop.
   A new `TensionColorizer.repaint(colors)` does that without recomputing ratios.
3. **Only views that differ are touched**: a view whose shown colour is its base colour and
   that does not glow is left alone, so a capture of a plain preset does no extra work.
4. **Restore before returning**: right after the capture render, the shown colour is put back,
   its vertex colours repainted, and the glow intensity restored, so the view's next frame
   draws as before. The main canvas is not redrawn (render-on-demand unchanged); the vertex
   colour attribute's version is bumped, so the view's renderer uploads the restored colours on
   its next draw (each renderer tracks attribute versions on its own).
5. Box views (`addBoxView`) have no highlights and are left alone.

## Phase 1: Colorizer repaint (unit tested)

- [x] `TensionColorizer.repaint(colors)`: writes colours for the held ratios with the current
      stops; does nothing before the first colorize. Tests in `tension-colors.test.ts`: after
      `setRelaxedColor`, repaint writes the new relaxed colour where unstressed and the same
      tension colours where stressed; ratios unchanged; no-op before any colorize.

## Phase 2: Capture without highlights

- [x] Stick views remember `baseColor` (linear RGB) beside the shown relaxed colour.
- [x] `capture()` swaps highlighted views to base colour and emissive 0 around the capture
      render, and restores them in the same `finally` that restores visibility (visibility and
      background first).

## Phase 3: End-to-end tests

- [x] `e2e/photo-booth.spec.ts`: in the builder, two overlapping sticks (one magenta, the selected
      one blue, not held so no gizmo): the capture's master has no opaque pixel with blue above
      0.8 × red (birch, its shadows and the tension colours stay well under). Written first and
      seen to fail (every pixel bluish) before Phase 2.
- [x] Same test: a redraw forced after the capture (resize away and back, waiting for a drawn
      frame each time) is pixel for pixel the same as one forced before it, with the capture
      buttons and toast hidden.
- [x] Both halves checked against mutations: skipping the swap fails the master check; restoring
      to the base colour fails the redraw comparison (7502 pixels differ).

## Phase 4: Review

- [x] Independent review of the full diff by a separate agent with fresh context (correctness,
      security, performance, accessibility). No code bugs found.
- [x] Findings:
  - Fixed: the view-side check was vacuous (the gizmo ring and the beige background also pass a
    "bluish" test); replaced by the before/after redraw comparison above. Two quick resizes
    coalesce in the ResizeObserver and draw nothing, so each resize now waits for a frame.
  - Fixed: overlap magenta now covered (two overlapping sticks), with a stricter colour test.
  - Fixed: restore puts back the background and hidden objects before repainting the sticks.
  - Not done: no e2e for the slip glow. It needs a stick flagged as slipping with stability
    tracking on, which is timing-dependent; the glow goes through the same path (the capture
    sets `emissiveIntensity` 0 for every glowing view and restores it from `view.glowing`).
  - Follow-up issue: `e2e/photo-booth.spec.ts` has a literal NUL byte (from #169), so git shows
    it as binary (#173).

## Phase 5: Verify

- [x] `npm run verify` passes (typecheck, lint, format, unit tests, build).
- [x] The full Playwright suite passes.
