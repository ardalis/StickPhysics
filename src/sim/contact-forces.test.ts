// Contact force readout (#13): the parsed solver impulses must match statics for loads we can
// work out by hand. These pin Jolt's contact-cache layout, so a Jolt upgrade that changes it fails
// here first.
import { afterEach, describe, expect, it } from 'vitest';
import { NEAR_SLIP_UTILIZATION, readContacts, summarizeFriction } from './contact-forces';
import { vec3, type Quat } from './math';
import { relativeError, stepFor } from './testing/helpers';
import { GRAVITY_SIM } from './units';
import { PhysicsWorld, type SimBody } from './world';

/** Float32 impulses and a settled stack: statics hold to well under 1%. */
const STATICS_TOLERANCE = 0.01;
const MASS = 0.01; // kg
const MU = 0.5;

const worlds: PhysicsWorld[] = [];
afterEach(() => {
  for (const world of worlds.splice(0)) world.dispose();
});

/** A box resting on a static slab tilted by `angle` (rad) about z. */
function boxOnIncline(
  angle: number,
  mu = MU,
): { world: PhysicsWorld; slab: SimBody; box: SimBody } {
  const world = new PhysicsWorld();
  worlds.push(world);
  const rotation: Quat = { x: 0, y: 0, z: Math.sin(angle / 2), w: Math.cos(angle / 2) };
  const normal = vec3(-Math.sin(angle), Math.cos(angle), 0);
  const slab = world.addBox({
    halfExtents: vec3(50, 1, 20),
    position: vec3(0, 0, 0),
    rotation,
    motion: 'static',
    friction: mu,
  });
  const lift = 1 + 0.5;
  const box = world.addBox({
    halfExtents: vec3(2, 0.5, 1),
    position: vec3(normal.x * lift, normal.y * lift, 0),
    rotation,
    motion: 'dynamic',
    mass: MASS,
    friction: mu,
  });
  return { world, slab, box };
}

describe('readContacts', () => {
  it('is empty before the first step', () => {
    const { world } = boxOnIncline(0);
    expect(readContacts(world)).toEqual([]);
  });

  it('reads a resting box: normal force = m·g, no friction needed', () => {
    const { world, slab, box } = boxOnIncline(0);
    stepFor(world, 0.5);
    const contacts = readContacts(world);
    expect(contacts).toHaveLength(1);
    const c = contacts[0]!;
    expect(new Set([c.body1, c.body2])).toEqual(new Set([slab, box]));
    expect(relativeError(c.normalForce, MASS * GRAVITY_SIM)).toBeLessThan(STATICS_TOLERANCE);
    expect(c.points).toHaveLength(4);
    expect(c.friction).toBeCloseTo(MU, 6);
    expect(c.utilization).toBeLessThan(1e-3);
    // Normal points from body 1 to body 2: up if the slab is body 1.
    expect(c.normal.y * (c.body1 === slab ? 1 : -1)).toBeCloseTo(1, 4);
    // Contact points lie on the slab's top face (y = 1).
    for (const p of c.points) expect(p.y).toBeCloseTo(1, 2);
  });

  it('reads a box held on an incline: utilization = tan θ / μ', () => {
    const angle = (15 * Math.PI) / 180; // tan 15° = 0.27 < μ = 0.5
    const { world, slab } = boxOnIncline(angle);
    stepFor(world, 0.5);
    const [c] = readContacts(world);
    const weight = MASS * GRAVITY_SIM;
    expect(relativeError(c!.normalForce, weight * Math.cos(angle))).toBeLessThan(STATICS_TOLERANCE);
    expect(relativeError(c!.frictionForce, weight * Math.sin(angle))).toBeLessThan(
      STATICS_TOLERANCE,
    );
    expect(relativeError(c!.utilization, Math.tan(angle) / MU)).toBeLessThan(STATICS_TOLERANCE);
    // The world normal follows the rotated slab (normal stored in body 2's frame).
    const up = c!.body1 === slab ? 1 : -1;
    expect(up * c!.normal.x).toBeCloseTo(-Math.sin(angle), 3);
    expect(up * c!.normal.y).toBeCloseTo(Math.cos(angle), 3);
    expect(summarizeFriction([c!])).toEqual({
      loadedContacts: 1,
      maxUtilization: c!.utilization,
      nearSlipping: 0,
    });
  });

  it('reads a sliding box at the friction limit', () => {
    const angle = (35 * Math.PI) / 180; // tan 35° = 0.70 > μ = 0.5
    const { world, box } = boxOnIncline(angle);
    stepFor(world, 0.25);
    expect(Math.hypot(box.linearVelocity().x, box.linearVelocity().y)).toBeGreaterThan(10);
    const [c] = readContacts(world);
    expect(c!.utilization).toBeGreaterThan(0.99);
    expect(c!.utilization).toBeLessThan(1.01);
    expect(summarizeFriction([c!]).nearSlipping).toBe(1);
    expect(NEAR_SLIP_UTILIZATION).toBeLessThan(1);
  });

  it('skips unloaded contacts in the summary', () => {
    expect(summarizeFriction([])).toEqual({
      loadedContacts: 0,
      maxUtilization: 0,
      nearSlipping: 0,
    });
  });
});
