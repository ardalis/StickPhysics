import { afterEach, describe, expect, it } from 'vitest';
import { DEMO_STICK, DemoScene, THREE_POINT_BEND } from './demo-scene';
import { SURFACES, combinedFriction } from './ground';
import { withTemps } from './jolt-memory';
import { vec3, type Vec3 } from './math';
import { STICK_PRESETS, createStickDefinition } from './stick-definition';
import { STICK_SIM_TUNING, mapStickToSim } from './stick-mapping';
import { relativeError, stepFor, stepUntil } from './testing/helpers';
import { GRAVITY_SIM, accelerationToSim } from './units';
import { DEFAULT_PHYSICS_SETTINGS } from './world';

// First contact happens when the lowest end reaches the ground. The ≈ 6° tilt puts that end
// ≈ (L/2)·sin θ ≈ 0.6 cm below the centre, so contact comes ≈ 3% earlier than for a flat drop of
// (drop height − half thickness). 10% covers that and the contact-detection frame.
const FIRST_CONTACT_TOLERANCE = 0.1;
// Resting contacts sit within the penetration slop (0.01 cm), ADR 001.
const REST_HEIGHT_TOLERANCE = 2 * DEFAULT_PHYSICS_SETTINGS.penetrationSlop;
// "At rest": slower than 0.1 mm/s (and 0.01 rad/s).
const REST_SPEED = 0.01;
// Semi-implicit Euler with 16 substeps per frame, float32 state (see world.test.ts).
const FREE_FALL_TOLERANCE = 0.005;
// These tests step seconds of sim time at 3840 Hz with nine segments.
const SLOW_TEST = { timeout: 60_000 };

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
const stickOf = (scene: DemoScene) => scene.sticks[0]!.stick;
const stickFriction = DEMO_STICK.definition.staticFriction;

/** Largest value of `read` over the scene's bodies (the stick's segments). */
const maxOverBodies = (scene: DemoScene, read: (body: DemoScene['bodies'][number]) => number) =>
  Math.max(...scene.bodies.map(read));

/** Centre-of-mass velocity of the stick (its segments have equal mass). */
function comVelocity(scene: DemoScene): Vec3 {
  const vs = scene.bodies.map((b) => b.body.linearVelocity());
  const mean = (pick: (v: Vec3) => number) => vs.reduce((sum, v) => sum + pick(v), 0) / vs.length;
  return vec3(
    mean((v) => v.x),
    mean((v) => v.y),
    mean((v) => v.z),
  );
}

describe('DemoScene', () => {
  it('starts with gravity 9.81 m/s², the table surface, and one segmented stick', () => {
    const scene = createScene();

    expect(scene.world.gravity()).toEqual({ x: 0, y: -GRAVITY_SIM, z: 0 });
    expect(scene.gravitySI).toBeCloseTo(9.81, 6);
    expect(scene.surface).toBe('table');
    expect(scene.sticks.map((s) => s.name)).toEqual([DEMO_STICK.name]);
    expect(scene.sticks[0]!.spawnPosition.y).toBe(DEMO_STICK.dropHeight);
    // The stick's segments are the scene's bodies, in order; its hinges are in the world.
    const stick = stickOf(scene);
    expect(stick.segments).toHaveLength(STICK_SIM_TUNING.segmentCount);
    expect(scene.bodies.map((b) => b.body)).toEqual(stick.segments);
    expect(scene.bodies[0]!.name).toBe('stick/segment-0');
    expect(scene.bodies[0]!.halfExtents).toEqual(stick.params.segmentHalfExtents);
    expect(scene.world.constraintCount).toBe(STICK_SIM_TUNING.segmentCount - 1);
  });

  it(
    'the stick falls freely, lands in about √(2h/g), and comes to rest on the ground',
    SLOW_TEST,
    () => {
      const scene = createScene();
      const halfThickness = stickOf(scene).params.segmentHalfExtents.y;

      // Free fall until the stick first stops accelerating downwards (contact).
      let previousVy = 0;
      const landed = stepUntil(
        scene.world,
        () => {
          const vy = comVelocity(scene).y;
          const slowing = vy > previousVy + 1e-6;
          previousVy = vy;
          return slowing;
        },
        1,
      );
      const fall = DEMO_STICK.dropHeight - halfThickness;
      expect(landed).toBe(true);
      expect(relativeError(scene.world.time, Math.sqrt((2 * fall) / GRAVITY_SIM))).toBeLessThan(
        FIRST_CONTACT_TOLERANCE,
      );

      stepFor(scene.world, 2);

      // Lying flat: every segment rests on the ground, and nothing moves.
      expect(
        maxOverBodies(scene, (b) => Math.abs(b.body.position().y - halfThickness)),
      ).toBeLessThan(REST_HEIGHT_TOLERANCE);
      expect(maxOverBodies(scene, (b) => length(b.body.linearVelocity()))).toBeLessThan(REST_SPEED);
      expect(maxOverBodies(scene, (b) => length(b.body.angularVelocity()))).toBeLessThan(
        REST_SPEED,
      );
    },
  );

  it('stays at rest for 5 s once settled (no jitter or creep)', SLOW_TEST, () => {
    const scene = createScene();
    stepFor(scene.world, 2);
    const settled = scene.bodies.map((b) => b.body.position());

    let maxSpeed = 0;
    let maxDrift = 0;
    const frames = Math.round(5 / scene.world.frameDt);
    for (let i = 0; i < frames; i++) {
      scene.world.step();
      scene.bodies.forEach((b, j) => {
        const p = b.body.position();
        const s = settled[j]!;
        maxSpeed = Math.max(maxSpeed, length(b.body.linearVelocity()));
        maxDrift = Math.max(maxDrift, Math.hypot(p.x - s.x, p.y - s.y, p.z - s.z));
      });
    }

    expect(maxSpeed).toBeLessThan(REST_SPEED);
    expect(maxDrift).toBeLessThan(0.001); // 10 µm
  });

  it('builds the demo stick from a given definition (#24)', () => {
    const jumbo = STICK_PRESETS.jumbo;
    const scene = createScene({ stick: jumbo, surface: 'carpet' });
    expect(scene.stickDefinition).toBe(jumbo);
    const expected = mapStickToSim(jumbo);
    expect(stickOf(scene).params).toEqual(expected);
    expect(scene.bodies).toHaveLength(expected.segmentCount);
    expect(scene.bodies[0]!.halfExtents).toEqual(expected.segmentHalfExtents);
    // The ground is solved against this stick's μ, so the pair value is still the surface's.
    expect(combinedFriction(scene.ground.friction, jumbo.staticFriction)).toBeCloseTo(
      SURFACES.carpet.stickPairFriction,
      6,
    );
  });

  it('accepts a frictionless stick and rejects an invalid one', () => {
    const slick = createStickDefinition({ staticFriction: 0, kineticFriction: 0 });
    expect(() => createScene({ stick: slick })).not.toThrow();
    expect(() => new DemoScene({ stick: { ...STICK_PRESETS.standard, lengthMm: -1 } })).toThrow(
      RangeError,
    );
  });

  it('setSurface sets the ground coefficient so the stick sees the pair value', () => {
    const scene = createScene({ surface: 'carpet' });
    expect(stickOf(scene).segments[0]!.friction).toBeCloseTo(stickFriction, 6);
    const pair = () => combinedFriction(scene.ground.friction, stickFriction);
    expect(pair()).toBeCloseTo(SURFACES.carpet.stickPairFriction, 6);

    scene.setSurface('table');
    expect(scene.surface).toBe('table');
    expect(pair()).toBeCloseTo(SURFACES.table.stickPairFriction, 6);

    expect(() => scene.setSurface('ice' as never)).toThrow(RangeError);
  });

  it('changing the surface under a resting stick changes how far it slides', SLOW_TEST, () => {
    // A stick pushed at v on a flat surface slides d = v² / (2μg) (Jolt uses one coefficient for
    // static and kinetic friction). Contact caching and the brief contact settling at the start
    // of the slide make this approximate; 10% is well below the 42% table/carpet difference.
    const SLIDE_TOLERANCE = 0.1;
    const v = 50; // cm/s
    const slide = (surface: 'table' | 'carpet') => {
      const scene = createScene();
      const stick = stickOf(scene);
      stepFor(scene.world, 1); // settle on the default (table) surface first
      scene.setSurface(surface);
      const start = stick.centerOfMass().x;
      withTemps(scene.world.jolt, (t) => {
        // Push the whole stick at once.
        for (const segment of stick.segments) {
          scene.world.bodyInterface.SetLinearVelocity(segment.jolt.GetID(), t.vec3(vec3(v, 0, 0)));
        }
      });
      stepFor(scene.world, 1);
      expect(length(comVelocity(scene))).toBeLessThan(REST_SPEED);
      return stick.centerOfMass().x - start;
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
    expect(relativeError(-comVelocity(moon).y, accelerationToSim(1.62) * 0.1)).toBeLessThan(
      FREE_FALL_TOLERANCE,
    );

    moon.setGravitySI(0);
    expect(moon.gravitySI).toBe(0);
    expect(() => moon.setGravitySI(-1)).toThrow(RangeError);
    expect(() => moon.setGravitySI(Number.NaN)).toThrow(RangeError);
  });
});

describe('DemoScene presets', () => {
  it('drop (the default) has no press points', () => {
    const scene = createScene();
    expect(scene.preset).toBe('drop');
    expect(scene.pressPoints).toBeUndefined();
  });

  it('three-point bend holds a straight, level stick between three press points', () => {
    const scene = createScene({ preset: 'three-point-bend' });
    expect(scene.preset).toBe('three-point-bend');
    const stick = stickOf(scene);
    for (const segment of stick.segments) {
      expect(segment.position().y).toBeCloseTo(THREE_POINT_BEND.height, 6);
    }
    const press = scene.pressPoints!.list();
    expect(press.map((p) => [p.name, p.side])).toEqual(
      THREE_POINT_BEND.pressPoints.map((p) => [p.name, p.side]),
    );
    // Only the stick's segments are scene bodies; the press points are listed separately.
    expect(scene.bodies).toHaveLength(stick.segments.length);
    expect(scene.world.bodyCount).toBe(1 + stick.segments.length + press.length);
  });

  it('rejects an unknown preset', () => {
    expect(() => new DemoScene({ preset: 'nope' as never })).toThrow(RangeError);
  });
});
