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
  slabMotion: 'static' | 'kinematic' = 'static',
): { world: PhysicsWorld; slab: SimBody; box: SimBody } {
  const world = new PhysicsWorld();
  worlds.push(world);
  const rotation: Quat = { x: 0, y: 0, z: Math.sin(angle / 2), w: Math.cos(angle / 2) };
  const normal = vec3(-Math.sin(angle), Math.cos(angle), 0);
  const slab = world.addBox({
    halfExtents: vec3(50, 1, 20),
    position: vec3(0, 0, 0),
    rotation,
    motion: slabMotion,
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
    const summary = summarizeFriction([c!]);
    expect(summary).toMatchObject({
      loadedContacts: 1,
      maxUtilization: c!.utilization,
      nearSlipping: 0,
    });
    // A static slab is the ground: the friction trigger keeps the pair, so it sets no threshold.
    expect(summary.holdingFriction).toBe(0);
  });

  it('predicts the friction that just holds a box on a kinematic incline (#15)', () => {
    // The box (dynamic, a "stick") on a kinematic slab of μ = 0.5 (a press point, say) meets it at
    // √(0.5·μ), which must reach tan 15°: μ ≥ tan² 15° / 0.5 = 0.144. Then check the prediction
    // itself: at 1.1× it the box stays, at 0.9× it slides.
    const angle = (15 * Math.PI) / 180;
    const { world, box } = boxOnIncline(angle, MU, 'kinematic');
    stepFor(world, 0.5);
    const predicted = summarizeFriction(readContacts(world)).holdingFriction;
    expect(relativeError(predicted, Math.tan(angle) ** 2 / MU)).toBeLessThan(2 * STATICS_TOLERANCE);
    const snapshot = world.saveState();
    const slideAfter = (mu: number) => {
      world.restoreState(snapshot);
      box.friction = mu;
      const start = box.position();
      stepFor(world, 0.25);
      const end = box.position();
      return Math.hypot(end.x - start.x, end.y - start.y);
    };
    expect(slideAfter(1.1 * predicted)).toBeLessThan(0.001); // 10 µm
    expect(slideAfter(0.9 * predicted)).toBeGreaterThan(0.1); // 1 mm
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

  it('turns the normal into the world frame when both bodies are rotated differently', () => {
    const world = new PhysicsWorld();
    worlds.push(world);
    // A slab stood on its side (its top is its local +x face) and a box lying on its side.
    const slab = world.addBox({
      halfExtents: vec3(1, 50, 20),
      position: vec3(0, 0, 0),
      rotation: { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 },
      motion: 'static',
      friction: MU,
    });
    const box = world.addBox({
      halfExtents: vec3(2, 1, 0.5),
      position: vec3(0, 1.5, 0),
      rotation: { x: Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 },
      motion: 'dynamic',
      mass: MASS,
      friction: MU,
    });
    stepFor(world, 0.5);
    const [c] = readContacts(world);
    expect(relativeError(c!.normalForce, MASS * GRAVITY_SIM)).toBeLessThan(STATICS_TOLERANCE);
    const up = c!.body1 === slab ? 1 : -1;
    expect(c!.body1 === box || c!.body2 === box).toBe(true);
    expect(up * c!.normal.y).toBeCloseTo(1, 4);
    for (const p of c!.points) expect(p.y).toBeCloseTo(1, 2);
  });

  it('reads twisting friction at its limit while a box spins on the ground', () => {
    const { world, box } = boxOnIncline(0);
    stepFor(world, 0.5);
    const J = world.jolt;
    const spin = new J.Vec3(0, 20, 0);
    world.bodyInterface.SetAngularVelocity(box.jolt.GetID(), spin);
    J.destroy(spin);
    world.step();
    const [c] = readContacts(world);
    expect(c!.angularUtilization).toBeGreaterThan(0.99);
    expect(c!.angularUtilization).toBeLessThan(1.01);
    expect(c!.frictionTorque).toBeGreaterThan(0);
  });

  it('skips unloaded contacts in the summary', () => {
    expect(summarizeFriction([])).toEqual({
      loadedContacts: 0,
      maxUtilization: 0,
      nearSlipping: 0,
      holdingFriction: 0,
    });
  });
});
