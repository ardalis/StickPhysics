# Issue #169: Clean image capture (Photo Booth)

Issue: https://github.com/ardalis/StickPhysics/issues/169
Branch: `feat/169-clean-image-capture`

## Goal

Capture the sticks from the current camera angle with no background, keep the last 10
captures in a local "Photo Booth", and download one or several in a web or print size and a
common format.

## Decisions and assumptions

The issue leaves these open; recorded here rather than chosen silently.

1. **What a capture shows.** The stick and box views only, from the current camera with its
   current perspective. The ground, grid, background, press points, poke rod and builder gizmo
   are hidden. Sticks keep the colours they are drawn with (tension colours, and the builder's
   selection or overlap colour if one is shown).
2. **Framing.** The capture is cropped to the sticks: their vertices are projected with the
   view's camera and the bounding box (plus a 4 % margin) becomes a `setViewOffset` window, so
   the sticks fill the image at full resolution however far the camera is zoomed out. If any
   vertex is behind the camera, or the box is degenerate, the whole view is captured.
3. **Stored resolution.** Always store one high resolution master (long edge 3000 px, capped by
   the GPU's limits) as a lossless PNG with transparency, plus a small thumbnail. Downscaling
   and format conversion happen at download time (the issue's "always store in a higher res
   format" option).
4. **Storage.** IndexedDB (blobs; ten 3000 px PNGs can exceed `localStorage`'s ~5 MB). Where
   IndexedDB is unavailable, the Photo Booth works for the session in memory and says so.
   The newest 10 are kept; taking an 11th drops the oldest.
5. **Download choices.** Quality: _Web_ (long edge 1200 px) or _Print_ (full master, 3000 px ≈
   10 in at 300 dpi). Format: PNG (transparent), WebP (transparent, smaller) or JPEG (white
   background). The last choice is remembered in `localStorage` as the default. A browser that
   cannot encode WebP gets PNG, and the status line says so.
6. **Several images** download as one `.zip` (a small store-only zip writer, no dependency), so
   the browser does not prompt for multiple downloads.
7. **Rendering.** A second, lazily created `WebGLRenderer` (alpha, antialias,
   `preserveDrawingBuffer`) renders the shared scene into its own canvas, so the main canvas
   (opaque, render-on-demand) is untouched. It is kept for later captures, recreated if its
   context is lost, and disposed with the scene.
8. **UI.** Two round buttons beside the Help button: a camera (Take snapshot) and a gallery
   (Photo Booth, with a count). The Photo Booth is a modal `<dialog>` built like the Help
   dialog: thumbnails with a checkbox and a Delete button each, Select all, Quality and Format
   selects, Download selected, and Clear Photo Booth (with a confirm).

## Phase 1: Pure helpers (unit tested)

- [x] `src/render/capture-frame.ts`: `captureFrame(points, view, maxLongEdge, …)` → view offset
      window and output size. Tests: `capture-frame.test.ts` (crop to points, margin, aspect,
      long-edge scaling, cap, fallbacks).
- [x] `src/app/photo-booth.ts`: formats, quality presets, `downscaleSize`, file names,
      preferences parse/save, `keepNewest`, in-memory store. Tests: `photo-booth.test.ts`.
- [x] `src/app/zip.ts`: CRC-32 and a store-only zip writer. Tests: `zip.test.ts` (known CRCs,
      header fields, central directory, round trip of names and data).

## Phase 2: Capture and storage

- [x] `SceneHandle.capture()` in `src/render/scene.ts`: hide non-stick objects, frame, render on
      the capture renderer, return PNG master and thumbnail blobs.
- [x] `src/app/photo-booth-db.ts`: IndexedDB store (list newest first, add with pruning,
      delete, clear).

## Phase 3: UI and wiring

- [x] `src/ui/photo-booth.ts`: buttons, dialog, toasts, downloads (re-encode with canvas).
- [x] `src/main.ts` wiring; styles in `style.css` / `mobile.css` (wide, narrow and phone layouts).

## Phase 4: End-to-end tests

- [x] `e2e/photo-booth.spec.ts`: take a snapshot → thumbnail appears; survives a reload; download
      one (PNG signature, file name) and several (zip); delete one; clear all; the 11th drops the
      oldest; format preference remembered.

## Phase 5: Review

- [ ] Independent review of the full diff by a separate agent with fresh context.
- [ ] Address all significant findings (or record why not).

## Phase 6: Verify

- [ ] `npm run verify` passes (typecheck, lint, format, unit tests, build).
- [ ] `npx playwright test e2e/photo-booth.spec.ts` (plus layout/help/mobile specs touched by the
      new buttons) pass.
