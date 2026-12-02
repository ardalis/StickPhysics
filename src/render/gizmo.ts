import * as THREE from 'three';
import { lengthFromSim, lengthToSim } from '../sim/units';
import { holdCamera, releaseCamera, type CameraInputSwitches } from './camera-hold';
import { pickNear, TOUCH_PICK_RADIUS_PX } from './touch-pick';
import {
  AngleSweep,
  tiltAngleOf,
  turnAngleOf,
  type GizmoDrag,
  type GizmoHandle,
  type GizmoPose,
  type GizmoTarget,
} from './gizmo-math';

/**
 * The builder's drag gizmo (#46): handles on the selected stick for moving and rotating it in
 * the 3D view.
 *
 * - **Move**: drag the stick itself; it slides in the horizontal plane through the point grabbed.
 * - **Lift**: the graphite arrow above its centre; drags in the vertical plane facing the camera.
 * - **Turn**: the ring around it, a turntable about the vertical.
 * - **Tilt**: the goldenrod protractor arc in the stick's own vertical plane.
 *
 * A press on a handle stops the orbit controls moving the camera until release and captures the
 * pointer, so a drag never also moves the camera; its listeners run in the capture phase, before
 * OrbitControls'. A mouse turns the controls off. A finger turns off only their rotation, zoom and
 * pan (#127, #150; camera-hold.ts), so OrbitControls still tracks it (one finger only rotates, so it
 * does nothing, and a wheel, mouse drag or arrow key cannot move the camera either): if a second
 * finger lands, the pinch guard ends the drag and OrbitControls pinches with both, as for a touch
 * poke (#116). While a drag runs, the stick's mesh is moved rigidly from where it was built to
 * where the drag puts it (a matrix on the mesh), so nothing is rebuilt until the release: the
 * target's `end` does that. Escape cancels a drag. Every visible change asks for a redraw (#44).
 *
 * The handles draw over everything (no depth test), so they are never lost inside a bomb.
 */

/** What the gizmo needs from the scene. */
export interface GizmoContext {
  readonly scene: THREE.Scene;
  readonly camera: THREE.Camera;
  readonly canvas: HTMLCanvasElement;
  readonly controls: CameraInputSwitches;
  readonly raycaster: THREE.Raycaster;
  /** Aims `raycaster` through the pointer. */
  setRay(event: PointerEvent): void;
  /** Aims `raycaster` through a point on the page, CSS px. */
  aimAt(x: number, y: number): void;
  requestRender(): void;
  /** The mesh of this stick view (an `addStickView` handle), if it is still shown. */
  meshOf(view: object): THREE.Mesh | undefined;
  /** Every stick mesh, to tell which stick is in front. */
  stickMeshes(): THREE.Object3D[];
  /** Whether presses on the sticks are not the gizmo's now (the poke tool owns them, or two
   *  fingers are down: a pinch). */
  blocked(): boolean;
  /** Keeps the press from also counting as a click (which would pick a stick). */
  cancelClick(): void;
  /** A press that moves less than this is a click, not a drag, px. */
  readonly clickSlopPx: number;
}

export interface Gizmo {
  /** Shows the gizmo on `target`, or hides it. Abandons a drag in progress (no `end`). */
  set(target: GizmoTarget | undefined): void;
  readonly dragging: boolean;
  /** Ends a drag in progress, keeping what it did (a second finger landed: a pinch, #111). */
  endDrag(): void;
  dispose(): void;
}

/** Handle colours: chosen apart from birch, the blue selection, tension, slip glow, overlap. */
const TURN_COLOR = 0x7ab0ff;
const TILT_COLOR = 0xe8a800;
const LIFT_COLOR = 0x39414d;
const IDLE_OPACITY = 0.7;
const HOT_OPACITY = 1;
/** Draw after the scene, over it. */
const RENDER_ORDER = 10;
/** The turn ring's radius, as a multiple of the stick's half length; the tilt arc's. */
const TURN_RADIUS = 1.15;
const TILT_RADIUS = 0.9;

const CURSORS: Record<GizmoHandle, { hover: string; drag: string }> = {
  move: { hover: 'grab', drag: 'grabbing' },
  lift: { hover: 'ns-resize', drag: 'ns-resize' },
  turn: { hover: 'grab', drag: 'grabbing' },
  tilt: { hover: 'grab', drag: 'grabbing' },
};

const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const toRender = (sim: number) => lengthFromSim(sim);
const toSim = (render: number) => lengthToSim(render);

/** The stick's orientation (`stickRotation`): yaw about world y after tilt about its z. */
function poseQuaternion(pose: GizmoPose, out: THREE.Quaternion): THREE.Quaternion {
  const tilt = new THREE.Quaternion().setFromAxisAngle(Z_AXIS, pose.tilt);
  return out.setFromAxisAngle(Y_AXIS, pose.yaw).multiply(tilt);
}

function poseMatrix(pose: GizmoPose, out: THREE.Matrix4): THREE.Matrix4 {
  const position = new THREE.Vector3(toRender(pose.x), toRender(pose.y), toRender(pose.z));
  return out.compose(
    position,
    poseQuaternion(pose, new THREE.Quaternion()),
    new THREE.Vector3(1, 1, 1),
  );
}

interface HandleParts {
  readonly handle: GizmoHandle;
  /** What shows (opacity changes when hot). */
  readonly materials: readonly (THREE.MeshBasicMaterial | THREE.LineBasicMaterial)[];
  /** Invisible, larger, raycast: easier to hit than the thin handle. */
  readonly pick: THREE.Mesh;
  /** The handle's knob (or arrow head): hit before the stick, which is hit before `pick`. */
  readonly knob: THREE.Mesh;
}

interface Drag {
  readonly handle: GizmoHandle;
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
  readonly plane: THREE.Plane;
  readonly start: THREE.Vector3;
  readonly sweep: AngleSweep | undefined;
  readonly mesh: THREE.Mesh | undefined;
  moved: boolean;
  /** Grabbed by a finger near the handle, not on it (#117): never a click as well. */
  readonly near: boolean;
  /** A finger's drag: only rotation is off, and OrbitControls tracks the finger too (#127). */
  readonly touch: boolean;
  last?: GizmoDrag;
  free: boolean;
  /** A move waiting for the next animation frame (moves are applied once per frame). */
  frame: number | undefined;
}

export function createGizmo(ctx: GizmoContext): Gizmo {
  const { canvas, camera, controls, raycaster } = ctx;
  let target: GizmoTarget | undefined;
  let group: THREE.Group | undefined;
  /** World-aligned (not turned with the stick): the turn ring's ticks mark absolute angles. */
  let fixedGroup: THREE.Group | undefined;
  let tiltKnob: THREE.Object3D | undefined;
  let parts: HandleParts[] = [];
  let disposables: { dispose(): void }[] = [];
  let hot: GizmoHandle | undefined;
  let drag: Drag | undefined;
  /** The built pose's matrix, inverted: the mesh's displacement starts from it. */
  const builtInverse = new THREE.Matrix4();
  const scratchMatrix = new THREE.Matrix4();
  const scratchPoint = new THREE.Vector3();

  const handleMaterial = (color: number) => {
    const m = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: IDLE_OPACITY,
      depthTest: false,
      depthWrite: false,
    });
    disposables.push(m);
    return m;
  };
  const pickMaterial = new THREE.MeshBasicMaterial({ visible: false });
  const geometry = <G extends THREE.BufferGeometry>(g: G): G => {
    disposables.push(g);
    return g;
  };
  const mesh = (g: THREE.BufferGeometry, m: THREE.Material) => {
    const object = new THREE.Mesh(geometry(g), m);
    object.renderOrder = RENDER_ORDER;
    return object;
  };
  /** Tick marks every `step` rad from `from` to `to`, in the local xy plane, radius r → r·k. */
  const ticks = (r: number, step: number, from: number, to: number, color: number) => {
    const points: THREE.Vector3[] = [];
    const n = Math.round((to - from) / step);
    for (let i = 0; i <= n; i++) {
      const a = from + i * step;
      // A longer tick every 45°: the angles worth aiming for.
      const k = Math.abs(Math.round(a / (Math.PI / 4)) * (Math.PI / 4) - a) < 1e-6 ? 1.12 : 1.06;
      points.push(
        new THREE.Vector3(r * Math.cos(a), r * Math.sin(a), 0),
        new THREE.Vector3(k * r * Math.cos(a), k * r * Math.sin(a), 0),
      );
    }
    const material = new THREE.LineBasicMaterial({
      color,
      transparent: true,
      opacity: IDLE_OPACITY,
      depthTest: false,
      depthWrite: false,
    });
    disposables.push(material);
    const lines = new THREE.LineSegments(
      geometry(new THREE.BufferGeometry().setFromPoints(points)),
      material,
    );
    lines.renderOrder = RENDER_ORDER;
    return { lines, material };
  };

  const clear = () => {
    if (group) ctx.scene.remove(group);
    if (fixedGroup) ctx.scene.remove(fixedGroup);
    fixedGroup = undefined;
    for (const d of disposables) d.dispose();
    disposables = [];
    parts = [];
    group = undefined;
    tiltKnob = undefined;
    hot = undefined;
  };

  const build = (t: GizmoTarget) => {
    const g = new THREE.Group();
    const h = toRender(t.halfLength);
    const tube = Math.max(0.012 * h, 0.0003);
    const pickTube = 0.09 * h;
    const knob = 0.05 * h;
    const shown = new Set(t.handles);

    if (shown.has('turn')) {
      const r = TURN_RADIUS * h;
      const material = handleMaterial(TURN_COLOR);
      // The ring and its ticks in the local xy plane, laid flat (xz) by the holder.
      const holder = new THREE.Group();
      holder.rotation.x = -Math.PI / 2;
      holder.add(mesh(new THREE.TorusGeometry(r, tube, 6, 96), material));
      const materials: (THREE.MeshBasicMaterial | THREE.LineBasicMaterial)[] = [material];
      if (t.snapAngle !== undefined) {
        // Ticks at the turns a snapped drag lands on, so they stay put while the ring turns.
        const { lines, material: tickMaterial } = ticks(r, t.snapAngle, 0, 2 * Math.PI, TURN_COLOR);
        const flat = new THREE.Group();
        flat.rotation.x = -Math.PI / 2;
        flat.add(lines);
        fixedGroup = new THREE.Group();
        fixedGroup.add(flat);
        ctx.scene.add(fixedGroup);
        materials.push(tickMaterial);
      }
      const pick = mesh(new THREE.TorusGeometry(r, pickTube, 6, 48), pickMaterial);
      holder.add(pick);
      // A knob where the stick's +x end points: the ring turns with the stick.
      const k = mesh(new THREE.SphereGeometry(knob, 12, 8), material);
      k.position.set(r, 0, 0);
      holder.add(k);
      g.add(holder);
      parts.push({ handle: 'turn', materials, pick, knob: k });
    }

    if (shown.has('tilt')) {
      const r = TILT_RADIUS * h;
      const material = handleMaterial(TILT_COLOR);
      // A protractor from −90° to 90° in the stick's vertical (local xy) plane.
      const arc = mesh(new THREE.TorusGeometry(r, tube, 6, 64, Math.PI), material);
      arc.rotation.z = -Math.PI / 2;
      g.add(arc);
      const materials: (THREE.MeshBasicMaterial | THREE.LineBasicMaterial)[] = [material];
      if (t.snapAngle !== undefined) {
        const { lines, material: tickMaterial } = ticks(
          r,
          t.snapAngle,
          -Math.PI / 2,
          Math.PI / 2,
          TILT_COLOR,
        );
        g.add(lines);
        materials.push(tickMaterial);
      }
      const pick = mesh(new THREE.TorusGeometry(r, pickTube, 6, 32, Math.PI), pickMaterial);
      pick.rotation.z = -Math.PI / 2;
      g.add(pick);
      const k = mesh(new THREE.SphereGeometry(knob, 12, 8), material);
      g.add(k);
      tiltKnob = k;
      parts.push({ handle: 'tilt', materials, pick, knob: k });
    }

    if (shown.has('lift')) {
      const material = handleMaterial(LIFT_COLOR);
      const from = 0.2 * h;
      const to = 0.62 * h;
      const head = 0.14 * h;
      const shaft = mesh(
        new THREE.CylinderGeometry(tube * 1.5, tube * 1.5, to - from, 8),
        material,
      );
      shaft.position.y = (from + to) / 2;
      const cone = mesh(new THREE.ConeGeometry(0.05 * h, head, 16), material);
      cone.position.y = to + head / 2;
      const pick = mesh(
        new THREE.CylinderGeometry(pickTube, pickTube, to + head - from, 8),
        pickMaterial,
      );
      pick.position.y = (from + to + head) / 2;
      g.add(shaft, cone, pick);
      parts.push({ handle: 'lift', materials: [material], pick, knob: cone });
    }

    ctx.scene.add(g);
    group = g;
  };

  /** Puts the gizmo at `pose` and, during a drag, the stick's mesh with it. */
  const show = (pose: GizmoPose) => {
    if (!group) return;
    group.position.set(toRender(pose.x), toRender(pose.y), toRender(pose.z));
    group.quaternion.setFromAxisAngle(Y_AXIS, pose.yaw);
    fixedGroup?.position.copy(group.position);
    if (tiltKnob && target) {
      const r = TILT_RADIUS * toRender(target.halfLength);
      tiltKnob.position.set(r * Math.cos(pose.tilt), r * Math.sin(pose.tilt), 0);
    }
    const m = drag?.mesh;
    if (m) {
      m.matrixAutoUpdate = false;
      m.matrix.multiplyMatrices(poseMatrix(pose, scratchMatrix), builtInverse);
      m.matrixWorldNeedsUpdate = true;
    }
    ctx.requestRender();
  };

  const restoreMesh = (m: THREE.Mesh | undefined) => {
    if (!m) return;
    m.matrix.identity();
    m.matrixAutoUpdate = true;
    m.matrixWorldNeedsUpdate = true;
  };

  const setHot = (next: GizmoHandle | undefined) => {
    if (next === hot) return;
    hot = next;
    for (const p of parts) {
      for (const m of p.materials) m.opacity = p.handle === hot ? HOT_OPACITY : IDLE_OPACITY;
    }
    ctx.requestRender();
  };

  /**
   * The handle under the pointer (aim the raycaster first), and the point grabbed on the stick.
   * The knobs come first, then the stick itself, then the rest of the rings and the arrow: seen
   * from above, the tilt arc lies right over the stick, and grabbing the stick matters more.
   */
  const handleUnderRay = (): { handle: GizmoHandle; point?: THREE.Vector3 } | undefined => {
    if (!target || !group) return undefined;
    group.updateMatrixWorld();
    const first = (objects: THREE.Object3D[]) => {
      const hit = raycaster.intersectObjects(objects, false)[0];
      const part = hit && parts.find((p) => p.knob === hit.object || p.pick === hit.object);
      return part && { part, distance: hit.distance };
    };
    const knob = first(parts.map((p) => p.knob));
    if (knob) return { handle: knob.part.handle };
    const stick =
      target.handles.includes('move') && target.view ? ctx.meshOf(target.view) : undefined;
    const front = raycaster.intersectObjects(ctx.stickMeshes(), false)[0];
    if (stick && front?.object === stick) return { handle: 'move', point: front.point.clone() };
    const ring = first(parts.map((p) => p.pick));
    // Another stick in front of the ring's pick volume: a click there selects that stick.
    if (!ring || (front && front.distance < ring.distance)) return undefined;
    return { handle: ring.part.handle };
  };

  /** Where the gizmo's centre shows on the page, CSS px. */
  const screenCentre = (pose: GizmoPose) => {
    const ndc = centreOf(pose).project(camera);
    const rect = canvas.getBoundingClientRect();
    return {
      x: rect.left + ((ndc.x + 1) / 2) * rect.width,
      y: rect.top + ((1 - ndc.y) / 2) * rect.height,
    };
  };

  /**
   * The handle a press at the pointer grabs; leaves `raycaster` aimed through the pointer. A
   * finger that misses everything (handles and sticks) also grabs a ring, the arrow or a knob up
   * to `TOUCH_PICK_RADIUS_PX` away (#117), unless a stick is in front of it there. Only the
   * handles take the extra rays, not every stick; the stick itself is a big enough target.
   */
  const handleAt = (
    event: PointerEvent,
  ): { handle: GizmoHandle; point?: THREE.Vector3; near?: true } | undefined => {
    ctx.setRay(event);
    const exact = handleUnderRay();
    if (exact || event.pointerType !== 'touch' || !target || parts.length === 0) return exact;
    // A finger on a stick (another one, as the gizmo's own would have hit) selects it instead.
    if (raycaster.intersectObjects(ctx.stickMeshes(), false)[0]) return undefined;
    // A ring's angle is measured about the gizmo's centre: a finger too close to it (a ring seen
    // small, zoomed out) would turn the stick by large jumps, so it grabs only the arrow.
    const centre = screenCentre(target.pose);
    const nearCentre =
      Math.hypot(event.clientX - centre.x, event.clientY - centre.y) < TOUCH_PICK_RADIUS_PX;
    const handles = parts
      .filter((p) => !nearCentre || (p.handle !== 'turn' && p.handle !== 'tilt'))
      .flatMap((p) => [p.knob, p.pick]);
    const near = pickNear(event.clientX, event.clientY, event.pointerType, (x, y) => {
      ctx.aimAt(x, y);
      const hit = raycaster.intersectObjects(handles, false)[0];
      const part = hit && parts.find((p) => p.knob === hit.object || p.pick === hit.object);
      if (!hit || !part) return undefined;
      const front = raycaster.intersectObjects(ctx.stickMeshes(), false)[0];
      return front && front.distance < hit.distance ? undefined : part.handle;
    });
    ctx.setRay(event); // the drag starts where the finger is
    return near && { handle: near, near: true };
  };

  /** The plane a drag of `handle` moves in, through `centre` (render m). */
  const dragPlane = (handle: GizmoHandle, centre: THREE.Vector3, grabbed?: THREE.Vector3) => {
    const pose = target!.pose;
    switch (handle) {
      case 'move':
        return new THREE.Plane().setFromNormalAndCoplanarPoint(Y_AXIS, grabbed ?? centre);
      case 'turn':
        return new THREE.Plane().setFromNormalAndCoplanarPoint(Y_AXIS, centre);
      case 'tilt': {
        const normal = new THREE.Vector3(Math.sin(pose.yaw), 0, Math.cos(pose.yaw));
        return new THREE.Plane().setFromNormalAndCoplanarPoint(normal, centre);
      }
      case 'lift': {
        // Vertical, facing the camera as squarely as a vertical plane can.
        const facing = camera.getWorldDirection(new THREE.Vector3()).setY(0);
        if (facing.lengthSq() < 1e-8) facing.set(0, 0, 1);
        return new THREE.Plane().setFromNormalAndCoplanarPoint(facing.normalize(), centre);
      }
    }
  };

  /** The drag so far, sim units, from the point the pointer reaches on the plane. */
  const dragAt = (d: Drag, point: THREE.Vector3, centre: THREE.Vector3): GizmoDrag => {
    const yaw = target!.pose.yaw;
    const off = scratchPoint.copy(point).sub(centre);
    switch (d.handle) {
      case 'move':
        return { handle: 'move', dx: toSim(point.x - d.start.x), dz: toSim(point.z - d.start.z) };
      case 'lift':
        return { handle: 'lift', dy: toSim(point.y - d.start.y) };
      case 'turn':
        return { handle: 'turn', angle: d.sweep!.update(turnAngleOf(off.x, off.z)) };
      case 'tilt':
        return { handle: 'tilt', angle: d.sweep!.update(tiltAngleOf(yaw, off.x, off.y, off.z)) };
    }
  };

  const centreOf = (pose: GizmoPose) =>
    new THREE.Vector3(toRender(pose.x), toRender(pose.y), toRender(pose.z));

  const emit = () => {
    const t = target;
    const d = drag;
    if (!d?.last || !t) return;
    if (d.frame !== undefined) cancelAnimationFrame(d.frame);
    d.frame = undefined;
    const pose = t.drag(d.last, d.free);
    if (pose) show(pose);
  };

  /** Applies the latest move on the next frame: one edit per frame, however fast moves come. */
  const emitSoon = (d: Drag) => {
    d.frame ??= requestAnimationFrame(() => {
      d.frame = undefined;
      if (drag === d) emit();
    });
  };

  /** Stops a drag without telling the target: hidden, replaced, or about to call `end`. */
  const stop = (d: Drag) => {
    if (d.frame !== undefined) cancelAnimationFrame(d.frame);
    d.frame = undefined;
    drag = undefined;
    releaseCamera(controls);
    // OrbitControls captured a finger too: keep that capture, so a pinch the guard handed over
    // still has both fingers (#127). Lifting the finger releases it.
    if (!d.touch && canvas.hasPointerCapture(d.pointerId)) {
      canvas.releasePointerCapture(d.pointerId);
    }
    restoreMesh(d.mesh);
    canvas.style.cursor = '';
  };

  const finish = (commit: boolean) => {
    const d = drag;
    if (!d) return;
    // A move still waiting for its frame is part of the drag.
    if (commit && d.frame !== undefined) emit();
    stop(d);
    const t = target;
    if (t) show(t.pose); // back where it was built; `end` may rebuild it elsewhere
    setHot(undefined);
    ctx.requestRender();
    t?.end(commit && d.moved);
  };

  const onDown = (event: PointerEvent) => {
    if (!target || drag || event.button !== 0 || ctx.blocked()) return;
    const hit = handleAt(event);
    if (!hit) return;
    const centre = centreOf(target.pose);
    const plane = dragPlane(hit.handle, centre, hit.point);
    const start = new THREE.Vector3();
    if (!raycaster.ray.intersectPlane(plane, start)) return;
    const off = start.clone().sub(centre);
    const sweep =
      hit.handle === 'turn'
        ? new AngleSweep(turnAngleOf(off.x, off.z))
        : hit.handle === 'tilt'
          ? new AngleSweep(tiltAngleOf(target.pose.yaw, off.x, off.y, off.z))
          : undefined;
    // This press drags a handle; it does not move the camera. A finger stays known to
    // OrbitControls with rotation, zoom and pan off (#127, #150), so a second finger pinches
    // with both.
    const touch = event.pointerType === 'touch';
    holdCamera(controls, touch);
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      // Not capturable (e.g. a synthetic event): pointerup on the canvas still ends it.
    }
    const m = target.view ? ctx.meshOf(target.view) : undefined;
    builtInverse.copy(poseMatrix(target.pose, scratchMatrix)).invert();
    drag = {
      handle: hit.handle,
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      plane,
      start,
      sweep,
      mesh: m,
      moved: false,
      near: hit.near === true,
      touch,
      free: event.shiftKey,
      frame: undefined,
    };
    target.begin(hit.handle);
    setHot(hit.handle);
    canvas.style.cursor = CURSORS[hit.handle].drag;
  };

  const onMove = (event: PointerEvent) => {
    const d = drag;
    if (!d || event.pointerId !== d.pointerId || !target) return;
    if (!d.moved && Math.hypot(event.clientX - d.x, event.clientY - d.y) <= ctx.clickSlopPx) return;
    d.moved = true;
    ctx.setRay(event);
    const point = new THREE.Vector3();
    if (!raycaster.ray.intersectPlane(d.plane, point)) return;
    d.last = dragAt(d, point, centreOf(target.pose));
    d.free = event.shiftKey;
    emitSoon(d);
  };

  const onUp = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointerId || event.button !== 0) return;
    // A drag is not a click on whatever is under the pointer now; a press that never moved is,
    // unless a finger grabbed a handle near it (#117): that tap was for the handle.
    if (drag.moved || drag.near) ctx.cancelClick();
    finish(true);
  };

  const onCancel = (event: PointerEvent) => {
    if (drag?.pointerId === event.pointerId) finish(true);
  };

  /** Capture lost without a pointerup reaching us (e.g. the window lost focus): keep the drag. */
  const onLostCapture = (event: PointerEvent) => {
    if (drag?.pointerId !== event.pointerId) return;
    // pointerup releases capture before `onUp` runs; let that one finish.
    setTimeout(() => {
      if (drag?.pointerId === event.pointerId) finish(true);
    }, 0);
  };

  const onHover = (event: PointerEvent) => {
    if (drag || !target || event.buttons !== 0 || event.pointerType === 'touch') return;
    if (ctx.blocked()) {
      setHot(undefined);
      return;
    }
    ctx.setRay(event);
    const hit = handleUnderRay();
    setHot(hit?.handle);
    // After the scene's pick hover, which set (or cleared) its own cursor for this move.
    if (hit) canvas.style.cursor = CURSORS[hit.handle].hover;
  };

  const onLeave = () => {
    if (!drag) setHot(undefined);
  };

  const onKey = (event: KeyboardEvent) => {
    if (!drag) return;
    if (event.key === 'Escape' && event.type === 'keydown') {
      event.preventDefault();
      event.stopPropagation();
      finish(false);
    } else if (event.key === 'Shift' && !event.repeat) {
      // Shift drags freely: show the change without waiting for a move.
      drag.free = event.type === 'keydown';
      emitSoon(drag);
    }
  };

  canvas.addEventListener('pointerdown', onDown, { capture: true });
  canvas.addEventListener('pointermove', onMove, { capture: true });
  canvas.addEventListener('pointerup', onUp, { capture: true });
  canvas.addEventListener('pointercancel', onCancel);
  canvas.addEventListener('lostpointercapture', onLostCapture);
  canvas.addEventListener('pointermove', onHover);
  canvas.addEventListener('pointerleave', onLeave);
  window.addEventListener('keydown', onKey, { capture: true });
  window.addEventListener('keyup', onKey, { capture: true });

  return {
    set(next) {
      // Abandoned: the scene changed under it (its target's `end` is not called).
      if (drag) stop(drag);
      clear();
      target = next;
      if (next) {
        build(next);
        show(next.pose);
      }
      ctx.requestRender();
    },
    get dragging() {
      return drag !== undefined;
    },
    endDrag() {
      if (drag) finish(true);
    },
    dispose() {
      clear();
      pickMaterial.dispose();
      canvas.removeEventListener('pointerdown', onDown, { capture: true });
      canvas.removeEventListener('pointermove', onMove, { capture: true });
      canvas.removeEventListener('pointerup', onUp, { capture: true });
      canvas.removeEventListener('pointercancel', onCancel);
      canvas.removeEventListener('lostpointercapture', onLostCapture);
      canvas.removeEventListener('pointermove', onHover);
      canvas.removeEventListener('pointerleave', onLeave);
      window.removeEventListener('keydown', onKey, { capture: true });
      window.removeEventListener('keyup', onKey, { capture: true });
    },
  };
}
