// #122: the X-Wing, a five-stick bomb. Its layout is the issue's description, and as the woven
// bomb does, it arms in the app and goes off when triggered. Holding is checked in
// `x-wing-bomb-hold.test.ts`. Headless; sim units (cm).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DemoScene } from './demo-scene';
import { vec3 } from './math';
import { pokeStick } from './poke';
import { decodeSettledState } from './settled-states';
import { BAKED_SETTLED_STATES } from './settled-states.data';
import { mapStickToSim } from './stick-mapping';
import { STICK_PRESETS } from './stick-definition';
import { measureFrictionCascade, type CascadeMeasurement } from './testing/woven-bomb-cascade';
import {
  WEAVE_PERTURBATION_GROUPS,
  WOVEN_BOMB_MAX_ARM_TIME,
  perturbedDesign,
} from './testing/woven-bombs';
import { energyToSim, impulseToSim } from './units';
import { X_WING_LAYOUT, planWeave, xWingDesign, type WeaveCrossing } from './weave';

const STANDARD = STICK_PRESETS.standard;
/** Least stored energy of an armed X-Wing: measured 106–172 mJ over every layout tried. */
const MIN_STORED = energyToSim(0.08);
/** Plan-view geometry is exact up to float rounding, cm. */
const GEOMETRY = 1e-9;

describe('xWingDesign: the issue’s layout', () => {
  const design = xWingDesign(STANDARD);
  const p = mapStickToSim(STANDARD);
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
  const [left, right, centre, top, bottom] = [
    'x-left',
    'x-right',
    'centre',
    'top-bar',
    'bottom-bar',
  ].map(index) as [number, number, number, number, number];
  const crossing = (a: number, b: number): WeaveCrossing =>
    plan.crossings.find((c) => (c.a === a && c.b === b) || (c.a === b && c.b === a))!;
  /** Where `stick` crosses `other`, cm from `stick`'s centre. */
  const along = (stick: number, other: number) => {
    const c = crossing(stick, other);
    return c.a === stick ? c.sA : c.sB;
  };
  const over = (stick: number, other: number) => crossing(stick, other).over === stick;

  it('has five sticks; the three stacked ones cross each other, and each bar crosses all three', () => {
    expect(design.sticks).toHaveLength(5);
    expect(plan.crossings).toHaveLength(9); // 3 in the middle + 3 per bar; the bars do not cross
  });

  it('stacks three sticks crossing at their midpoints, the vertical one on top, the others a tall X', () => {
    for (const [a, b] of [
      [left, right],
      [left, centre],
      [right, centre],
    ] as const) {
      expect(Math.abs(along(a, b))).toBeLessThan(GEOMETRY);
      expect(Math.abs(along(b, a))).toBeLessThan(GEOMETRY);
    }
    expect(design.sticks[centre]!.heading).toBeCloseTo(Math.PI / 2, 12); // vertical on screen
    expect(over(centre, left)).toBe(true);
    expect(over(centre, right)).toBe(true);
    // The X is taller than it is wide.
    const alpha = X_WING_LAYOUT.halfAngle;
    expect(Math.abs(design.sticks[left]!.heading - design.sticks[centre]!.heading)).toBeCloseTo(
      alpha,
      12,
    );
    expect(Math.abs(design.sticks[right]!.heading - design.sticks[centre]!.heading)).toBeCloseTo(
      alpha,
      12,
    );
    expect(Math.cos(alpha)).toBeGreaterThan(Math.sin(alpha));
  });

  it('weaves a bar across the tops of all three and another across their bottoms', () => {
    for (const bar of [top, bottom]) expect(design.sticks[bar]!.heading).toBe(0);
    for (const stick of [left, right, centre]) {
      expect(along(stick, top)).toBeGreaterThan(0); // +x is each stick's top
      expect(along(stick, bottom)).toBeLessThan(0);
      // On the sticks, in their outer halves.
      for (const bar of [top, bottom]) {
        expect(Math.abs(along(stick, bar))).toBeGreaterThan(p.length / 4);
        expect(Math.abs(along(stick, bar))).toBeLessThan(p.length / 2);
      }
    }
  });

  it('weaves every stick over and under in turn', () => {
    // The centre stick: under the top bar, over the X in the middle, under the bottom bar.
    expect([over(centre, top), over(centre, left), over(centre, bottom)]).toEqual([
      false,
      true,
      false,
    ]);
    // The X sticks: over the top bar, under the centre stick, over the bottom bar.
    for (const x of [left, right]) {
      expect([over(x, top), over(x, centre), over(x, bottom)]).toEqual([true, false, true]);
    }
    // Each bar: under the X sticks, over the centre stick.
    for (const bar of [top, bottom]) {
      expect([over(bar, left), over(bar, centre), over(bar, right)]).toEqual([false, true, false]);
    }
  });

  it('scales with the stick', () => {
    const jumbo = xWingDesign(STICK_PRESETS.jumbo);
    const k = mapStickToSim(STICK_PRESETS.jumbo).length / p.length;
    jumbo.sticks.forEach((s, i) => {
      expect(s.center.x).toBeCloseTo(design.sticks[i]!.center.x * k, 9);
      expect(s.center.z).toBeCloseTo(design.sticks[i]!.center.z * k, 9);
      expect(s.heading).toBeCloseTo(design.sticks[i]!.heading, 12);
    });
    expect(jumbo.definition).toBe(STICK_PRESETS.jumbo);
  });
});

describe('the X-Wing in the app', () => {
  let scene: DemoScene;
  let armTime: number;

  beforeAll(() => {
    scene = new DemoScene({ preset: 'x-wing' });
    const loader = scene.weave!;
    for (let i = 0; i < Math.round(WOVEN_BOMB_MAX_ARM_TIME / scene.world.frameDt); i++) {
      if (loader.phase !== 'loading') break;
      scene.world.step();
    }
    armTime = loader.armed ? scene.world.time : Number.POSITIVE_INFINITY;
  }, 120_000);

  afterAll(() => scene?.dispose());

  it('builds the five sticks of xWingDesign', () => {
    expect(scene.sticks.map((s) => s.name)).toEqual(xWingDesign().sticks.map((s) => s.name));
  });

  it('arms at play damping within the bound, tensioned', () => {
    expect(armTime).toBeLessThan(WOVEN_BOMB_MAX_ARM_TIME);
    for (const { stick } of scene.sticks) expect(stick.dampingRatio).toBe(STANDARD.dampingRatio);
    expect(scene.sticks.reduce((e, s) => e + s.stick.elasticEnergy(), 0)).toBeGreaterThan(
      MIN_STORED,
    );
  });

  it('stays under the modulus of rupture', () => {
    // Measured 0.62 as designed (0.60–0.63 over #84's layouts); a real stick would snap at 1.
    const stress = Math.max(...scene.sticks.flatMap((s) => s.stick.jointStressRatios()));
    expect(stress).toBeLessThan(1);
  });
});

// The poke trigger, on the armed bomb the app loads (its shipped state). Measured on a naturally
// armed one: a 10 mN·s poke straight down at a segment centre sets it off only at the centre
// crossing (the centre stick's middle segment); elsewhere it holds. At 30 mN·s, one more segment
// (an X stick's top end) sets it off.
/** The explosion tests' poke, mN·s (the Poke tool's default). */
const POKE_MNS = 10;
/** Released: the sticks keep under this share of what they stored. */
const POKED_SHARE = 0.05;

describe('a poke on the X-Wing loaded from its shipped state', () => {
  /** The X-Wing as the app loads it: its shipped armed state, restored. */
  const loadShipped = (): DemoScene => {
    const scene = new DemoScene({ preset: 'x-wing' });
    const shipped = BAKED_SETTLED_STATES.find((s) => s.key.includes('"preset":"x-wing"'))!;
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

  it('holds when poked on the top bar’s middle', { timeout: 120_000 }, () => {
    const scene = loadShipped();
    try {
      const stored = elastic(scene);
      pokeAt(scene, 'top-bar', 4);
      expect(elastic(scene)).toBeGreaterThan(0.95 * stored); // measured 1.00
    } finally {
      scene.dispose();
    }
  });

  it('sets it off at the centre crossing', { timeout: 120_000 }, () => {
    const scene = loadShipped();
    try {
      const stored = elastic(scene);
      expect(stored).toBeGreaterThan(MIN_STORED);
      pokeAt(scene, 'centre', 4);
      expect(elastic(scene)).toBeLessThan(POKED_SHARE * stored);
    } finally {
      scene.dispose();
    }
  });
});

// The friction trigger, as `arrowhead-bomb.test.ts` checks the Arrowhead, but released at 0.05× the
// predicted threshold: at 0.3× (as for the other bombs) 6 of the 19 of #84's layouts that arm
// slip into a second held state, every stick still bent, about 72 mJ stored, while at 0.05× (μ ≈ 0.02, the release
// ADR 004 measured the woven bomb with) each one tried lets go completely. Measured over #14's
// five layouts (Windows, Node 24): predicted threshold 0.29–0.35; held at 1.05× it, stick KE ≤
// 1.1e-12 J and stored energy within 3e-5; released at 0.05× it, every stick keeps ≤ 5e-7 of its
// energy, one explosion, peak KE 0.29–0.33 of the 116–118 mJ stored (gravity's work 0.002 of
// it), at rest after 1.7–2.1 s, up to 3.2 m out.
/** Friction for the hold check, as a share of the predicted threshold. */
const HOLD_SHARE = 1.05;
/** Friction for the full release, as a share of the predicted threshold. */
const FULL_RELEASE_SHARE = 0.05;
/** No stick moves faster than this while the bomb holds. */
const HOLDING_KE = energyToSim(1e-9);
/** Released: each stick keeps under this share of the energy it held. */
const RELEASED_SHARE = 0.05;
/** A release's peak kinetic energy is at least this share of the stored energy (measured ≥ 0.29). */
const MIN_PEAK_SHARE = 0.1;
/** After the trigger, the sticks must be back at rest within this long, s. */
const MAX_SETTLE_AFTER = 6;

describe.each(WEAVE_PERTURBATION_GROUPS.hold)(
  'the X-Wing’s friction trigger, $label',
  (perturbation) => {
    let m: CascadeMeasurement;

    beforeAll(() => {
      m = measureFrictionCascade(
        perturbation,
        STANDARD,
        {
          holdShare: HOLD_SHARE,
          holdTime: 1,
          releaseShare: FULL_RELEASE_SHARE,
          maxSettle: MAX_SETTLE_AFTER,
        },
        perturbedDesign(xWingDesign(STANDARD), perturbation),
      );
    }, 180_000);

    it('holds just above the predicted threshold', () => {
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
