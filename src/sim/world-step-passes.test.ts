/**
 * The per-frame passes `PhysicsWorld.step` runs besides Jolt's own `Step` (#17): the
 * skipped-rotation pass (#34) and the non-finite guard (#87) read Jolt's vectors straight from
 * its heap and walk a cached body list. They must do exactly what the getter-based passes before
 * #17 did (`testing/reference-step-passes.ts`): same floats, same order, bit-identical runs.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { addGround } from './ground';
import { withTemps } from './jolt-memory';
import { quatFromAxisAngle, vec3 } from './math';
import { createStick, type SegmentedStick } from './stick-body';
import { DEFAULT_STICK } from './stick-definition';
import { stepFor } from './testing/helpers';
import { useReferencePasses } from './testing/reference-step-passes';
import { NonFiniteBodyStateError, PhysicsWorld, type SimBody } from './world';

const worlds: PhysicsWorld[] = [];
afterEach(() => {
  for (const world of worlds.splice(0)) world.dispose();
});

interface Scene {
  readonly world: PhysicsWorld;
  readonly stick: SegmentedStick;
  readonly box: SimBody;
}

/**
 * A stick resting on the ground, whose segments turn slower than Jolt's rotation cutoff (the
 * #34 path), and a box tumbling onto it, which spins far faster (the path Jolt integrates).
 */
function scene(): Scene {
  const world = new PhysicsWorld();
  worlds.push(world);
  addGround(world);
  const stick = createStick(world, DEFAULT_STICK, { position: vec3(0, 0.11, 0) });
  const box = world.addBox({
    halfExtents: vec3(0.5, 0.3, 0.4),
    position: vec3(2, 3, 0.5),
    rotation: quatFromAxisAngle(vec3(1, 2, 3), 0.7),
    motion: 'dynamic',
    mass: 0.002,
    label: 'box',
  });
  withTemps(world.jolt, (t) =>
    world.bodyInterface.SetAngularVelocity(box.jolt.GetID(), t.vec3(vec3(3, -7, 11))),
  );
  return { world, stick, box };
}

/** Every body's position, rotation and velocities, read through Jolt's getters. */
function state(world: PhysicsWorld): number[] {
  return world.allBodies().flatMap((body) => {
    const p = body.position();
    const q = body.rotation();
    const v = body.linearVelocity();
    const w = body.angularVelocity();
    return [p.x, p.y, p.z, q.x, q.y, q.z, q.w, v.x, v.y, v.z, w.x, w.y, w.z];
  });
}

describe('step passes read Jolt’s heap (#17)', () => {
  it('give bit-identical runs to the getter-based passes, through body and motion changes', () => {
    const current = scene();
    const reference = scene();
    const counter = useReferencePasses(reference.world);
    const both = (fn: (s: Scene) => void) => {
      fn(current);
      fn(reference);
    };

    both((s) => stepFor(s.world, 0.25));
    expect(state(current.world)).toEqual(state(reference.world));
    // Both paths of the rotation pass ran: the resting stick's segments were rotated by it,
    // and the box spun far above the cutoff.
    expect(counter.rotated).toBeGreaterThan(0);

    // A body added and one removed rebuild the cached list; a held stick turns kinematic
    // (skipped by the rotation pass) without changing the topology, and back.
    both((s) => {
      s.world.addBox({
        halfExtents: vec3(0.2, 0.2, 0.2),
        position: vec3(-2, 1, 0),
        motion: 'dynamic',
        mass: 0.001,
      });
      s.stick.setHeld(true);
      stepFor(s.world, 0.05);
      s.world.removeBody(s.box);
      s.stick.setHeld(false);
      stepFor(s.world, 0.1);
    });
    expect(state(current.world)).toEqual(state(reference.world));
    expect(state(current.world).every(Number.isFinite)).toBe(true);
  });

  it('the guard checks bodies added after the first frame and names them', () => {
    const { world } = scene();
    world.step();
    const late = world.addBox({
      halfExtents: vec3(0.5, 0.5, 0.5),
      position: vec3(5, 5, 5),
      motion: 'dynamic',
      mass: 0.001,
      label: 'late box',
    });
    world.step();
    withTemps(world.jolt, (t) =>
      world.bodyInterface.SetLinearVelocity(late.jolt.GetID(), t.vec3(vec3(0, 0, Infinity))),
    );

    let error: unknown;
    try {
      world.step();
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(NonFiniteBodyStateError);
    const e = error as NonFiniteBodyStateError;
    expect(e.body).toBe(late);
    // The infinite velocity was integrated into the position within the frame; the guard checks
    // position first. The values it reports are the ones Jolt's getters return.
    expect(e.quantity).toBe('position');
    const p = late.position();
    expect(Number.isFinite(p.z)).toBe(false);
    expect(e.message).toContain(`(${p.x}, ${p.y}, ${p.z})`);
  });

  it('the guard reports a non-finite rotation with all four components', () => {
    const { world, box } = scene();
    world.step();
    withTemps(world.jolt, (t) =>
      world.bodyInterface.SetRotation(
        box.jolt.GetID(),
        t.quat({ x: NaN, y: 0, z: 0, w: 1 }),
        world.jolt.EActivation_DontActivate,
      ),
    );
    expect(() => world.step()).toThrow(/box \(Jolt body \d+\) has a non-finite \w+/);
    const r = box.rotation();
    expect(Number.isNaN(r.x)).toBe(true);
  });
});
