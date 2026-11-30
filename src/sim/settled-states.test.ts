// Settled states (#131): a world's state as bytes, restored into a fresh world of the same scene,
// continues exactly as the original would have; and the shipped woven bomb states still match a
// fresh settle. Headless, deterministic stepping (see the `physics-testing` skill).
import { describe, expect, it } from 'vitest';
import { DemoScene } from './demo-scene';
import { DEFAULT_REST_SPEED } from './equilibrium';
import { pokeStick } from './poke';
import {
  SettledStateCache,
  decodeSettledState,
  encodeSettledState,
  fromBase64,
  settledStateKey,
  toBase64,
  type StoredSettledState,
} from './settled-states';
import { BAKED_SETTLED_STATES } from './settled-states.data';
import { BAKED_STICKS, bakeWovenBomb } from './settled-states-bake';
import { STICK_PRESETS } from './stick-definition';
import { impulseToSim } from './units';
import { vec3 } from './math';

const SLOW = { timeout: 300_000 };

/** Every body's position and linear velocity, in body order. */
function bodyState(scene: DemoScene): number[] {
  return scene.bodies.flatMap(({ body }) => {
    const p = body.position();
    const v = body.linearVelocity();
    return [p.x, p.y, p.z, v.x, v.y, v.z];
  });
}

/** Loads the woven bomb the slow way: steps until its loader has finished. */
function armNaturally(stick = STICK_PRESETS.standard): DemoScene {
  const scene = new DemoScene({ preset: 'basket-weave', stick });
  while (scene.weave!.phase === 'loading') scene.world.step();
  return scene;
}

/** Builds the woven bomb and restores `stored` into it, as the worker does. */
function armFromState(stored: StoredSettledState, stick = STICK_PRESETS.standard): DemoScene {
  const scene = new DemoScene({ preset: 'basket-weave', stick });
  const { world, settler } = decodeSettledState(stored);
  expect(scene.world.restoreSerializedState(world)).toBe(true);
  scene.weave!.restore(settler);
  return scene;
}

/** Pokes row-2 at its centre crossing, straight down, with the explosion tests' 10 mN·s. */
function poke(scene: DemoScene): void {
  const stick = scene.sticks.find((s) => s.name === 'row-2')!.stick;
  const at = stick.segments[4]!.position();
  pokeStick(stick, at, vec3(0, -impulseToSim(0.01), 0));
}

describe('base64', () => {
  it('round-trips every length and byte value', () => {
    for (const length of [0, 1, 2, 3, 4, 5, 256]) {
      const bytes = Uint8Array.from({ length }, (_, i) => (i * 37 + length) & 255);
      expect(fromBase64(toBase64(bytes))).toEqual(bytes);
    }
    expect(toBase64(Uint8Array.of(77, 97, 110))).toBe('TWFu');
    expect(toBase64(Uint8Array.of(77))).toBe('TQ==');
    expect(() => fromBase64('not base64!')).toThrow(RangeError);
  });
});

describe('settledStateKey', () => {
  const scene = {
    preset: 'basket-weave' as const,
    stickDefinition: STICK_PRESETS.standard,
    surface: 'table' as const,
    gravitySI: 9.81,
  };

  it('covers the stick, surface and gravity but not the stick’s name', () => {
    const key = settledStateKey(scene);
    expect(key).toBeDefined();
    expect(
      settledStateKey({ ...scene, stickDefinition: { ...scene.stickDefinition, name: 'Mine' } }),
    ).toBe(key);
    expect(settledStateKey({ ...scene, gravitySI: 9.8 })).not.toBe(key);
    expect(settledStateKey({ ...scene, surface: 'carpet' })).not.toBe(key);
    expect(
      settledStateKey({
        ...scene,
        stickDefinition: { ...scene.stickDefinition, staticFriction: 0.5 },
      }),
    ).not.toBe(key);
  });

  it('is undefined for scenes that do not settle at load', () => {
    expect(settledStateKey({ ...scene, preset: 'builder' })).toBeUndefined();
    expect(settledStateKey({ ...scene, preset: 'three-point-bend' })).toBeUndefined();
  });
});

describe('SettledStateCache', () => {
  const state = (key: string): StoredSettledState => ({
    key,
    frameCount: 1,
    bytes: '',
    settler: { phase: 'settled' },
  });

  it('keeps the newest states up to its limit, baked ones first', () => {
    const cache = new SettledStateCache([state('a')], 2);
    cache.set(state('b'));
    cache.set(state('c'));
    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('b')).toBeDefined();
    expect(cache.get('c')).toBeDefined();
    cache.delete('c');
    expect(cache.get('c')).toBeUndefined();
  });
});

describe('PhysicsWorld.serializeState', () => {
  it('restored into a fresh world of the same scene, continues bit for bit', SLOW, () => {
    const original = armNaturally();
    try {
      const key = settledStateKey(original)!;
      const stored = encodeSettledState(
        key,
        original.world.serializeState(),
        original.weave!.capture(),
      );
      const restored = armFromState(stored);
      try {
        expect(restored.weave!.phase).toBe('armed');
        expect(restored.world.frameCount).toBe(original.world.frameCount);
        expect(bodyState(restored)).toEqual(bodyState(original));
        const storedEnergy = restored.weave!.weave.elasticEnergy();
        // At rest, then poked: the explosion runs exactly as it does in the original.
        for (let i = 0; i < 20; i++) {
          original.world.step();
          restored.world.step();
        }
        poke(original);
        poke(restored);
        for (let i = 0; i < 480; i++) {
          original.world.step();
          restored.world.step();
        }
        expect(bodyState(restored)).toEqual(bodyState(original));
        // It went off: the sticks have let go of most of their energy.
        expect(restored.weave!.weave.elasticEnergy()).toBeLessThan(0.5 * storedEnergy);
      } finally {
        restored.dispose();
      }
    } finally {
      original.dispose();
    }
  });

  it('is refused by a world of another scene, which is left as it was', SLOW, () => {
    const bomb = new DemoScene({ preset: 'basket-weave' });
    const other = new DemoScene({ preset: 'three-point-bend' });
    try {
      const before = bodyState(other);
      const gravity = other.world.gravity();
      expect(other.world.restoreSerializedState(bomb.world.serializeState())).toBe(false);
      expect(bodyState(other)).toEqual(before);
      expect(other.world.gravity()).toEqual(gravity);
      expect(other.world.frameCount).toBe(0);
    } finally {
      bomb.dispose();
      other.dispose();
    }
  });

  it('keeps the world’s own gravity', () => {
    const a = new DemoScene({ preset: 'basket-weave' });
    const b = new DemoScene({ preset: 'basket-weave', gravitySI: 3 });
    try {
      const gravity = b.world.gravity();
      expect(b.world.restoreSerializedState(a.world.serializeState())).toBe(true);
      expect(b.world.gravity()).toEqual(gravity);
    } finally {
      a.dispose();
      b.dispose();
    }
  });
});

/**
 * How far a shipped state's arming frame may be from a fresh settle's, frames. The detector arms
 * on the first frame after 0.5 s below the rest speed; float-level differences between platforms
 * leave that frame where it is or move it by one, while a physics change moves it by many.
 */
const ARM_FRAME_TOLERANCE = 2;
/**
 * How far any segment of a shipped state may be from a fresh settle's, cm (0.01 mm): a hundredth
 * of a stick's thickness and 10× below the render's pose tolerance (`DEFAULT_POSE_TOLERANCE`, so
 * not visible), yet far above float-level differences between platforms at rest.
 */
const POSITION_TOLERANCE = 0.001;
/** Relative difference allowed in the stored elastic energy (1%). */
const ENERGY_TOLERANCE = 0.01;

/** Every segment's position, in body order. */
function positions(scene: DemoScene): number[] {
  return scene.bodies.flatMap(({ body }) => {
    const p = body.position();
    return [p.x, p.y, p.z];
  });
}

describe('the shipped settled states (settled-states.data.ts)', () => {
  it('cover every baked stick', () => {
    expect(BAKED_SETTLED_STATES.map((s) => s.key)).toEqual(
      BAKED_STICKS.map((stick) =>
        settledStateKey({
          preset: 'basket-weave',
          stickDefinition: STICK_PRESETS[stick],
          surface: 'table',
          gravitySI: 9.81,
        }),
      ),
    );
  });

  describe.each(BAKED_STICKS)('the %s woven bomb', (stick) => {
    it(
      'still matches a fresh settle (else run `npm run bake:settled`)',
      { timeout: 300_000 },
      () => {
        const shipped = BAKED_SETTLED_STATES.find(
          (s) =>
            s.key ===
            settledStateKey({
              preset: 'basket-weave',
              stickDefinition: STICK_PRESETS[stick],
              surface: 'table',
              gravitySI: 9.81,
            }),
        )!;
        const fresh = bakeWovenBomb(stick);
        const hint = 'the physics changed: run `npm run bake:settled` and commit the result';
        // Not bit for bit: the last bits of the float path differ between platforms (CI's Linux
        // settled the jumbo bomb on the same frame as Windows, with a different residual speed in
        // the 1e-4 cm/s range), so the states are compared within tolerances that still catch
        // any change to the physics.
        expect(fresh.settler.phase, hint).toBe(shipped.settler.phase);
        expect(fresh.settler.outcome?.settled, hint).toBe(true);
        expect(shipped.settler.outcome?.settled, hint).toBe(true);
        // The residual speed is float noise: only that both are at rest is compared.
        expect(fresh.settler.outcome!.maxSpeed, hint).toBeLessThan(DEFAULT_REST_SPEED);
        expect(shipped.settler.outcome!.maxSpeed, hint).toBeLessThan(DEFAULT_REST_SPEED);
        expect(Math.abs(shipped.frameCount - fresh.frameCount), hint).toBeLessThanOrEqual(
          ARM_FRAME_TOLERANCE,
        );
        const a = armFromState(shipped, STICK_PRESETS[stick]);
        const b = armFromState(fresh, STICK_PRESETS[stick]);
        try {
          const pa = positions(a);
          const pb = positions(b);
          const worst = Math.max(...pa.map((v, i) => Math.abs(v - pb[i]!)));
          expect(worst, `${hint} (furthest segment apart: ${worst} cm)`).toBeLessThanOrEqual(
            POSITION_TOLERANCE,
          );
          const ea = a.weave!.weave.elasticEnergy();
          const eb = b.weave!.weave.elasticEnergy();
          expect(Math.abs(ea - eb) / eb, hint).toBeLessThanOrEqual(ENERGY_TOLERANCE);
        } finally {
          a.dispose();
          b.dispose();
        }
      },
    );
  });
});
