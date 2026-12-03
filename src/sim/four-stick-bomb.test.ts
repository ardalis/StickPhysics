// #120: the 4-stick bomb, from the owner's photo of a real one. Its layout and over/under order are
// the photo's, its sticks grip harder than plain wood (`fourStickDefinition`), and as the other
// woven bombs do, it arms in the app and goes off when triggered. Holding is checked in
// `four-stick-bomb-hold.test.ts`. Headless; sim units (cm).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DemoScene } from './demo-scene';
import { SURFACES } from './ground';
import { vec3 } from './math';
import { pokeStick } from './poke';
import { decodeSettledState } from './settled-states';
import { BAKED_SETTLED_STATES } from './settled-states.data';
import { mapStickToSim } from './stick-mapping';
import { STICK_LIMITS, STICK_PRESETS } from './stick-definition';
import { measureFrictionCascade, type CascadeMeasurement } from './testing/woven-bomb-cascade';
import {
  WEAVE_PERTURBATION_GROUPS,
  WOVEN_BOMB_MAX_ARM_TIME,
  loadWovenBomb,
  perturbedDesign,
} from './testing/woven-bombs';
import { energyToSim, impulseToSim } from './units';
import {
  FOUR_STICK_FRICTION_FACTOR,
  fourStickDefinition,
  fourStickDesign,
  planWeave,
  type WeaveCrossing,
} from './weave';

const STANDARD = STICK_PRESETS.standard;
/** Least stored energy of an armed 4-stick bomb: measured 146–157 mJ over #84's layouts. */
const MIN_STORED = energyToSim(0.1);

describe('fourStickDesign: the photo’s bomb', () => {
  const design = fourStickDesign(STANDARD);
  const p = mapStickToSim(STANDARD);
  const half = p.length / 2;
  const size = {
    length: p.length,
    thickness: 2 * p.segmentHalfExtents.y,
    width: 2 * p.segmentHalfExtents.z,
  };
  const plan = planWeave(
    design,
    design.sticks.map(() => size),
  );
  const index = (name: string) => design.sticks.findIndex((s) => s.name === name);
  const [falling, top, rising, bottom] = ['falling', 'top-bar', 'rising', 'bottom-bar'].map(
    index,
  ) as [number, number, number, number];
  const crossing = (a: number, b: number): WeaveCrossing =>
    plan.crossings.find((c) => (c.a === a && c.b === b) || (c.a === b && c.b === a))!;
  /** Where `stick` crosses `other`, cm from `stick`'s centre. */
  const along = (stick: number, other: number) => {
    const c = crossing(stick, other);
    return c.a === stick ? c.sA : c.sB;
  };
  const over = (stick: number, other: number) => crossing(stick, other).over === stick;
  /** How far in from its nearer end `stick` crosses `other`, cm. */
  const fromEnd = (stick: number, other: number) => half - Math.abs(along(stick, other));

  it('has four sticks, every pair crossing', () => {
    expect(design.sticks).toHaveLength(4);
    expect(plan.crossings).toHaveLength(6);
  });

  it('has the photo’s over/under order', () => {
    expect(over(falling, top)).toBe(true);
    expect(over(top, rising)).toBe(true);
    expect(over(rising, falling)).toBe(true);
    expect(over(falling, bottom)).toBe(true);
    expect(over(bottom, top)).toBe(true);
    expect(over(bottom, rising)).toBe(true);
  });

  it('holds each stick in a three-point bend: pressed one way near both tips, the other near its middle', () => {
    // Each stick's three crossings, as [other stick, is this stick over it]. A stick over another
    // is pushed up there; under it, pushed down. Its two outer crossings push it the same way and
    // the middle one the other way.
    const sticks: readonly [number, readonly number[]][] = [
      [falling, [top, rising, bottom]],
      [top, [falling, rising, bottom]],
      [rising, [top, falling, bottom]],
      [bottom, [falling, top, rising]],
    ];
    for (const [stick, others] of sticks) {
      const sorted = [...others].sort((a, b) => along(stick, a) - along(stick, b));
      const pushes = sorted.map((o) => over(stick, o));
      expect(pushes[0], design.sticks[stick]!.name).toBe(pushes[2]);
      expect(pushes[1], design.sticks[stick]!.name).not.toBe(pushes[0]);
      // The outer two are in the stick's outer quarters.
      for (const o of [sorted[0]!, sorted[2]!]) {
        expect(Math.abs(along(stick, o))).toBeGreaterThan(half / 2);
      }
    }
  });

  it('crosses near the tips, as the photo’s tips rest on each other, but inside both sticks', () => {
    // The bars' right ends, and the top bar's and falling's left ends (photo: tip on tip).
    for (const [a, b] of [
      [top, bottom],
      [top, falling],
    ] as const) {
      expect(fromEnd(a, b)).toBeLessThan(1.5);
      expect(fromEnd(b, a)).toBeLessThan(1.5);
    }
    for (const c of plan.crossings) {
      expect(fromEnd(c.a, c.b)).toBeGreaterThan(0.5);
      expect(fromEnd(c.b, c.a)).toBeGreaterThan(0.5);
    }
  });

  it('grips FOUR_STICK_FRICTION_FACTOR× harder than the stick it is made of', () => {
    expect(design.definition!.staticFriction).toBeCloseTo(
      FOUR_STICK_FRICTION_FACTOR * STANDARD.staticFriction,
      12,
    );
    expect(design.definition!.kineticFriction).toBeCloseTo(
      FOUR_STICK_FRICTION_FACTOR * STANDARD.kineticFriction,
      12,
    );
    // Everything else is the stick's own.
    expect({ ...design.definition!, staticFriction: 0, kineticFriction: 0 }).toEqual({
      ...STANDARD,
      staticFriction: 0,
      kineticFriction: 0,
    });
  });

  it('keeps raised friction within the stick limits, kinetic at most static', () => {
    const grippy = fourStickDefinition({ ...STANDARD, staticFriction: 1.5, kineticFriction: 1.4 });
    expect(grippy.staticFriction).toBe(STICK_LIMITS.staticFriction.max);
    expect(grippy.kineticFriction).toBe(STICK_LIMITS.staticFriction.max);
    const frictionless = fourStickDefinition({
      ...STANDARD,
      staticFriction: 0,
      kineticFriction: 0,
    });
    expect(frictionless.staticFriction).toBe(0);
  });

  it('scales with the stick', () => {
    const jumbo = fourStickDesign(STICK_PRESETS.jumbo);
    const k = mapStickToSim(STICK_PRESETS.jumbo).length / p.length;
    jumbo.sticks.forEach((s, i) => {
      expect(s.center.x).toBeCloseTo(design.sticks[i]!.center.x * k, 9);
      expect(s.center.z).toBeCloseTo(design.sticks[i]!.center.z * k, 9);
      expect(s.heading).toBeCloseTo(design.sticks[i]!.heading, 12);
    });
    expect(jumbo.definition).toEqual(fourStickDefinition(STICK_PRESETS.jumbo));
  });
});

describe('the 4-stick bomb needs its raised friction', () => {
  it('relaxes to straight sticks at plain wood’s friction', { timeout: 120_000 }, () => {
    const design = { ...fourStickDesign(STANDARD), definition: STANDARD };
    const { world, weave, loader } = loadWovenBomb(design);
    try {
      expect(loader.phase).toBe('relaxed'); // measured 0.0 mJ
      expect(weave.elasticEnergy()).toBeLessThan(MIN_STORED / 100);
    } finally {
      loader.dispose();
      world.dispose();
    }
  });
});

describe('the 4-stick bomb in the app', () => {
  let scene: DemoScene;
  let armTime: number;

  beforeAll(() => {
    scene = new DemoScene({ preset: 'four-stick' });
    const loader = scene.weave!;
    for (let i = 0; i < Math.round(WOVEN_BOMB_MAX_ARM_TIME / scene.world.frameDt); i++) {
      if (loader.phase !== 'loading') break;
      scene.world.step();
    }
    armTime = loader.armed ? scene.world.time : Number.POSITIVE_INFINITY;
  }, 120_000);

  afterAll(() => scene?.dispose());

  it('builds the four sticks of fourStickDesign, with their raised friction', () => {
    expect(scene.sticks.map((s) => s.name)).toEqual(fourStickDesign().sticks.map((s) => s.name));
    for (const { name } of scene.sticks) {
      expect(scene.friction.base(name)).toBeCloseTo(
        fourStickDefinition(STANDARD).staticFriction,
        6,
      );
    }
  });

  it('keeps the surface’s stick–ground friction', () => {
    // Jolt combines a pair as √(μ₁μ₂): the ground is solved against the sticks' raised μ.
    const pair = Math.sqrt(scene.ground.friction * scene.friction.base('falling'));
    expect(pair).toBeCloseTo(SURFACES.table.stickPairFriction, 6);
  });

  it('arms at play damping within the bound, tensioned', () => {
    expect(armTime).toBeLessThan(WOVEN_BOMB_MAX_ARM_TIME);
    for (const { stick } of scene.sticks) expect(stick.dampingRatio).toBe(STANDARD.dampingRatio);
    expect(scene.sticks.reduce((e, s) => e + s.stick.elasticEnergy(), 0)).toBeGreaterThan(
      MIN_STORED,
    );
  });

  it('stays under the modulus of rupture', () => {
    // Measured 0.68; a real stick would snap at 1.
    const stress = Math.max(...scene.sticks.flatMap((s) => s.stick.jointStressRatios()));
    expect(stress).toBeLessThan(1);
  });
});

// The poke trigger, on the armed bomb the app loads (its shipped state). Measured on a naturally
// armed one, a 10 mN·s poke straight down at each segment centre: it goes off at the top bar's
// middle (segment 4, where it lies over `rising`'s top end), at both of the top bar's end segments
// and at three of `rising`'s end segments, and at the bottom bar's segment 1. Elsewhere it holds,
// keeping 0.78–1.02 of its energy.
/** The explosion tests' poke, mN·s (the Poke tool's default). */
const POKE_MNS = 10;
/** Released: the sticks keep under this share of what they stored. */
const POKED_SHARE = 0.05;

describe('a poke on the 4-stick bomb loaded from its shipped state', () => {
  /** The bomb as the app loads it: its shipped armed state, restored. */
  const loadShipped = (): DemoScene => {
    const scene = new DemoScene({ preset: 'four-stick' });
    const shipped = BAKED_SETTLED_STATES.find((s) => s.key.includes('"preset":"four-stick"'))!;
    const { world, settler } = decodeSettledState(shipped);
    expect(scene.world.restoreSerializedState(world)).toBe(true);
    scene.weave!.restore(settler);
    expect(scene.weave!.phase).toBe('armed');
    return scene;
  };
  const elastic = (scene: DemoScene) =>
    scene.sticks.reduce((e, s) => e + s.stick.elasticEnergy(), 0);
  const pokeAt = (scene: DemoScene, name: string, segment: number) => {
    const stick = scene.sticks.find((s) => s.name === name)!.stick;
    pokeStick(
      stick,
      stick.segments[segment]!.position(),
      vec3(0, -impulseToSim(POKE_MNS / 1000), 0),
    );
    for (let i = 0; i < Math.round(1 / scene.world.frameDt); i++) scene.world.step();
  };

  it('holds when poked on the bottom bar’s middle', { timeout: 120_000 }, () => {
    const scene = loadShipped();
    try {
      const stored = elastic(scene);
      pokeAt(scene, 'bottom-bar', 3);
      expect(elastic(scene)).toBeGreaterThan(0.95 * stored); // measured 1.01
    } finally {
      scene.dispose();
    }
  });

  it('sets it off at the top bar’s middle', { timeout: 120_000 }, () => {
    const scene = loadShipped();
    try {
      const stored = elastic(scene);
      expect(stored).toBeGreaterThan(MIN_STORED);
      pokeAt(scene, 'top-bar', 4);
      expect(elastic(scene)).toBeLessThan(POKED_SHARE * stored);
    } finally {
      scene.dispose();
    }
  });
});

// The friction trigger, as `x-wing-bomb.test.ts` checks the X-Wing: hold above the stability
// readout's predicted threshold, release completely well below it. The predicted threshold is
// μ 0.32–0.40 over these layouts, half the sticks' 0.8: once armed, it would hold at nearly plain
// wood's friction; it is loading that needs more. Held at 1.05× it, two layouts creep (peak stick
// KE 2–15 µJ, 5–7 % of the energy lost) as the load moves off the first contact to slip, so the
// readout slightly underestimates this bomb; at 1.2× peak KE ≤ 1.4e-8 J; at 1.5× every layout is
// still (≤ 2.5e-12 J, energy within 6e-5). Released at 0.05×, every one lets go completely.
/** Friction for the hold check, as a share of the predicted threshold. */
const HOLD_SHARE = 1.5;
/** Friction for the full release, as a share of the predicted threshold. */
const FULL_RELEASE_SHARE = 0.05;
/** No stick moves faster than this while the bomb holds. */
const HOLDING_KE = energyToSim(1e-9);
/** Released: each stick keeps under this share of the energy it held. */
const RELEASED_SHARE = 0.05;
/** A release's peak kinetic energy is at least this share of the stored energy. */
const MIN_PEAK_SHARE = 0.1;
/** After the trigger, the sticks must be back at rest within this long, s. */
const MAX_SETTLE_AFTER = 6;

describe.each(WEAVE_PERTURBATION_GROUPS.hold)(
  'the 4-stick bomb’s friction trigger, $label',
  (perturbation) => {
    let m: CascadeMeasurement;

    beforeAll(() => {
      m = measureFrictionCascade(
        perturbation,
        fourStickDefinition(STANDARD),
        {
          holdShare: HOLD_SHARE,
          holdTime: 1,
          releaseShare: FULL_RELEASE_SHARE,
          maxSettle: MAX_SETTLE_AFTER,
        },
        perturbedDesign(fourStickDesign(STANDARD), perturbation),
      );
    }, 180_000);

    it('holds at 1.5× the predicted threshold', () => {
      expect(m.armedAfter).toBeLessThan(WOVEN_BOMB_MAX_ARM_TIME);
      expect(m.holdPeakKe).toBeLessThan(HOLDING_KE);
      expect(m.holdEnergyRatio).toBeGreaterThan(0.999);
    });

    it('goes off well below it: every stick lets go, within the energy budget, and comes to rest', () => {
      expect(m.stored).toBeGreaterThan(MIN_STORED);
      expect(m.explosions).toBeGreaterThanOrEqual(1);
      for (const share of m.releasedShare) expect(share).toBeLessThan(RELEASED_SHARE);
      expect(m.peakKe).toBeGreaterThan(MIN_PEAK_SHARE * m.stored);
      // Energy: the sticks never move with more than was stored plus what gravity gave them.
      expect(m.peakKe).toBeLessThanOrEqual(m.stored + m.gravityWork);
      expect(m.settleTime).toBeLessThan(MAX_SETTLE_AFTER);
    });
  },
);
