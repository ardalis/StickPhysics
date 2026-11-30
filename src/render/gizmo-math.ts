/**
 * The builder's drag gizmo (#46): its data types and the angle math behind its rings. Pure (no
 * three.js, no DOM), so the UI layer can import the types and Vitest can test the math.
 *
 * Sim units throughout (cm, rad), world axes. A stick's turn (yaw) is about world +y, positive
 * turning +x towards −z; its tilt is about its own width axis, positive raising its +x end
 * (`scene-description.ts`).
 */

/** The gizmo's handles: drag the stick itself, its lift arrow, its turn ring, its tilt arc. */
export type GizmoHandle = 'move' | 'lift' | 'turn' | 'tilt';

/** A drag so far: how far the pointer moved the handle since the press, sim units. */
export type GizmoDrag =
  | { readonly handle: 'move'; readonly dx: number; readonly dz: number }
  | { readonly handle: 'lift'; readonly dy: number }
  | { readonly handle: 'turn' | 'tilt'; readonly angle: number };

/** Where the gizmo sits: the stick's centre in the world, cm, and its turn and tilt, rad. */
export interface GizmoPose {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  readonly tilt: number;
}

/** What the gizmo is on (`SceneHandle.setGizmo`). */
export interface GizmoTarget {
  /** The stick view's source (as passed to `addStickView`): its mesh moves with the drag. */
  readonly source?: object;
  /** Where the stick was built. */
  readonly pose: GizmoPose;
  /** Half the stick's length, cm: sizes the rings. */
  readonly halfLength: number;
  /** The handles shown (a woven stick has no lift or tilt). */
  readonly handles: readonly GizmoHandle[];
  /** The angle snap, rad: the rings show tick marks at it. Undefined when snapping is off. */
  readonly snapAngle?: number;
  /** A press on handle `handle`: a drag may follow (no change yet). */
  begin(handle: GizmoHandle): void;
  /**
   * A pointer move: `free` is true while Shift is held (no snapping). Returns the pose to show
   * the stick at now, or undefined to keep showing the last one (the edit was refused).
   */
  drag(drag: GizmoDrag, free: boolean): GizmoPose | undefined;
  /**
   * The press is over: `commit` true on release after the pointer moved past the click slop,
   * false if it was cancelled (Escape) or never moved. Not called if the gizmo is replaced or
   * hidden during the drag (the scene was rebuilt under it).
   */
  end(commit: boolean): void;
}

/** Wraps an angle to (−π, π]. */
export function wrapAngle(angle: number): number {
  const turn = 2 * Math.PI;
  const wrapped = angle - turn * Math.floor((angle + Math.PI) / turn);
  return wrapped === -Math.PI ? Math.PI : wrapped;
}

/**
 * The turn of a horizontal offset (dx, dz) from the centre, rad: the yaw that would point a
 * stick's +x end along it.
 */
export function turnAngleOf(dx: number, dz: number): number {
  return Math.atan2(-dz, dx);
}

/**
 * The tilt of an offset (dx, dy, dz) from the centre of a stick turned by `yaw`, rad, measured in
 * the stick's vertical plane: the tilt that would point its +x end along it.
 */
export function tiltAngleOf(yaw: number, dx: number, dy: number, dz: number): number {
  const along = dx * Math.cos(yaw) - dz * Math.sin(yaw);
  return Math.atan2(dy, along);
}

/**
 * Tracks an angle the pointer sweeps round a ring, unwrapped: a drag past half a turn keeps
 * counting instead of jumping back by a full turn.
 */
export class AngleSweep {
  private last: number;
  private total = 0;

  constructor(start: number) {
    this.last = start;
  }

  /** The angle swept since the start, after the pointer reached `angle`. */
  update(angle: number): number {
    this.total += wrapAngle(angle - this.last);
    this.last = angle;
    return this.total;
  }
}
