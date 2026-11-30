import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { MAX_TILT_RADIANS, ROD_LENGTH, shaftAxis } from './poke-rod';

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).normalize();
const angle = (a: THREE.Vector3, b: THREE.Vector3) => a.angleTo(b);

describe('shaftAxis', () => {
  // A camera above and in front, looking down at 30° towards -z.
  const view = v(0, -Math.sin(Math.PI / 6), -Math.cos(Math.PI / 6));
  const up = v(0, Math.cos(Math.PI / 6), -Math.sin(Math.PI / 6));

  it('leans the most for a click (a push along the view ray), towards the top of the screen', () => {
    const axis = shaftAxis(view, view, up, 0.05, new THREE.Vector3());
    expect(axis.length()).toBeCloseTo(1, 9);
    expect(angle(axis, view.clone().negate())).toBeCloseTo(MAX_TILT_RADIANS, 6);
    // Towards screen-up: above the pure back direction.
    expect(axis.dot(up)).toBeGreaterThan(0);
  });

  it('does not lean for a drag poke seen side-on', () => {
    const push = v(1, 0, 0); // square to the view direction
    const axis = shaftAxis(push, view, up, 0.05, new THREE.Vector3());
    expect(axis.x).toBeCloseTo(-1, 9);
  });

  it('leans the other way when the lean would put the back end in the ground', () => {
    // A level camera rolled upside down (OrbitControls never does this; the guard is defensive):
    // its screen-up points at the ground.
    const level = v(0, 0, -1);
    const upsideDown = v(0, -1, 0);
    const axis = shaftAxis(level, level, upsideDown, 0.001, new THREE.Vector3());
    expect(0.001 + ROD_LENGTH * axis.y).toBeGreaterThan(0);
    expect(axis.dot(upsideDown)).toBeLessThan(0);
  });
});
