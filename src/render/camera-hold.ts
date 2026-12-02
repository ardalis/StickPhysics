/**
 * Keeps the camera still while a press belongs to the scene (a poke, a gizmo drag), not to the
 * orbit controls. Plain flag bookkeeping, no Three.js, so Vitest can cover it.
 *
 * - A **mouse** press turns the controls off entirely: no button, modifier, wheel or key moves the
 *   camera until the release.
 * - A **finger** leaves the controls on, so OrbitControls keeps tracking it and a second finger can
 *   pinch with both (#116, #127); rotation, zoom and pan go off instead (#150). One finger only
 *   rotates, so it does nothing; and a mouse wheel, a right or modifier drag, or the arrow keys on a
 *   touchscreen with a mouse or keyboard cannot move the camera under the finger either. When a
 *   second finger lands, the pinch guard ends the press, which releases the hold before
 *   OrbitControls sees that finger, so the pinch zooms and pans as usual.
 */

/** The OrbitControls switches a hold uses. */
export interface CameraInputSwitches {
  enabled: boolean;
  enableRotate: boolean;
  enableZoom: boolean;
  enablePan: boolean;
}

/** Stops the camera moving for a press by a finger (`touch`) or a mouse. */
export function holdCamera(controls: CameraInputSwitches, touch: boolean): void {
  if (touch) {
    controls.enableRotate = false;
    controls.enableZoom = false;
    controls.enablePan = false;
  } else {
    controls.enabled = false;
  }
}

/** Gives the camera back after a press, however it was held. */
export function releaseCamera(controls: CameraInputSwitches): void {
  controls.enabled = true;
  controls.enableRotate = true;
  controls.enableZoom = true;
  controls.enablePan = true;
}

/** Whether a zoom from outside OrbitControls (the `+`/`−` keys) may move the camera now. */
export function cameraZoomAllowed(controls: Readonly<CameraInputSwitches>): boolean {
  return controls.enabled && controls.enableZoom;
}
