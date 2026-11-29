import { afterEach, describe, expect, it, vi } from 'vitest';
import { getJolt } from './jolt';
import { readQuat, readVec3, withTemps } from './jolt-memory';

describe('withTemps', () => {
  const jolt = getJolt();

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('destroys every temporary it created, in reverse order', () => {
    const destroy = vi.spyOn(jolt, 'destroy');
    const made: unknown[] = [];

    const length = withTemps(jolt, (t) => {
      const a = t.vec3({ x: 3, y: 4, z: 0 });
      made.push(a, t.rvec3({ x: 1, y: 2, z: 3 }), t.quat({ x: 0, y: 0, z: 0, w: 1 }));
      made.push(t.keep(new jolt.Vec3(0, 0, 0)));
      expect(destroy).not.toHaveBeenCalled();
      return a.Length();
    });

    expect(length).toBeCloseTo(5, 6);
    expect(destroy.mock.calls.map(([obj]) => obj)).toEqual([...made].reverse());
  });

  it('destroys temporaries when the callback throws', () => {
    const destroy = vi.spyOn(jolt, 'destroy');

    expect(() =>
      withTemps(jolt, (t) => {
        t.vec3({ x: 1, y: 2, z: 3 });
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('rejects async callbacks, whose temporaries would be destroyed too early', () => {
    expect(() => withTemps(jolt, async () => 1)).toThrow(/synchronous/);
  });
});

describe('readVec3 / readQuat', () => {
  it('copy Jolt values into plain objects', () => {
    const jolt = getJolt();
    withTemps(jolt, (t) => {
      const v = t.vec3({ x: 1, y: -2, z: 3.5 });
      const q = t.quat({ x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 });

      const plain = readVec3(v);
      v.Set(9, 9, 9);

      expect(plain).toEqual({ x: 1, y: -2, z: 3.5 });
      const rotation = readQuat(q);
      expect(rotation.y).toBeCloseTo(Math.SQRT1_2, 6);
      expect(rotation.w).toBeCloseTo(Math.SQRT1_2, 6);
    });
  });
});
