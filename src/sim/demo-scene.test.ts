import { afterEach, describe, expect, it } from 'vitest';
import { DemoScene, PLACEHOLDER_BOX } from './demo-scene';
import { SURFACES, combinedFriction } from './ground';
import { withTemps } from './jolt-memory';
import { vec3, type Vec3 } from './math';
import { relativeError, stepFor, stepUntil } from './testing/helpers';
import { GRAVITY_SIM, accelerationToSim } from './units';
import { DEFAULT_PHYSICS_SETTINGS } from './world';

// First contact happens when the lowest corner reaches the ground. The ≈ 6° tilt puts that
// corner ≈ (L/2)·sin θ ≈ 0.6 cm below the centre, so contact comes ≈ 3% earlier than for a flat
// drop of (drop height − half thickness). 10% covers that and the contact-detection frame.
const FIRST_CONTACT_TOLERANCE = 0.1;
// Resting contacts sit within the penetration slop (0.01 cm), ADR 001.
const REST_HEIGHT_TOLERANCE = 2 * DEFAULT_PHYSICS_SETTINGS.penetrationSlop;
// "At rest": slower than 0.1 mm/s (and 0.01 rad/s).
const REST_SPEED = 0.01;
// Semi-implicit Euler with 16 substeps per frame, float32 state (see world.test.ts).
const FREE_FALL_TOLERANCE = 0.005;

const scenes: DemoScene[] = [];
function createScene(...args: ConstructorParameters<typeof DemoScene>): DemoScene {
  const scene = new DemoScene(...args);
  scenes.push(scene);
  return scene;
}

afterEach(() => {
  for (const scene of scenes.splice(0)) scene.dispose();
});

const length = (v: Vec3) => Math.hypot(v.x, v.y, v.z);

describe('DemoScene', () => {
  it('starts with gravity 9.81 m/s², the table surface, and one placeholder body', () => {
    const scene = createScene();

    expect(scene.world.gravity()).toEqual({ x: 0, y: -GRAVITY_SIM, z: 0 });
    expect(scene.gravitySI).toBeCloseTo(9.81, 6);
    expect(scene.surface).toBe('table');
    expect(scene.bodies.map((b) => b.name)).toEqual([PLACEHOLDER_BOX.name]);
    expect(scene.bodies[0]!.spawnPosition.y).toBe(PLACEHOLDER_BOX.dropHeight);
  });

  it('the placeholder falls freely, lands in about √(2h/g), and comes to rest on the ground', () => {
    const scene = createScene();
    const box = scene.bodies[0]!.body;
    const halfThickness = PLACEHOLDER_BOX.halfExtents.y;

    // Free fall until the box first stops accelerating downwards (contact).
    let previousVy = 0;
    const landed = stepUntil(
      scene.world,
      () => {
        const vy = box.linearVelocity().y;
        const slowing = vy > previousVy + 1e-6;
        previousVy = vy;
        return slowing;
      },
      1,
    );
    const fall = PLACEHOLDER_BOX.dropHeight - halfThickness;
    expect(landed).toBe(true);
    expect(relativeError(scene.world.time, Math.sqrt((2 * fall) / GRAVITY_SIM))).toBeLessThan(
      FIRST_CONTACT_TOLERANCE,
    );

    stepFor(scene.world, 2);

    expect(Math.abs(box.position().y - halfThickness)).toBeLessThan(REST_HEIGHT_TOLERANCE);
    expect(length(box.linearVelocity())).toBeLessThan(REST_SPEED);
    expect(length(box.angularVelocity())).toBeLessThan(REST_SPEED);
  });

  it('stays at rest for 5 s once settled (no jitter or creep)', () => {
    const scene = createScene();
    const box = scene.bodies[0]!.body;
    stepFor(scene.world, 2);
    const settled = box.position();

    let maxSpeed = 0;
    let maxDrift = 0;
    const frames = Math.round(5 / scene.world.frameDt);
    for (let i = 0; i < frames; i++) {
      scene.world.step();
      const p = box.position();
      maxSpeed = Math.max(maxSpeed, length(box.linearVelocity()));
      maxDrift = Math.max(maxDrift, Math.hypot(p.x - settled.x, p.y - settled.y, p.z - settled.z));
    }

    expect(maxSpeed).toBeLessThan(REST_SPEED);
    expect(maxDrift).toBeLessThan(0.001); // 10 µm
  });

  it('setSurface sets the ground coefficient so the placeholder sees the pair value', () => {
    const scene = createScene({ surface: 'carpet' });
    const pair = () => combinedFriction(scene.ground.friction, PLACEHOLDER_BOX.friction);
    expect(pair()).toBeCloseTo(SURFACES.carpet.stickPairFriction, 6);

    scene.setSurface('table');
    expect(scene.surface).toBe('table');
    expect(pair()).toBeCloseTo(SURFACES.table.stickPairFriction, 6);

    expect(() => scene.setSurface('ice' as never)).toThrow(RangeError);
  });

  it('changing the surface under a resting body changes how far it slides', () => {
    // A box pushed at v on a flat surface slides d = v² / (2μg) (Jolt uses one coefficient for
    // static and kinetic friction). Contact caching and the brief contact settling at the start
    // of the slide make this approximate; 10% is well below the 42% table/carpet difference.
    const SLIDE_TOLERANCE = 0.1;
    const v = 50; // cm/s
    const slide = (surface: 'table' | 'carpet') => {
      const scene = createScene();
      const box = scene.bodies[0]!.body;
      stepFor(scene.world, 1); // settle on the default (table) surface first
      scene.setSurface(surface);
      const start = box.position().x;
      withTemps(scene.world.jolt, (t) =>
        scene.world.bodyInterface.SetLinearVelocity(box.jolt.GetID(), t.vec3(vec3(v, 0, 0))),
      );
      stepFor(scene.world, 1);
      expect(length(box.linearVelocity())).toBeLessThan(REST_SPEED);
      return box.position().x - start;
    };
    const expected = (mu: number) => (v * v) / (2 * mu * GRAVITY_SIM);

    const onTable = slide('table');
    const onCarpet = slide('carpet');

    expect(relativeError(onTable, expected(SURFACES.table.stickPairFriction))).toBeLessThan(
      SLIDE_TOLERANCE,
    );
    expect(relativeError(onCarpet, expected(SURFACES.carpet.stickPairFriction))).toBeLessThan(
      SLIDE_TOLERANCE,
    );
  });

  it('setGravitySI converts m/s² to sim units and changes how fast bodies fall', () => {
    const moon = createScene({ gravitySI: 1.62 });
    expect(moon.world.gravity().y).toBeCloseTo(-accelerationToSim(1.62), 4);

    stepFor(moon.world, 0.1);
    const box = moon.bodies[0]!.body;
    expect(relativeError(-box.linearVelocity().y, accelerationToSim(1.62) * 0.1)).toBeLessThan(
      FREE_FALL_TOLERANCE,
    );

    moon.setGravitySI(0);
    expect(moon.gravitySI).toBe(0);
    expect(() => moon.setGravitySI(-1)).toThrow(RangeError);
    expect(() => moon.setGravitySI(Number.NaN)).toThrow(RangeError);
  });
});
