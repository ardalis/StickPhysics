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
import { useReferencePasses, type ReferencePasses } from './testing/reference-step-passes';
import {
  JOLT_MIN_ROTATION_STEP,
  NonFiniteBodyStateError,
  PhysicsWorld,
  type SimBody,
} from './world';

const worlds: PhysicsWorld[] = [];
const references: ReferencePasses[] = [];
afterEach(() => {
  for (const reference of references.splice(0)) reference.dispose();
  for (const world of worlds.splice(0)) world.dispose();
});

/** Runs the pre-#17 passes in `world` (disposed after the test). */
function useReference(world: PhysicsWorld): ReferencePasses {
  const reference = useReferencePasses(world);
  references.push(reference);
  return reference;
}

/** The world's private non-finite guard, called directly (no step in between). */
const guard = (world: PhysicsWorld) =>
  (world as unknown as { assertFiniteBodies(): void }).assertFiniteBodies();

/** The error `fn` throws. */
function thrown(fn: () => void): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('expected a throw');
}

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
    const counter = useReference(reference.world);
    const both = (fn: (s: Scene) => void) => {
      fn(current);
      fn(reference);
    };

    both((s) => stepFor(s.world, 0.25));
    expect(state(current.world)).toEqual(state(reference.world));
    // The resting stick's segments took the rotation pass's slow path. (The fast skip and its
    // threshold are pinned by the near-cutoff test below.)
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

    const error = thrown(() => world.step());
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

  it('match the getter-based passes for spins either side of the cutoff', () => {
    // Free cubes in zero gravity spinning at the cutoff |ω|·h = JOLT_MIN_ROTATION_STEP times
    // these factors: the world's own margin (1 − 1e-6), the fast-skip margin (1e-9) and Jolt's
    // float32 rounding all fall within this range. A wrong fast-skip threshold leaves some
    // of them unrotated or rotated twice, and the runs drift apart.
    const FACTORS = [
      0.5,
      0.99,
      1 - 2e-6,
      1 - 1e-6,
      1 - 5e-7,
      1 - 1e-9,
      1,
      1 + 1e-9,
      1 + 1e-6,
      1.01,
      2,
    ];
    const build = () => {
      const world = new PhysicsWorld({ gravity: vec3(0, 0, 0) });
      worlds.push(world);
      for (const [i, factor] of FACTORS.entries()) {
        const box = world.addBox({
          halfExtents: vec3(0.5, 0.5, 0.5),
          position: vec3(3 * i, 0, 0),
          rotation: quatFromAxisAngle(vec3(1, 0, 0), 0.3 * i),
          motion: 'dynamic',
          mass: 1,
        });
        const speed = (factor * JOLT_MIN_ROTATION_STEP) / world.substepDt;
        withTemps(world.jolt, (t) =>
          world.bodyInterface.SetAngularVelocity(
            box.jolt.GetID(),
            t.vec3(vec3(0.6 * speed, 0, 0.8 * speed)),
          ),
        );
      }
      return world;
    };
    const current = build();
    const reference = build();
    const counter = useReference(reference);
    stepFor(current, 0.1);
    stepFor(reference, 0.1);
    expect(state(current)).toEqual(state(reference));
    expect(counter.rotated).toBeGreaterThan(0);
  });
});

describe('the non-finite guard reads Jolt’s heap (#17)', () => {
  // Called straight after poisoning one quantity, so Jolt never integrates it into another.
  // The finite components are distinct, so a component read from the wrong offset shows up in
  // the reported values. NaN rather than ∞: Jolt's velocity setters clamp an infinite vector to
  // (0, 0, NaN). Not the rotation: `SetRotation` also moves the body's origin about its centre
  // of mass, so a NaN rotation makes the position NaN first. The guard reads the rotation as the
  // rotation pass does, which the bit-identical runs above check.
  const cases = [
    { quantity: 'position', values: [1.5, NaN, -2.25] },
    { quantity: 'linear velocity', values: [1.5, -2.25, NaN] },
    { quantity: 'angular velocity', values: [NaN, 3.5, -4.75] },
  ] as const;

  it.each(cases)('reports a non-finite $quantity with its components', ({ quantity, values }) => {
    const { world, box } = scene();
    world.step();
    const J = world.jolt;
    const id = box.jolt.GetID();
    withTemps(J, (t) => {
      const [a, b, c] = values as readonly number[];
      if (quantity === 'position') {
        world.bodyInterface.SetPosition(id, t.rvec3(vec3(a!, b!, c!)), J.EActivation_DontActivate);
      } else if (quantity === 'linear velocity') {
        world.bodyInterface.SetLinearVelocity(id, t.vec3(vec3(a!, b!, c!)));
      } else {
        world.bodyInterface.SetAngularVelocity(id, t.vec3(vec3(a!, b!, c!)));
      }
    });

    const e = thrown(() => guard(world));
    expect(e).toBeInstanceOf(NonFiniteBodyStateError);
    expect((e as NonFiniteBodyStateError).body).toBe(box);
    expect((e as NonFiniteBodyStateError).quantity).toBe(quantity);
    expect((e as Error).message).toContain(`non-finite ${quantity} (${values.join(', ')})`);
  });
});
