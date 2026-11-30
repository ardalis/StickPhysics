import * as THREE from 'three';
import type { StrikeFrame } from './poke-strike';

/**
 * The poke tool's rod (#125): a workshop pin pusher (a dark steel shaft, a brass ferrule tapering
 * to a matte rubber tip) and a brass aim ring where the tip will land. Render metres throughout.
 *
 * Its colours stay clear of the scene's signals (tension orange and red, slip cyan, selection and
 * press point blue, overlap magenta), so the rod never reads as a state of a stick.
 *
 * Where it points: the tip sits on the push direction, `standoff` in front of the contact point,
 * and the whole rod moves along that direction, so the strike shows the push as the simulation
 * gets it. A click pushes along the view ray, though, and a shaft on that axis would be seen
 * end-on, as a dot. So the shaft leans away from the push direction towards the top of the
 * screen, as if held from above the view, by up to {@link MAX_TILT_RADIANS}, in proportion to how
 * far the direction looks into the screen: a drag poke (in the plane facing the camera) is seen
 * side-on and does not lean. (Leaning towards the bottom read as a post standing on the ground.)
 */

/** Shaft length from the tip to the back end, m. */
export const ROD_LENGTH = 0.075;
const SHAFT_RADIUS = 0.0017;
const FERRULE_RADIUS = 0.0021;
const FERRULE_LENGTH = 0.009;
const TIP_RADIUS = 0.0026;
const RING_RADIUS = 0.0042;
const RING_TUBE = 0.00055;
/** The most the shaft leans off the push direction (for a push straight into the screen). */
export const MAX_TILT_RADIANS = (22 * Math.PI) / 180;
/** The back end stays this far above the ground, m; otherwise the shaft leans up instead. */
const GROUND_CLEARANCE = 0.004;

const SHAFT_COLOR = 0x3b4750; // blued steel
const BRASS_COLOR = 0xb08d3c;
const TIP_COLOR = 0x2a2522; // rubber

const scratchLean = new THREE.Vector3();
const scratchLeaned = new THREE.Vector3();

/**
 * The unit vector from the tip to the back end of the shaft, for push direction `push` (unit)
 * seen by a camera looking along `view` (unit) with up vector `up` (unit), tip at height `tipY`
 * above the ground. Writes into `out` and returns it.
 */
export function shaftAxis(
  push: THREE.Vector3,
  view: THREE.Vector3,
  up: THREE.Vector3,
  tipY: number,
  out: THREE.Vector3,
): THREE.Vector3 {
  const back = out.copy(push).negate();
  const intoScreen = Math.abs(push.dot(view));
  const tilt = MAX_TILT_RADIANS * intoScreen;
  if (tilt === 0) return back;
  // Screen-up, square to the push direction.
  const lean = scratchLean.copy(up);
  lean.addScaledVector(push, -lean.dot(push));
  if (lean.lengthSq() < 1e-12) return back;
  lean.normalize();
  const leaned = scratchLeaned
    .copy(back)
    .multiplyScalar(Math.cos(tilt))
    .addScaledVector(lean, Math.sin(tilt));
  // The lean must not put the back end into the ground (a camera looking up): lean the other way.
  if (tipY + ROD_LENGTH * leaned.y < GROUND_CLEARANCE && leaned.y < back.y) {
    leaned.copy(back).multiplyScalar(Math.cos(tilt)).addScaledVector(lean, -Math.sin(tilt));
  }
  return out.copy(leaned.normalize());
}

export interface PokeRodView {
  readonly object: THREE.Object3D;
  /**
   * Places the rod for `frame`: `contact` is the point on the stick (render m), `push` the unit
   * push direction. Hidden when the frame's opacity is 0.
   */
  place(
    frame: StrikeFrame,
    contact: THREE.Vector3,
    push: THREE.Vector3,
    camera: THREE.Camera,
  ): void;
  hide(): void;
  /** The tip's position as last placed, render m (undefined while hidden). */
  readonly tip: THREE.Vector3 | undefined;
  dispose(): void;
}

export function createPokeRod(): PokeRodView {
  const object = new THREE.Group();
  object.name = 'poke-rod';
  const rod = new THREE.Group(); // local +z runs from the tip (z = 0) to the back end
  object.add(rod);

  const shaftMaterial = new THREE.MeshStandardMaterial({
    color: SHAFT_COLOR,
    metalness: 0.55,
    roughness: 0.4,
    transparent: true,
  });
  const brassMaterial = new THREE.MeshStandardMaterial({
    color: BRASS_COLOR,
    metalness: 0.8,
    roughness: 0.35,
    transparent: true,
  });
  const tipMaterial = new THREE.MeshStandardMaterial({
    color: TIP_COLOR,
    roughness: 0.9,
    transparent: true,
  });
  const rodMaterials = [shaftMaterial, brassMaterial, tipMaterial];

  const tipGeometry = new THREE.SphereGeometry(TIP_RADIUS, 20, 12);
  tipGeometry.translate(0, 0, TIP_RADIUS);
  const ferruleStart = TIP_RADIUS * 1.2;
  // Tapers from the tip's width to the ferrule's (CylinderGeometry runs along y, top at +y).
  const ferruleGeometry = new THREE.CylinderGeometry(
    FERRULE_RADIUS,
    TIP_RADIUS * 0.75,
    FERRULE_LENGTH,
    20,
  );
  ferruleGeometry.rotateX(Math.PI / 2); // +y → +z
  ferruleGeometry.translate(0, 0, ferruleStart + FERRULE_LENGTH / 2);
  const shaftStart = ferruleStart + FERRULE_LENGTH;
  const shaftLength = ROD_LENGTH - shaftStart;
  const shaftGeometry = new THREE.CylinderGeometry(SHAFT_RADIUS, SHAFT_RADIUS, shaftLength, 16);
  shaftGeometry.rotateX(Math.PI / 2);
  shaftGeometry.translate(0, 0, shaftStart + shaftLength / 2);
  const capGeometry = new THREE.SphereGeometry(SHAFT_RADIUS, 12, 8);
  capGeometry.translate(0, 0, ROD_LENGTH);

  const meshes = [
    new THREE.Mesh(tipGeometry, tipMaterial),
    new THREE.Mesh(ferruleGeometry, brassMaterial),
    new THREE.Mesh(shaftGeometry, shaftMaterial),
    new THREE.Mesh(capGeometry, shaftMaterial),
  ];
  for (const mesh of meshes) rod.add(mesh);

  // The aim ring: drawn over the sticks (no depth test), facing the camera, so the target shows
  // even where the rod's own tip hides it.
  const ringMaterial = new THREE.MeshBasicMaterial({
    color: BRASS_COLOR,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const ringGeometry = new THREE.TorusGeometry(RING_RADIUS, RING_TUBE, 8, 40);
  const ring = new THREE.Mesh(ringGeometry, ringMaterial);
  ring.renderOrder = 10;
  object.add(ring);
  object.visible = false;

  const zAxis = new THREE.Vector3(0, 0, 1);
  const view = new THREE.Vector3();
  const up = new THREE.Vector3();
  const axis = new THREE.Vector3();
  const tip = new THREE.Vector3();
  let placed = false;
  let drawnSolid: boolean | undefined;

  return {
    object,
    place(frame, contact, push, camera) {
      object.visible = frame.opacity > 0 || frame.ringOpacity > 0;
      placed = object.visible;
      if (!placed) return;
      tip.copy(contact).addScaledVector(push, -frame.standoff);
      camera.getWorldDirection(view);
      up.set(0, 1, 0).applyQuaternion(camera.quaternion);
      shaftAxis(push, view, up, tip.y, axis);
      rod.position.copy(tip);
      rod.quaternion.setFromUnitVectors(zAxis, axis);
      rod.visible = frame.opacity > 0;
      const solid = frame.opacity >= 0.999;
      for (const material of rodMaterials) {
        material.opacity = frame.opacity;
        if (solid === drawnSolid) continue;
        // Solid: drawn with the opaque objects and writing depth, so it sorts properly.
        material.transparent = !solid;
        material.depthWrite = solid;
        material.needsUpdate = true;
      }
      drawnSolid = solid;
      for (const mesh of meshes) mesh.castShadow = solid;
      ring.visible = frame.ringOpacity > 0;
      ringMaterial.opacity = 0.9 * frame.ringOpacity;
      ring.position.copy(contact);
      ring.quaternion.copy(camera.quaternion); // a torus lies in its xy plane: face the camera
    },
    hide() {
      object.visible = false;
      placed = false;
    },
    get tip() {
      return placed ? tip : undefined;
    },
    dispose() {
      for (const g of [tipGeometry, ferruleGeometry, shaftGeometry, capGeometry, ringGeometry]) {
        g.dispose();
      }
      for (const m of [...rodMaterials, ringMaterial]) m.dispose();
    },
  };
}
