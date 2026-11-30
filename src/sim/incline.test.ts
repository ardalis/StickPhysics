// Incline hold/slide test for stick-on-ground friction (issue #25, story #1).
//
// A block on an incline holds while tan θ ≤ μ and slides with a = g(sin θ − μ cos θ) above it.
// Jolt stores one coefficient per body and combines a contact as √(μ₁μ₂) (ADR 001 §4), so the
// ground's coefficient is solved from the surface's stick-on-surface pair value
// (`groundFrictionFor`). These tests check that the stick actually sees that pair value.
//
// The stick is a rigid box with the default stick's size, mass and friction (the segmented,
// bending stick is #9). Its long axis points down the slope.
import { afterEach, describe, expect, it } from 'vitest';
import { SURFACES, groundFrictionFor, type SurfacePreset } from './ground';
import { vec3, type Quat, type Vec3 } from './math';
import { DEFAULT_STICK, stickDefinitionToSI } from './stick-definition';
import { relativeError, stepFor } from './testing/helpers';
import { GRAVITY_SIM, lengthToSim, massToSim } from './units';
import { DEFAULT_PHYSICS_SETTINGS, PhysicsWorld, type SimBody } from './world';

const STICK = stickDefinitionToSI(DEFAULT_STICK);
const STICK_HALF_EXTENTS: Vec3 = vec3(
  lengthToSim(STICK.length / 2),
  lengthToSim(STICK.thickness / 2),
  lengthToSim(STICK.width / 2),
);
/** Incline slab, cm: long enough that a sliding stick stays on it for the whole test. */
const SLAB_HALF_EXTENTS: Vec3 = vec3(100, 1, 20);

const worlds: PhysicsWorld[] = [];
afterEach(() => {
  for (const world of worlds.splice(0)) world.dispose();
});

interface Incline {
  readonly world: PhysicsWorld;
  readonly stick: SimBody;
  /** Unit vector pointing down the slope. */
  readonly downSlope: Vec3;
  /** Unit normal of the slab's top face. */
  readonly normal: Vec3;
  /** Distance from the slab's mid-plane to the stick's centre when resting on it, cm. */
  readonly restHeight: number;
}

/** A static slab tilted by `angle` (rad) about z, with the stick resting on it at its centre. */
function buildIncline(angle: number, surface: SurfacePreset): Incline {
  const world = new PhysicsWorld();
  worlds.push(world);
  const rotation: Quat = { x: 0, y: 0, z: Math.sin(angle / 2), w: Math.cos(angle / 2) };
  const normal = vec3(-Math.sin(angle), Math.cos(angle), 0);
  const lift = SLAB_HALF_EXTENTS.y + STICK_HALF_EXTENTS.y;

  world.addBox({
    halfExtents: SLAB_HALF_EXTENTS,
    position: vec3(0, 0, 0),
    rotation,
    motion: 'static',
    friction: groundFrictionFor(surface.stickPairFriction, STICK.staticFriction),
  });
  const stick = world.addBox({
    halfExtents: STICK_HALF_EXTENTS,
    position: vec3(normal.x * lift, normal.y * lift, 0),
    rotation,
    motion: 'dynamic',
    mass: massToSim(STICK.mass),
    friction: STICK.staticFriction,
  });
  return {
    world,
    stick,
    downSlope: vec3(-Math.cos(angle), -Math.sin(angle), 0),
    normal,
    restHeight: lift,
  };
}

const along = (p: Vec3, d: Vec3) => p.x * d.x + p.y * d.y + p.z * d.z;
const length = (v: Vec3) => Math.hypot(v.x, v.y, v.z);

// Angles either side of the threshold tan θ = μ_pair. The strong check that the stick sees the
// pair value is the slide acceleration: at tan θ = 1.1·μ_pair, a 1% error in μ is a ≈ 10% error
// in a, so a missing `groundFrictionFor` (ground μ = pair μ) or another combine rule (e.g. the
// arithmetic mean, ≈ 9% off on the table) fails it. The hold/slide angles alone also rule out
// either body's own μ on the table (stick 0.40, ground ≈ 0.31, pair 0.35), though the ground's
// is only 3% below 0.9·μ_pair. The wood floor (pair = stick = ground = 0.4) is the same under any
// combine rule, so it checks the hold/slide threshold only; the table and carpet check the rule.
const HOLD_RATIO = 0.9;
const SLIDE_RATIO = 1.1;
// "Holding": over 5 s the stick moves less than 1 µm down the slope and stays slower than
// 0.1 mm/s. Its total drift stays under 10 µm (as for the settled box in demo-scene.test.ts):
// on carpet's steeper incline the contact solver lets it creep ≈ 2 µm sideways over 5 s while
// down-slope motion stays ≈ 1 nm, which is solver noise, not sliding.
const HOLD_DRIFT = 1e-4; // cm
const HOLD_TOTAL_DRIFT = 1e-3; // cm
const REST_SPEED = 0.01; // cm/s, linear
const REST_ANGULAR_SPEED = 0.01; // rad/s: no rocking or tipping while it holds
// A sliding stick goes straight down the slope; measured sideways drift is ≈ 0.01 µm.
const SLIDE_SIDEWAYS_DRIFT = 1e-4; // cm
// Resting contacts sit within the penetration slop (0.01 cm), ADR 001.
const REST_HEIGHT_TOLERANCE = 2 * DEFAULT_PHYSICS_SETTINGS.penetrationSlop;
// Jolt treats a resting/sliding box contact exactly here (measured error < 0.1%); 2% leaves room
// for contact-solver changes while a μ error of 0.2% or more (≈ 2% in a) fails.
const SLIDE_ACCELERATION_TOLERANCE = 0.02;

const surfaces = Object.values(SURFACES);

describe("stick on an incline (ground friction under Jolt's combine rule)", () => {
  it.each(surfaces)('holds on $label below tan θ = μ_pair', (surface) => {
    const angle = Math.atan(HOLD_RATIO * surface.stickPairFriction);
    const { world, stick, downSlope } = buildIncline(angle, surface);
    const start = stick.position();

    let maxDrift = 0;
    let maxDownSlope = 0;
    let maxSpeed = 0;
    let maxAngularSpeed = 0;
    const frames = Math.round(5 / world.frameDt);
    for (let i = 0; i < frames; i++) {
      world.step();
      const p = stick.position();
      const offset = vec3(p.x - start.x, p.y - start.y, p.z - start.z);
      maxDrift = Math.max(maxDrift, Math.hypot(offset.x, offset.y, offset.z));
      maxDownSlope = Math.max(maxDownSlope, Math.abs(along(offset, downSlope)));
      maxSpeed = Math.max(maxSpeed, length(stick.linearVelocity()));
      maxAngularSpeed = Math.max(maxAngularSpeed, length(stick.angularVelocity()));
    }

    expect(maxDownSlope).toBeLessThan(HOLD_DRIFT);
    expect(maxDrift).toBeLessThan(HOLD_TOTAL_DRIFT);
    expect(maxSpeed).toBeLessThan(REST_SPEED);
    expect(maxAngularSpeed).toBeLessThan(REST_ANGULAR_SPEED);
  });

  it.each(surfaces)(
    'slides on $label above tan θ = μ_pair, at a = g(sin θ − μ_pair cos θ)',
    (surface) => {
      const mu = surface.stickPairFriction;
      const angle = Math.atan(SLIDE_RATIO * mu);
      const { world, stick, downSlope, normal, restHeight } = buildIncline(angle, surface);

      // Measure over [0.25 s, 1 s], after the first contact has settled.
      stepFor(world, 0.25);
      const v0 = along(stick.linearVelocity(), downSlope);
      const t0 = world.time;
      stepFor(world, 0.75);
      const measured = (along(stick.linearVelocity(), downSlope) - v0) / (world.time - t0);
      const expected = GRAVITY_SIM * (Math.sin(angle) - mu * Math.cos(angle));

      expect(expected).toBeGreaterThan(0);
      expect(relativeError(measured, expected)).toBeLessThan(SLIDE_ACCELERATION_TOLERANCE);
      // It slides straight down the slope, flat on it: no sideways drift, lift-off or tumbling.
      expect(Math.abs(stick.position().z)).toBeLessThan(SLIDE_SIDEWAYS_DRIFT);
      expect(Math.abs(along(stick.position(), normal) - restHeight)).toBeLessThan(
        REST_HEIGHT_TOLERANCE,
      );
    },
  );
});
