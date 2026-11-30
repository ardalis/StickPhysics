// Equilibrium detection (#13): a dropped stick is "moving" until it lands and then "settled", and
// the bounded jitter a stick keeps at the settling damping ratio (#9: ~4 µm at ~6e-4 cm/s) still
// counts as settled.
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_REST_SPEED, EquilibriumDetector, peakPointSpeed } from './equilibrium';
import { GROUND_HALF_EXTENTS } from './ground';
import { quatFromAxisAngle, vec3 } from './math';
import { createStick } from './stick-body';
import { DEFAULT_STICK } from './stick-definition';
import { STICK_SIM_TUNING } from './stick-mapping';
import { PhysicsWorld } from './world';

/** Physics steps are slow; these simulate a few seconds each. */
const SLOW_TEST = { timeout: 60_000 };

const worlds: PhysicsWorld[] = [];
afterEach(() => {
  for (const world of worlds.splice(0)) world.dispose();
});

function droppedStick(dampingRatio: number) {
  const world = new PhysicsWorld();
  worlds.push(world);
  const ground = world.addBox({
    halfExtents: GROUND_HALF_EXTENTS,
    position: vec3(0, -GROUND_HALF_EXTENTS.y, 0),
    motion: 'static',
    friction: 0.35,
  });
  const stick = createStick(world, DEFAULT_STICK, {
    position: vec3(0, 3, 0),
    rotation: quatFromAxisAngle(vec3(0, 0, 1), 0.1),
    sim: { dampingRatio },
  });
  return { world, ground, stick };
}

/** Steps `seconds` of sim time, updating `detector` after every frame; returns every state. */
function run(world: PhysicsWorld, detector: EquilibriumDetector, seconds: number) {
  const states = [];
  const frames = Math.round(seconds / world.frameDt);
  for (let i = 0; i < frames; i++) {
    world.step();
    states.push(detector.update(world.time));
  }
  return states;
}

describe('EquilibriumDetector', () => {
  it('reports motion while a stick falls and settles after it lands', SLOW_TEST, () => {
    const { world, ground, stick } = droppedStick(STICK_SIM_TUNING.playDampingRatio);
    // The static ground is in the list too: it must be ignored.
    const detector = new EquilibriumDetector(() => [ground, ...stick.segments]);
    const falling = run(world, detector, 0.05); // lands after ≈ 0.07 s
    expect(falling.every((s) => !s.settled)).toBe(true);
    expect(falling.at(-1)!.maxSpeed).toBeGreaterThan(40); // g·t ≈ 49 cm/s
    expect(stick.segments).toContain(falling.at(-1)!.fastest);

    const after = run(world, detector, 2.95);
    const first = after.findIndex((s) => s.settled);
    expect(first).toBeGreaterThan(0);
    // Once settled it stays settled, and the rest time keeps growing.
    expect(after.slice(first).every((s) => s.settled)).toBe(true);
    expect(detector.state.restingFor).toBeGreaterThan(detector.settleTime);
    expect(detector.state.maxSpeed).toBeLessThan(DEFAULT_REST_SPEED);
    expect(detector.state.kineticEnergy).toBeGreaterThan(0);
  });

  it('counts the settling-damping jitter floor (#9) as settled', SLOW_TEST, () => {
    const { world, stick } = droppedStick(STICK_SIM_TUNING.settlingDampingRatio);
    const detector = new EquilibriumDetector(stick.segments);
    run(world, detector, 2);
    const resting = run(world, detector, 2);
    expect(resting.every((s) => s.settled)).toBe(true);
    // The jitter is real (not zero) but far below the threshold.
    const peak = Math.max(...resting.map((s) => s.maxSpeed));
    expect(peak).toBeLessThan(DEFAULT_REST_SPEED / 10);
  });

  it('starts over after reset() and when a body moves again', SLOW_TEST, () => {
    const { world, stick } = droppedStick(STICK_SIM_TUNING.playDampingRatio);
    const detector = new EquilibriumDetector(stick.segments, { settleTime: 0.25 });
    run(world, detector, 2.5);
    expect(detector.settled).toBe(true);
    detector.reset();
    expect(detector.settled).toBe(false);
    expect(detector.state.restingFor).toBe(0);
    expect(run(world, detector, 0.3).at(-1)!.settled).toBe(true);

    // A kick (as a poke would give): not settled until it has come to rest again.
    const J = world.jolt;
    const kick = new J.Vec3(0, 30, 0);
    world.bodyInterface.SetLinearVelocity(stick.segments[4]!.jolt.GetID(), kick);
    J.destroy(kick);
    expect(run(world, detector, 1 / 240)[0]!.settled).toBe(false);
  });

  it('is never settled with nothing to watch', () => {
    const world = new PhysicsWorld();
    worlds.push(world);
    const detector = new EquilibriumDetector([]);
    world.step();
    expect(detector.update(world.time)).toMatchObject({ settled: false, maxSpeed: 0 });
  });

  it('rejects bad options', () => {
    expect(() => new EquilibriumDetector([], { restSpeed: 0 })).toThrow(RangeError);
    expect(() => new EquilibriumDetector([], { settleTime: -1 })).toThrow(RangeError);
  });

  it('bounds the speed of every point: |v| + |ω|·r', () => {
    const { world, stick } = droppedStick(STICK_SIM_TUNING.playDampingRatio);
    const J = world.jolt;
    const id = stick.segments[0]!.jolt.GetID();
    const v = new J.Vec3(3, 0, 4);
    const w = new J.Vec3(0, 2, 0);
    world.bodyInterface.SetLinearAndAngularVelocity(id, v, w);
    J.destroy(v);
    J.destroy(w);
    expect(peakPointSpeed(stick.segments[0]!, 1.5)).toBeCloseTo(5 + 2 * 1.5, 5);
  });
});
