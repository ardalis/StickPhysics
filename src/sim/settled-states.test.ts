// Settled states (#131): a world's state as bytes, restored into a fresh world of the same scene,
// continues exactly as the original would have; and the shipped woven bomb states still match a
// fresh settle. Headless, deterministic stepping (see the `physics-testing` skill).
import { describe, expect, it } from 'vitest';
import { DemoScene } from './demo-scene';
import { DEFAULT_REST_SPEED, EquilibriumDetector } from './equilibrium';
import { pokeStick } from './poke';
import {
  SettledStateCache,
  builderSettledStateKey,
  decodeSettledState,
  encodeSettledState,
  fromBase64,
  settledStateKey,
  toBase64,
  type StoredSettledState,
} from './settled-states';
import { BAKED_SETTLED_STATES } from './settled-states.data';
import { BAKED_BOMBS, bakeWovenBomb, type BakedBomb } from './settled-states-bake';
import { addStick, EMPTY_SCENE } from './scene-description';
import { WOVEN_PRESETS } from './scene-presets';
import { fourStickDefinition } from './four-stick-friction';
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

/** Builds the woven bomb (or `preset`) and restores `stored` into it, as the worker does. */
function armFromState(
  stored: StoredSettledState,
  stick = STICK_PRESETS.standard,
  preset: BakedBomb['preset'] = 'basket-weave',
): DemoScene {
  const scene = new DemoScene({ preset, stick });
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

  it('covers the preset: each built-in woven bomb has its own', () => {
    const keys = WOVEN_PRESETS.map((preset) => settledStateKey({ ...scene, preset }));
    for (const key of keys) expect(key).toBeDefined();
    expect(new Set(keys).size).toBe(WOVEN_PRESETS.length);
  });

  it('holds the μ the 4-stick bomb’s sticks are built with, not the scene stick’s (#120)', () => {
    // So changing FOUR_STICK_FRICTION_FACTOR invalidates its shipped state.
    const key = JSON.parse(settledStateKey({ ...scene, preset: 'four-stick' })!) as {
      stick: { staticFriction: number; kineticFriction: number };
    };
    const built = fourStickDefinition(scene.stickDefinition);
    expect(key.stick.staticFriction).toBe(built.staticFriction);
    expect(key.stick.kineticFriction).toBe(built.kineticFriction);
    expect(key.stick.staticFriction).not.toBe(scene.stickDefinition.staticFriction);
  });

  it('is undefined for scenes that do not settle at load', () => {
    expect(settledStateKey({ ...scene, preset: 'builder' })).toBeUndefined();
    expect(settledStateKey({ ...scene, preset: 'three-point-bend' })).toBeUndefined();
  });
});

describe('builderSettledStateKey (#136)', () => {
  const scene = {
    description: addStick(EMPTY_SCENE, STICK_PRESETS.standard).scene,
    stickDefinition: STICK_PRESETS.standard,
    surface: 'table' as const,
    gravitySI: 9.81,
    friction: { global: undefined, overrides: [] },
  };

  it('is the same for equal scenes, however their objects order their keys', () => {
    const reordered = {
      friction: { overrides: [], global: undefined },
      gravitySI: 9.81,
      surface: 'table' as const,
      stickDefinition: { ...STICK_PRESETS.standard },
      description: JSON.parse(JSON.stringify(scene.description)) as typeof scene.description,
    };
    expect(builderSettledStateKey(reordered)).toBe(builderSettledStateKey(scene));
  });

  it('covers the description, stick values, surface, gravity and friction, not the stick name', () => {
    const key = builderSettledStateKey(scene);
    expect(
      builderSettledStateKey({
        ...scene,
        stickDefinition: { ...scene.stickDefinition, name: 'Mine' },
      }),
    ).toBe(key);
    const moved = {
      ...scene.description,
      sticks: scene.description.sticks.map((s) => ({ ...s, pose: { ...s.pose, x: s.pose.x + 1 } })),
    };
    const variants = [
      { ...scene, description: moved },
      { ...scene, stickDefinition: { ...scene.stickDefinition, staticFriction: 0.5 } },
      { ...scene, surface: 'carpet' as const },
      { ...scene, gravitySI: 9.8 },
      { ...scene, friction: { global: 0.2, overrides: [] } },
    ];
    const keys = variants.map(builderSettledStateKey);
    for (const k of keys) expect(k).not.toBe(key);
    expect(new Set(keys).size).toBe(variants.length);
  });

  it('never collides with a woven bomb’s key', () => {
    const woven = WOVEN_PRESETS.map((preset) => settledStateKey({ ...scene, preset }));
    expect(woven).not.toContain(builderSettledStateKey(scene));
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

// The guard on the shipped states (#131). Measured in Node (Windows, 2026-11-30) by settling each
// bomb afresh with gravity perturbed by ±1e-7 to ±3e-6 (relative, 10 runs: float-level noise, the
// kind that differs between platforms), and with small deliberate physics changes:
//
//                                    natural spread      E ±1%        density +1%   μ +1%
//   jumbo    furthest segment        ≤ 0.033 mm          0.027 mm     0.020 mm      0.008 mm
//            stored energy           ≤ 0.009 %           0.94 %       0.034 %       0.006 %
//            arming frame            ± 0                 0            0             0
//   standard furthest segment        ≤ 1.24 mm           1.25 mm      1.24 mm       1.24 mm
//            stored energy           ≤ 0.15 %            0.95 %       0.014 %       0.12 %
//            arming frame            up to −349          −218         +391          −296
//
// The Arrowhead (#121), the same way over ±1e-7 to ±3e-5 (11 runs): furthest segment ≤ 0.25 mm,
// stored energy ≤ 0.48 %, arming time 2.98–3.51 s (3.21 s unperturbed). Its stored energy alone
// cannot tell a 1% change in E from noise, so for it the hold check below carries the guard:
// restored, its peak speed is 0.0091 cm/s as shipped, 1.75–1.81 cm/s with E ±1%, 4.9 with
// E +5%, and 0.016 with density +1%.
//
// The X-Wing (#122), over ±1e-7 to ±3e-5 (11 runs): furthest segment ≤ 1.62 mm, stored energy
// ≤ 0.063 %, arming time 2.47–4.06 s: the woven bombs' energy tolerance fits it, and its layout
// tolerance is 2× its own spread (X_WING_LAYOUT_TOLERANCE). Restored, its peak
// speed is 0.0062 cm/s as shipped, 0.81–0.94 cm/s with E ±1%, 14 with E +5%, and 0.012 with
// density +1%.
//
// The 4-stick bomb (#120), over ±1e-7 to ±3e-5 (11 runs): furthest segment ≤ 0.61 mm, stored energy
// ≤ 0.96 %, arming time 2.45–3.02 s (2.73 s unperturbed). As for the Arrowhead, its energy
// tolerance is 3× its spread (FOUR_STICK_ENERGY_TOLERANCE) and the hold check carries the guard:
// restored, its peak speed is 0.0036 cm/s as shipped, 0.91 cm/s with E −1%, 96 with E +1% (it
// comes apart), 92 with E +5%, and 0.011 with density +1%.
//
// Position and arming time overlap: a weave rests anywhere inside its friction cones (the standard
// bomb has two rest poses 1.2 mm apart) and they cannot tell a small physics change from noise.
// Two checks do (ζ changes nothing: the bomb settles at the settling damping, so a shipped state
// stays valid when it changes):
//
// - Stored energy against a fresh settle, within the bomb's energy tolerance.
// - The shipped state, restored into today's code, stays at rest: the fastest segment's peak speed
//   over HOLD_FRAMES stays below the rest speed (DEFAULT_REST_SPEED, 0.05 cm/s). Measured peak:
//   as shipped 0.0006 (jumbo) and 0.011 (standard) cm/s; built with E ±1%, 0.055–0.075 (jumbo)
//   and 0.56–5.9 (standard); E +5%, 0.18 and 6.7; density +1%, 0.028 and 0.0096; friction −10%,
//   unchanged (the bomb still holds there, and the state stays valid).
//
// Positions are compared only coarsely, within LAYOUT_TOLERANCE, to catch a changed layout.

/** Relative difference allowed in the stored energy: 3× the natural spread, under E ±1%'s 0.95%. */
const ENERGY_TOLERANCE = 0.005;
/** The Arrowhead's: 3× its natural spread (0.48 %). */
const ARROWHEAD_ENERGY_TOLERANCE = 0.015;
/** The 4-stick bomb's: 3× its natural spread (0.96 %). */
const FOUR_STICK_ENERGY_TOLERANCE = 0.03;
/** How long a restored shipped state is held to see that it stays at rest, frames (1 s). */
const HOLD_FRAMES = 240;
/** How far any segment may be from a fresh settle's, cm (2.5 mm): 2× the natural spread. */
const LAYOUT_TOLERANCE = 0.25;
/** The X-Wing's: 2× its natural spread (1.62 mm). */
const X_WING_LAYOUT_TOLERANCE = 0.33;

const bakedKey = ({ preset, stick }: BakedBomb) =>
  settledStateKey({
    preset,
    stickDefinition: STICK_PRESETS[stick],
    surface: 'table',
    gravitySI: 9.81,
  });

/** Every segment's position, in body order. */
function positions(scene: DemoScene): number[] {
  return scene.bodies.flatMap(({ body }) => {
    const p = body.position();
    return [p.x, p.y, p.z];
  });
}

/** The fastest segment's peak speed while `scene` steps `frames` frames, cm/s. */
function peakSpeed(scene: DemoScene, frames: number): number {
  const detector = new EquilibriumDetector(scene.bodies.map((b) => b.body));
  let peak = 0;
  for (let i = 0; i < frames; i++) {
    scene.world.step();
    peak = Math.max(peak, detector.update(scene.world.time).maxSpeed);
  }
  return peak;
}

describe('the shipped settled states (settled-states.data.ts)', () => {
  it('cover every baked bomb', () => {
    expect(BAKED_SETTLED_STATES.map((s) => s.key)).toEqual(BAKED_BOMBS.map(bakedKey));
  });

  describe.each(BAKED_BOMBS)('the $stick $preset bomb', (bomb) => {
    it(
      'still matches a fresh settle, and stays at rest (else run `npm run bake:settled`)',
      { timeout: 300_000 },
      () => {
        const shipped = BAKED_SETTLED_STATES.find((s) => s.key === bakedKey(bomb))!;
        const fresh = bakeWovenBomb(bomb);
        const hint = 'the physics changed: run `npm run bake:settled` and commit the result';
        // Both armed (settled); not bit for bit, nor on the same frame (see above).
        expect(fresh.settler.phase, hint).toBe(shipped.settler.phase);
        expect(fresh.settler.outcome?.settled, hint).toBe(true);
        expect(shipped.settler.outcome?.settled, hint).toBe(true);
        const stick = STICK_PRESETS[bomb.stick];
        const a = armFromState(shipped, stick, bomb.preset);
        const b = armFromState(fresh, stick, bomb.preset);
        try {
          const ea = a.weave!.weave.elasticEnergy();
          const eb = b.weave!.weave.elasticEnergy();
          const energyApart = Math.abs(ea - eb) / eb;
          const tolerance =
            bomb.preset === 'arrowhead'
              ? ARROWHEAD_ENERGY_TOLERANCE
              : bomb.preset === 'four-stick'
                ? FOUR_STICK_ENERGY_TOLERANCE
                : ENERGY_TOLERANCE;
          expect(energyApart, `${hint} (stored energy apart: ${energyApart})`).toBeLessThanOrEqual(
            tolerance,
          );
          const pa = positions(a);
          const pb = positions(b);
          const worst = Math.max(...pa.map((v, i) => Math.abs(v - pb[i]!)));
          expect(worst, `${hint} (furthest segment apart: ${worst} cm)`).toBeLessThanOrEqual(
            bomb.preset === 'x-wing' ? X_WING_LAYOUT_TOLERANCE : LAYOUT_TOLERANCE,
          );
          const peak = peakSpeed(a, HOLD_FRAMES);
          expect(peak, `${hint} (restored, it moved at ${peak} cm/s)`).toBeLessThan(
            DEFAULT_REST_SPEED,
          );
        } finally {
          a.dispose();
          b.dispose();
        }
      },
    );
  });
});
