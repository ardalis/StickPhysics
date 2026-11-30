// Explosion trigger building blocks (#15): the stick friction control, the poke, and the explosion
// detector. The woven bomb itself is tested in `explosion.test.ts`.
import { afterEach, describe, expect, it } from 'vitest';
import { DemoScene } from './demo-scene';
import { ExplosionDetector } from './explosion';
import { StickFriction } from './friction-control';
import { SURFACES, combinedFriction } from './ground';
import { vec3 } from './math';
import { pokeStick } from './poke';
import { SCENE_DESCRIPTION_VERSION, type SceneDescription } from './scene-description';
import { createStick } from './stick-body';
import { DEFAULT_STICK, STICK_PRESETS } from './stick-definition';
import { relativeError } from './testing/helpers';
import { energyToSim, impulseFromSim, impulseToSim } from './units';
import { PhysicsWorld } from './world';

const cleanup: { dispose(): void }[] = [];
afterEach(() => {
  for (const item of cleanup.splice(0).reverse()) item.dispose();
});

/** Float32 velocities in Jolt: momentum sums agree to well under 0.1%. */
const MOMENTUM_TOLERANCE = 1e-3;

function zeroGravityStick() {
  const world = new PhysicsWorld({ gravity: vec3(0, 0, 0) });
  cleanup.push(world);
  const stick = createStick(world, DEFAULT_STICK, { position: vec3(0, 10, 0) });
  return { world, stick };
}

describe('impulse units', () => {
  it('converts N·s to kg·cm/s and back', () => {
    expect(impulseToSim(0.01)).toBeCloseTo(1, 12); // 10 mN·s = 1 kg·cm/s
    expect(impulseFromSim(impulseToSim(0.123))).toBeCloseTo(0.123, 12);
  });
});

describe('StickFriction', () => {
  function scene(preset: 'builder' | 'drop' = 'builder') {
    const description: SceneDescription = {
      version: SCENE_DESCRIPTION_VERSION,
      sticks: ['a', 'b'].map((id, i) => ({
        id,
        definition: i === 0 ? DEFAULT_STICK : STICK_PRESETS.jumbo,
        pose: { x: i * 3, z: 0, height: 1, yaw: 0, tilt: 0 },
        held: false,
      })),
    };
    const demo = new DemoScene({ preset, description });
    cleanup.push(demo);
    return demo;
  }
  const segmentFriction = (demo: DemoScene, i: number) =>
    demo.sticks[i]!.stick.segments.map((s) => s.friction);

  it("starts with every stick at its definition's μ and changes live bodies", () => {
    const demo = scene();
    const f = demo.friction;
    expect(f.names).toEqual(['a', 'b']);
    expect(f.global).toBeUndefined();
    expect(f.effective('a')).toBeCloseTo(DEFAULT_STICK.staticFriction, 6);
    f.setGlobal(0.1);
    for (const mu of [...segmentFriction(demo, 0), ...segmentFriction(demo, 1)]) {
      expect(mu).toBeCloseTo(0.1, 6);
    }
    f.setGlobal(undefined);
    for (const mu of segmentFriction(demo, 0)) {
      expect(mu).toBeCloseTo(DEFAULT_STICK.staticFriction, 6);
    }
  });

  it('lets a per-stick override win over the global value, until cleared', () => {
    const demo = scene();
    const f = demo.friction;
    f.setGlobal(0.3);
    f.setOverride('b', 0.05);
    expect(f.effective('a')).toBeCloseTo(0.3, 9);
    expect(f.effective('b')).toBeCloseTo(0.05, 9);
    for (const mu of segmentFriction(demo, 1)) expect(mu).toBeCloseTo(0.05, 6);
    f.setOverride('b', undefined);
    for (const mu of segmentFriction(demo, 1)) expect(mu).toBeCloseTo(0.3, 6);
  });

  it("keeps the stick–ground pair at the surface's value while the global value changes", () => {
    const demo = scene('drop');
    const stick = () => demo.sticks[0]!.stick.segments[0]!.friction;
    for (const mu of [0.02, 0.4, 1.5]) {
      demo.friction.setGlobal(mu);
      expect(combinedFriction(stick(), demo.ground.friction)).toBeCloseTo(
        SURFACES.table.stickPairFriction,
        5,
      );
    }
    // A new surface is solved against the global value too.
    demo.friction.setGlobal(0.1);
    demo.setSurface('carpet');
    expect(combinedFriction(stick(), demo.ground.friction)).toBeCloseTo(
      SURFACES.carpet.stickPairFriction,
      5,
    );
  });

  it('copies settings to a rebuilt scene, dropping overrides for sticks it lacks', () => {
    const before = scene();
    before.friction.setGlobal(0.2);
    before.friction.setOverride('b', 0.07);
    const after = new DemoScene({ preset: 'drop' });
    cleanup.push(after);
    after.friction.copyFrom(before.friction);
    expect(after.friction.global).toBe(0.2);
    expect(after.friction.overrideEntries()).toEqual([]);
    expect(after.sticks[0]!.stick.segments[0]!.friction).toBeCloseTo(0.2, 6);
  });

  it('rejects bad values and unknown sticks', () => {
    const f = scene().friction;
    expect(() => f.setGlobal(-0.1)).toThrow(RangeError);
    expect(() => f.setGlobal(Number.NaN)).toThrow(RangeError);
    expect(() => f.setGlobal(3)).toThrow(RangeError);
    expect(() => f.setOverride('nope', 0.1)).toThrow(RangeError);
    expect(() => new StickFriction([...scene().sticks, ...scene().sticks])).toThrow(/duplicate/);
  });
});

describe('pokeStick', () => {
  it("gives the stick the impulse's momentum, at the nearest segment", () => {
    const { world, stick } = zeroGravityStick();
    const impulse = vec3(0, 0, impulseToSim(0.002)); // 2 mN·s across the stick
    const tip = stick.segments[0]!.position();
    const result = pokeStick(stick, vec3(tip.x - 0.1, tip.y, tip.z), impulse);
    expect(result.segmentIndex).toBe(0);
    expect(result.work).toBeGreaterThan(0);
    // The joints share the push within a frame; total momentum is the impulse (no gravity).
    world.step();
    const m = stick.params.segmentMass;
    const p = stick.segments.reduce((sum, s) => sum + m * s.linearVelocity().z, 0);
    expect(relativeError(p, impulse.z)).toBeLessThan(MOMENTUM_TOLERANCE);
    // A push at the tip, across the stick, also turns it (about y).
    const spin = stick.segments[4]!.angularVelocity();
    expect(Math.abs(spin.y)).toBeGreaterThan(0.1);
  });

  it('does no more work than the struck segment can take: p²/2m from rest', () => {
    const { stick } = zeroGravityStick();
    const segment = stick.segments[4]!;
    const p = impulseToSim(0.001);
    const { work } = pokeStick(stick, segment.position(), vec3(p, 0, 0));
    expect(relativeError(work, (p * p) / (2 * stick.params.segmentMass))).toBeLessThan(1e-3);
  });

  it('refuses non-finite input and held sticks', () => {
    const { stick } = zeroGravityStick();
    const at = stick.segments[0]!.position();
    expect(() => pokeStick(stick, at, vec3(Number.NaN, 0, 0))).toThrow(RangeError);
    stick.setHeld(true);
    expect(() => pokeStick(stick, at, vec3(1, 0, 0))).toThrow(/held/);
  });
});

describe('ExplosionDetector', () => {
  const mJ = (v: number) => energyToSim(v / 1000);
  const quiet = mJ(1e-4); // 0.1 µJ

  it('arms when a loaded bomb is quiet and fires once when it lets go', () => {
    const d = new ExplosionDetector();
    expect(d.update(quiet, mJ(118))).toBe(false);
    expect(d.armed).toBe(true);
    expect(d.storedEnergy).toBeCloseTo(mJ(118), 9);
    // The release: KE spikes while the stored energy falls.
    expect(d.update(mJ(5), mJ(100))).toBe(true);
    expect(d.update(mJ(30), mJ(40))).toBe(false); // the same explosion
    expect(d.explosions).toBe(1);
    // Quiet again, nothing stored: not armed.
    d.update(quiet, mJ(0.01));
    expect(d.armed).toBe(false);
  });

  it('ignores loading, a poke that does not set it off, and scenes with no bomb', () => {
    const d = new ExplosionDetector();
    // Loading: the stored energy rises; any motion is no release.
    for (const e of [0, 20, 60, 118]) expect(d.update(mJ(2), mJ(e))).toBe(false);
    d.update(quiet, mJ(118));
    // A poke: a KE spike, but the weave keeps its energy.
    expect(d.update(mJ(30), mJ(119))).toBe(false);
    expect(d.armed).toBe(true);
    // A dropped stick: no stored energy, so nothing to explode.
    const drop = new ExplosionDetector();
    drop.update(quiet, 0);
    expect(drop.update(mJ(1.5), 0)).toBe(false);
  });

  it('forgets on reset and validates its options', () => {
    const d = new ExplosionDetector();
    d.update(quiet, mJ(118));
    d.reset();
    expect(d.update(mJ(5), mJ(10))).toBe(false);
    expect(() => new ExplosionDetector({ spikeFraction: 0 })).toThrow(RangeError);
    expect(() => new ExplosionDetector({ minStored: -1 })).toThrow(RangeError);
  });
});
