// #121: the Arrowhead, a five-stick bomb. Its layout is the issue's description, and as the
// woven bomb does, it arms in the app and goes off when triggered. Holding is checked in
// `arrowhead-bomb-hold.test.ts`. Headless; sim units (cm).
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
import { ARROWHEAD_LAYOUT, arrowheadDesign, planWeave, type WeaveCrossing } from './weave';

const STANDARD = STICK_PRESETS.standard;
/** Least stored energy of an armed Arrowhead: measured 196–254 mJ over every layout tried. */
const MIN_STORED = energyToSim(0.15);
/** Plan-view geometry is exact up to float rounding, cm. */
const GEOMETRY = 1e-9;

describe('arrowheadDesign: the issue’s layout', () => {
  const design = arrowheadDesign(STANDARD);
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
  const [left, centre, right, middle, bottom] = [
    'left',
    'centre',
    'right',
    'middle-bar',
    'bottom-bar',
  ].map(index) as [number, number, number, number, number];
  const crossing = (a: number, b: number): WeaveCrossing =>
    plan.crossings.find((c) => (c.a === a && c.b === b) || (c.a === b && c.b === a))!;
  /** Where `stick` crosses `other`, cm from `stick`'s centre. */
  const along = (stick: number, other: number) => {
    const c = crossing(stick, other);
    return c.a === stick ? c.sA : c.sB;
  };
  /** A point `s` cm along `stick` from its centre. */
  const point = (stick: number, s: number) => {
    const { center, heading } = design.sticks[stick]!;
    return { x: center.x + s * Math.cos(heading), z: center.z - s * Math.sin(heading) };
  };

  it('has five sticks, each pair of fan sticks and every bar–fan pair crossing once', () => {
    expect(design.sticks).toHaveLength(5);
    expect(plan.crossings).toHaveLength(9); // 3 at the apex + 3 per bar; the bars do not cross
  });

  it('fans three sticks out from one apex near their top ends, the centre one on top', () => {
    const apex = ARROWHEAD_LAYOUT.apex * p.length;
    for (const [a, b] of [
      [left, centre],
      [centre, right],
      [left, right],
    ] as const) {
      expect(along(a, b)).toBeCloseTo(apex, 9);
      expect(along(b, a)).toBeCloseTo(apex, 9);
    }
    expect(point(left, apex).x).toBeCloseTo(0, 9);
    expect(point(left, apex).z).toBeCloseTo(0, 9);
    expect(crossing(left, centre).over).toBe(centre);
    expect(crossing(centre, right).over).toBe(centre);
  });

  it('spreads the outer sticks’ bottom ends one stick length apart', () => {
    const half = p.length / 2;
    const l = point(left, -half);
    const r = point(right, -half);
    expect(Math.hypot(l.x - r.x, l.z - r.z)).toBeCloseTo(p.length, 9);
  });

  it('weaves a horizontal bar through the centre stick’s midpoint and another near the bottom', () => {
    expect(design.sticks[middle]!.heading).toBe(0);
    expect(design.sticks[bottom]!.heading).toBe(0);
    expect(Math.abs(along(centre, middle))).toBeLessThan(GEOMETRY);
    // The bottom bar is below the middle one on every fan stick, and on the sticks.
    for (const fan of [left, centre, right]) {
      expect(along(fan, bottom)).toBeLessThan(along(fan, middle));
      expect(along(fan, bottom)).toBeGreaterThan(-p.length / 2);
    }
  });

  it('weaves every stick over and under in turn', () => {
    const over = (stick: number, other: number) => crossing(stick, other).over === stick;
    // Down the centre stick: over (apex), under (middle bar), over (bottom bar).
    expect([over(centre, left), over(centre, middle), over(centre, bottom)]).toEqual([
      true,
      false,
      true,
    ]);
    // Down each outer stick: under the centre (apex), over the middle bar, under the bottom bar.
    for (const side of [left, right]) {
      expect([over(side, centre), over(side, middle), over(side, bottom)]).toEqual([
        false,
        true,
        false,
      ]);
    }
    // Across each bar, left to right.
    expect([over(middle, left), over(middle, centre), over(middle, right)]).toEqual([
      false,
      true,
      false,
    ]);
    expect([over(bottom, left), over(bottom, centre), over(bottom, right)]).toEqual([
      true,
      false,
      true,
    ]);
  });

  it('scales with the stick', () => {
    const jumbo = arrowheadDesign(STICK_PRESETS.jumbo);
    const k = mapStickToSim(STICK_PRESETS.jumbo).length / p.length;
    jumbo.sticks.forEach((s, i) => {
      expect(s.center.x).toBeCloseTo(design.sticks[i]!.center.x * k, 9);
      expect(s.center.z).toBeCloseTo(design.sticks[i]!.center.z * k, 9);
      expect(s.heading).toBeCloseTo(design.sticks[i]!.heading, 12);
    });
    expect(jumbo.definition).toBe(STICK_PRESETS.jumbo);
  });
});

describe('the Arrowhead in the app', () => {
  let scene: DemoScene;
  let armTime: number;

  beforeAll(() => {
    scene = new DemoScene({ preset: 'arrowhead' });
    const loader = scene.weave!;
    for (let i = 0; i < Math.round(WOVEN_BOMB_MAX_ARM_TIME / scene.world.frameDt); i++) {
      if (loader.phase !== 'loading') break;
      scene.world.step();
    }
    armTime = loader.armed ? scene.world.time : Number.POSITIVE_INFINITY;
  }, 120_000);

  afterAll(() => scene?.dispose());

  it('builds the five sticks of arrowheadDesign', () => {
    expect(scene.sticks.map((s) => s.name)).toEqual(arrowheadDesign().sticks.map((s) => s.name));
  });

  it('arms at play damping within the bound, tensioned', () => {
    expect(armTime).toBeLessThan(WOVEN_BOMB_MAX_ARM_TIME);
    for (const { stick } of scene.sticks) expect(stick.dampingRatio).toBe(STANDARD.dampingRatio);
    expect(scene.sticks.reduce((e, s) => e + s.stick.elasticEnergy(), 0)).toBeGreaterThan(
      MIN_STORED,
    );
  });

  it('stays under the modulus of rupture', () => {
    // Measured 0.88 as designed (0.78–0.90 over #14's perturbations); a real stick would snap at 1.
    const stress = Math.max(...scene.sticks.flatMap((s) => s.stick.jointStressRatios()));
    expect(stress).toBeLessThan(1);
  });
});

// The poke trigger, on the armed bomb the app loads (its shipped state). Measured on a naturally
// armed one: a 10 mN·s poke straight down at a segment centre sets it off at every segment of the
// right stick and at 38 of all 45 segments.
/** The explosion tests' poke, mN·s. */
const POKE_MNS = 10;
/** Released: the sticks keep under this share of what they stored. */
const POKED_SHARE = 0.05;

describe('a poke on the Arrowhead loaded from its shipped state', () => {
  it('sets it off', { timeout: 120_000 }, () => {
    const scene = new DemoScene({ preset: 'arrowhead' });
    try {
      const shipped = BAKED_SETTLED_STATES.find((s) => s.key.includes('"preset":"arrowhead"'))!;
      const { world, settler } = decodeSettledState(shipped);
      expect(scene.world.restoreSerializedState(world)).toBe(true);
      scene.weave!.restore(settler);
      expect(scene.weave!.phase).toBe('armed');
      const elastic = () => scene.sticks.reduce((e, s) => e + s.stick.elasticEnergy(), 0);
      const stored = elastic();
      expect(stored).toBeGreaterThan(MIN_STORED);
      const right = scene.sticks.find((s) => s.name === 'right')!.stick;
      pokeStick(right, right.segments[4]!.position(), vec3(0, -impulseToSim(POKE_MNS / 1000), 0));
      for (let i = 0; i < Math.round(1 / scene.world.frameDt); i++) scene.world.step();
      expect(elastic()).toBeLessThan(POKED_SHARE * stored);
    } finally {
      scene.dispose();
    }
  });
});

// The friction trigger, as `woven-bomb-jumbo-explosion.test.ts` checks the jumbo woven bomb.
// Measured over #14's five layouts (Windows, Node 24): predicted threshold 0.29–0.40 (the
// Arrowhead holds with some contact near its limit, so this is close to the sticks' μ of 0.4);
// held at 1.05× it, stick KE ≤ 1.9e-11 J and stored energy within 2e-5; released at 0.3× it,
// every stick keeps ≤ 1e-9 of its energy, one explosion, peak KE 0.09–0.24 of the 217–227 mJ
// stored (gravity's work 0.0013 of it), at rest after 1.6–2.2 s, up to 1.9 m out.
/** Friction for the hold check, as a share of the predicted threshold. */
const HOLD_SHARE = 1.05;
/** Friction for the full release, as a share of the predicted threshold (as for the woven bombs). */
const FULL_RELEASE_SHARE = 0.3;
/** No stick moves faster than this while the bomb holds. */
const HOLDING_KE = energyToSim(1e-9);
/** Released: each stick keeps under this share of the energy it held. */
const RELEASED_SHARE = 0.05;
/** A release's peak kinetic energy is at least this share of the stored energy (measured ≥ 0.09). */
const MIN_PEAK_SHARE = 0.03;
/** After the trigger, the sticks must be back at rest within this long, s. */
const MAX_SETTLE_AFTER = 6;

describe.each(WEAVE_PERTURBATION_GROUPS.hold)(
  'the Arrowhead’s friction trigger, $label',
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
        perturbedDesign(arrowheadDesign(STANDARD), perturbation),
      );
    }, 180_000);

    it('holds just above the predicted threshold', () => {
      expect(m.armedAfter).toBeLessThan(WOVEN_BOMB_MAX_ARM_TIME);
      expect(m.holdPeakKe).toBeLessThan(HOLDING_KE);
      expect(m.holdEnergyRatio).toBeGreaterThan(0.999);
    });

    it('goes off below it: every stick lets go, within the energy budget, and comes to rest', () => {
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
