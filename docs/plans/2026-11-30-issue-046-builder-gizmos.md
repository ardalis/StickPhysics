# Issue #46: Builder: drag gizmos to move and rotate sticks in the 3D view, with snapping

Issue: <https://github.com/ardalis/StickPhysics/issues/46> (part of story #3, split out of #12).
Branch: `feat/46-builder-gizmos`.

## Context

The builder edits a plain `SceneDescription` and rebuilds the world (new Jolt world, new meshes)
on each edit. #12 shipped numeric fields with keyboard nudges; this adds direct manipulation in
the 3D view. The view renders on demand (#44), so every visible change must `requestRender`.

## Decisions and assumptions

- **Custom minimal gizmo, not `TransformControls`.** The stick meshes are deformed in world
  space every frame (`StickMeshDeformer`), not posed by an `Object3D` transform, and the two
  rotations the description has do not share one space: turn is about the _world_ vertical,
  tilt about the stick's _own_ width axis. `TransformControls` shows one space at a time and
  owns its own pointer listeners, which would also have to be kept from fighting picking and the
  poke tool. A small gizmo in `src/render/gizmo.ts` with four handles is less code to reason about.
- **Handles** (only on the selected stick, only while it is **held** and the builder is
  **building**; a released stick is wherever the simulation put it):
  - _Move_: drag the stick itself. It slides in the horizontal plane through the point grabbed.
  - _Lift_: a vertical arrow above the centre; drags in the vertical plane facing the camera.
  - _Turn_: a horizontal ring around the centre (radius 1.15 × half length).
  - _Tilt_: a protractor half-ring in the stick's vertical plane (its width axis is the normal).
  - Woven scenes: lift and tilt are hidden (the weave sets them, as the fields already say).
- **Snapping** (pure math in `src/ui/gizmo-drag.ts`, unit tested): absolute values snap to
  10 mm in x/z, 5 mm of lift, 15° of turn and tilt (the step grid the coarse nudges already
  use is 10 mm / 5 mm; 15° matches common modelling tools and gives clean 45°/90° crossings).
  A "Snap drags" checkbox in the Build panel (on by default) toggles it; holding **Shift**
  drags freely. When snapping is on, the rings carry tick marks at the 15° steps.
- **One drag = one undo step, rebuilt on release.** Each pointer move commits through the
  builder's `commit` with coalesce key `<id>:gizmo` and the rebuild deferred; release ends the
  coalescing run (`breakCoalescing`) and rebuilds once. During the drag the stick's mesh is
  moved rigidly (a matrix from the built pose to the dragged pose) so the user sees it move
  without rebuilding the world; the panel fields follow live. A failed rebuild discards the
  whole drag. **Escape** cancels a drag (its step is discarded; nothing to rebuild).
- **No fighting OrbitControls**: the gizmo listens in the capture phase (like the poke tool),
  disables the controls while dragging and captures the pointer. The poke tool, when on, takes
  precedence. A press that does not move past the click slop is not an edit.
- Values are clamped to the description's limits (±900 mm, lift ≥ 0, height ≤ 100 cm,
  tilt ±90°) so a drag never produces a refused edit.
- Undo/redo shortcuts are ignored while a drag is in progress.
- **Keyboard parity**: unchanged, the numeric fields cover every handle.
- Release announces the result in the status line ("Moved Stick 2 to X 30 mm, Z 0 mm.").

### Interaction design (frontend-design pass)

Subject: a workbench for popsicle-stick bombs. The handles borrow from the bench: a ruler-ticked
turntable ring, a goldenrod protractor for tilt, a graphite lift arrow. Colours avoid the
meanings already taken in the view (birch sticks, blue selection, orange/red tension, cyan slip
glow, magenta overlap):

| Token        | Hex       | Use                                            |
| ------------ | --------- | ---------------------------------------------- |
| turn         | `#7ab0ff` | turntable ring (relates to the blue selection) |
| tilt         | `#e8a800` | protractor half-ring (goldenrod)               |
| lift         | `#39414d` | lift arrow (graphite)                          |
| idle opacity | 0.7       | handles at rest                                |
| hot opacity  | 1.0       | hovered or dragged handle                      |

Handles draw over the sticks (no depth test) so they are never lost inside a bomb. Cursors:
`grab`/`grabbing` on the stick and the rings, `ns-resize` on the lift arrow. One bold element:
the protractor's ticks; everything else stays thin and quiet. A first screenshot showed pale
yellow and white handles washing out on the light ground, so they were deepened.

Hit order: knobs first, then the stick itself, then the rest of the rings and the arrow. Seen
from above, the tilt arc lies right over the stick, and grabbing the stick matters more.

## Phases

### 1. Snapping math (TDD)

- [x] `src/ui/gizmo-drag.ts`: `snapTo`, `GIZMO_SNAP`, `gizmoPosePatch(stick, drag, snap)` for
      move / lift / turn / tilt (clamped, tilt keeps lift), and `gizmoDragMessage`.
- [x] `src/render/gizmo-math.ts`: plane angles for turn and tilt, angle wrapping.
- [x] Unit tests: `gizmo-drag.test.ts`, `gizmo-math.test.ts`.

### 2. Gizmo in the view

- [x] `src/render/gizmo.ts`: handle meshes, hover, drag with ray-plane math, Escape, pointer
      capture, OrbitControls off while dragging, rigid preview of the stick mesh, `requestRender`.
- [x] `SceneHandle.setGizmo(target | undefined)`.

### 3. Builder wiring

- [x] Builder computes the gizmo target (selected, held, building), commits each move coalesced
      with the rebuild deferred, rebuilds on release, cancels on Escape; ignores undo mid-drag.
- [x] "Snap drags" checkbox and hint in the Build panel; `main.ts` wiring.
- [x] Test hook: `builder.snapDrags`.

### 4. E2E

- [x] `e2e/builder.spec.ts`: drag a held stick with the mouse; the pose moves by the drag and
      snaps to 10 mm; one Undo reverts it.

### 5. Independent review

- [ ] A separate agent reviews the full diff (correctness, requirements, tests, security,
      performance, accessibility).
- [ ] Address significant findings; record any not addressed here.

### 6. Verification

- [ ] `npm run verify` and `npm run test:e2e` pass; merge `origin/main` first.
