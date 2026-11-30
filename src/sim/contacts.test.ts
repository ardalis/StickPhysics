import { afterEach, describe, expect, it } from 'vitest';
import { ContactCounter } from './contacts';
import { vec3 } from './math';
import { stepFor, stepUntil } from './testing/helpers';
import { PhysicsWorld, type SimBody } from './world';

const cleanup: { dispose(): void }[] = [];
afterEach(() => {
  for (const item of cleanup.splice(0).reverse()) item.dispose();
});

function scene(): { world: PhysicsWorld; box: SimBody } {
  const world = new PhysicsWorld();
  cleanup.push(world);
  world.addBox({ halfExtents: vec3(50, 1, 50), position: vec3(0, -1, 0), motion: 'static' });
  const box = world.addBox({
    halfExtents: vec3(1, 0.5, 1),
    position: vec3(0, 5, 0),
    motion: 'dynamic',
    mass: 0.01,
  });
  return { world, box };
}

describe('ContactCounter', () => {
  it('counts nothing in free fall and one pair once the box rests on the ground', () => {
    const { world, box } = scene();
    const counter = new ContactCounter(world);
    cleanup.push(counter);
    expect(counter.count).toBe(0);

    stepFor(world, 0.05); // fallen ≈ 1.2 cm of 4.5 cm
    expect(counter.count).toBe(0);

    const resting = stepUntil(
      world,
      () => Math.abs(box.linearVelocity().y) < 0.01 && box.position().y < 0.52,
      3,
    );
    expect(resting).toBe(true);
    stepFor(world, 0.1);
    expect(counter.count).toBe(1); // one manifold per touching pair, not per corner

    counter.markStale();
    expect(counter.count).toBeUndefined();
    world.step();
    expect(counter.count).toBe(1);
  });

  it('detaches on dispose, so another listener can take its place', () => {
    const { world } = scene();
    const first = new ContactCounter(world);
    expect(() => new ContactCounter(world)).toThrow(/already has a contact listener/);
    first.dispose();
    first.dispose(); // safe twice
    expect(first.count).toBe(0);
    stepFor(world, 1); // Jolt must not call the freed listener

    const second = new ContactCounter(world);
    cleanup.push(second);
    stepFor(world, 0.1);
    expect(second.count).toBe(1);
  });
});
