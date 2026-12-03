// The headline proof for #13: a multi-stick tensioned weave (`BASKET_WEAVE`, six standard sticks
// woven over and under) settles on the ground and then stays put for 5 s, held only by friction:
// no sleeping, no kinematic bodies or pins, no body damping.
//
// The weave settles at ADR 001's settling damping ratio (ζ = 0.5), as `SceneSettler` does, and
// then holds at the play ratio (`DEFAULT_STICK.dampingRatio`, ζ = 0.05), the ratio explosions
// (#15) run at. Joint damping only resists joints bending relative to each other; it cannot hold
// a stick against sliding, so friction is what holds the weave. Before #34's fix (PR #74) the hold
// only worked at ζ = 0.5: Jolt skipped the rotation of slowly spinning segments, and at play
// damping the resulting limit cycle grew into a millimetre-scale flutter (#61, ADR 004).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAX_BEND_SLOPE } from './bend-profile';
import { readContacts, type ContactReading } from './contact-forces';
import { EquilibriumDetector } from './equilibrium';
import { addGround, SURFACES, groundFrictionFor } from './ground';
import type { SegmentPose } from './stick-body';
import { DEFAULT_STICK, STICK_PRESETS, stickDefinitionToSI } from './stick-definition';
import { STICK_SIM_TUNING, jointDampingFor, mapStickToSim } from './stick-mapping';
import { GRAVITY_SIM, energyToSim, forceToSim } from './units';
import {
  BASKET_WEAVE,
  WEAVE_PHYSICS_SETTINGS,
  arrowheadDesign,
  basketWeave,
  buildWeave,
  planWeave,
  slopeAt,
  weaveDesignFromDescription,
  wovenBombDesign,
  fourStickDesign,
  xWingDesign,
  type Weave,
  type WeaveCrossingSpec,
  type WeaveDesign,
} from './weave';
import { crowdedWeave, crowdedWeaveTurned } from './testing/crowded-weave';
import { WEAVE_PERTURBATIONS, perturbedDesign } from './testing/woven-bombs';
import { BODY_DEFAULTS, DEFAULT_PHYSICS_SETTINGS, PhysicsWorld } from './world';

/** Loading ramp: the rest shapes straighten over this long, s. */
const TENSION_TIME = 0.5;
/**
 * The weave must reach equilibrium within this long of starting to load, s. Measured 3.3 s with
 * ADR 001's Baumgarte amendment (#84): 1.2–4.1 s over the perturbation set and ground sizes in
 * `woven-bomb-robustness.test.ts`. (Before it: 1.9 s here, but chaotic, and on some float paths
 * never.)
 */
const MAX_SETTLE_TIME = 5;
/** The `physics-testing` rule: a stability test simulates at least 5 s. */
const HOLD_TIME = 5;
/** The joints' damping ratio during the hold: the play ratio, not the settling one (#61). */
const HOLD_DAMPING_RATIO = DEFAULT_STICK.dampingRatio;
/** Stick friction once released: low enough that no crossing can hold (ADR 004). */
const RELEASE_FRICTION = 0.02;
/** How long the released weave is followed, s: until the sticks start to slide off the ground. */
const RELEASE_TIME = 0.5;
/** Samples during the hold, s apart. */
const SAMPLE_EVERY = 0.25;

/**
 * In-plane (x, z) movement of any segment over the hold, cm. Friction holding means no sliding:
 * 20 µm (measured ≈ 0.02 µm at play damping) is a tenth of one stick's thickness.
 */
const MAX_IN_PLANE_CREEP = 0.002;
/**
 * Vertical movement of any segment over the hold, cm: resting contacts may sink within Jolt's
 * 0.1 mm penetration slop (ADR 001). Measured ≈ 0.3 µm at play damping.
 */
const MAX_VERTICAL_SETTLING = 0.01;
/**
 * Largest stick kinetic energy during the hold (measured ≈ 3.5e-13 J at play damping; #61's
 * flutter reached ~3e-6 J).
 */
const MAX_HOLD_KE = energyToSim(1e-9);
/**
 * Contacts carrying at least this force bear the weave's load (the nine crossings carry
 * 5–26 N). Below it are incidental contacts: a stick's edge or tip grazing a neighbour or the
 * ground (< 0.05 N, < 0.2% of the load). Those may sit at the friction limit without moving any
 * stick (a statically indeterminate share of almost nothing), so they are counted, not required
 * to be inside the cone. This is the same cut as the overlay's `LOAD_BEARING_SHARE` (1% of the
 * largest contact force, ≈ 0.26 N here), rounded up.
 */
const LOAD_BEARING_FORCE = forceToSim(0.5);
/** Load-bearing contacts must keep this much friction in reserve: |F_t| ≤ 0.8·μ·F_n. */
const MAX_LOAD_BEARING_UTILIZATION = 0.8;

interface HoldResult {
  readonly settleTime: number;
  readonly storedAtSettle: number;
  readonly minStored: number;
  readonly maxStored: number;
  readonly maxKe: number;
  readonly maxInPlane: number;
  readonly maxVertical: number;
  readonly maxLoadBearingUtilization: number;
  readonly loadBearingContacts: number;
  readonly lightContactsAtLimit: number;
  readonly maxStressRatio: number;
  readonly minStickEnergy: number;
  /** Whether every joint ran at {@link HOLD_DAMPING_RATIO} for the whole hold. */
  readonly heldAtPlayDamping: boolean;
}

function buildScene(stickFriction?: number): { world: PhysicsWorld; weave: Weave } {
  const world = new PhysicsWorld();
  const ground = addGround(world);
  // The app's default table surface, solved against the stick's own μ (#25).
  ground.friction = groundFrictionFor(
    SURFACES.table.stickPairFriction,
    stickDefinitionToSI(DEFAULT_STICK).staticFriction,
  );
  const weave = buildWeave(world, BASKET_WEAVE, {
    sim: { dampingRatio: STICK_SIM_TUNING.settlingDampingRatio },
  });
  if (stickFriction !== undefined) {
    for (const stick of weave.sticks) for (const s of stick.segments) s.friction = stickFriction;
  }
  return { world, weave };
}

const allSegments = (weave: Weave) => weave.sticks.flatMap((s) => s.segments);

/**
 * Elastic + kinetic + gravitational energy of the weave, sim energy units. The kinetic part uses
 * the solver (scaled) inertia, the one Jolt conserves; gravity is measured from y = 0.
 */
function mechanicalEnergy(weave: Weave): number {
  let total = weave.elasticEnergy();
  for (const stick of weave.sticks) {
    total += stick.kineticEnergy('solver');
    for (const segment of stick.segments) {
      total += stick.params.segmentMass * GRAVITY_SIM * segment.position().y;
    }
  }
  return total;
}

/** Loads the weave and steps until the detector says it has settled. Returns the sim time. */
function tensionAndSettle(world: PhysicsWorld, weave: Weave): number {
  const detector = new EquilibriumDetector(allSegments(weave));
  const start = world.time;
  weave.tension(TENSION_TIME);
  const maxFrames = Math.round(MAX_SETTLE_TIME / world.frameDt);
  for (let i = 0; i < maxFrames; i++) {
    world.step();
    if (weave.tensioned && detector.update(world.time).settled) return world.time - start;
  }
  return Number.POSITIVE_INFINITY;
}

function maxMovement(a: readonly SegmentPose[][], b: readonly SegmentPose[][]) {
  let inPlane = 0;
  let vertical = 0;
  a.forEach((poses, i) =>
    poses.forEach((pose, k) => {
      const p = pose.position;
      const q = b[i]![k]!.position;
      inPlane = Math.max(inPlane, Math.hypot(p.x - q.x, p.z - q.z));
      vertical = Math.max(vertical, Math.abs(p.y - q.y));
    }),
  );
  return { inPlane, vertical };
}

function holdAndMeasure(world: PhysicsWorld, weave: Weave, settleTime: number): HoldResult {
  // Settled at ζ = 0.5; the hold runs at the play ratio (see the file comment).
  weave.setDampingRatio(HOLD_DAMPING_RATIO);
  const atPlayDamping = () =>
    weave.sticks.every(
      (s) =>
        s.dampingRatio === HOLD_DAMPING_RATIO &&
        s
          .jointDampings()
          .every((c) => Math.abs(c - jointDampingFor(s.params, HOLD_DAMPING_RATIO)) <= 1e-6 * c),
    );
  let heldAtPlayDamping = atPlayDamping();
  const segments = new Set(allSegments(weave));
  const settled = weave.sticks.map((s) => s.segmentPoses());
  const storedAtSettle = weave.elasticEnergy();
  let minStored = storedAtSettle;
  let maxStored = storedAtSettle;
  let maxKe = 0;
  let maxInPlane = 0;
  let maxVertical = 0;
  let maxLoadBearingUtilization = 0;
  let loadBearingContacts = 0;
  let lightContactsAtLimit = 0;
  const framesPerSample = Math.round(SAMPLE_EVERY / world.frameDt);
  for (let t = 0; t < HOLD_TIME - 1e-9; t += SAMPLE_EVERY) {
    for (let f = 0; f < framesPerSample; f++) world.step();
    heldAtPlayDamping &&= atPlayDamping();
    const stored = weave.elasticEnergy();
    minStored = Math.min(minStored, stored);
    maxStored = Math.max(maxStored, stored);
    maxKe = Math.max(maxKe, ...weave.sticks.map((s) => s.kineticEnergy()));
    const moved = maxMovement(
      weave.sticks.map((s) => s.segmentPoses()),
      settled,
    );
    maxInPlane = Math.max(maxInPlane, moved.inPlane);
    maxVertical = Math.max(maxVertical, moved.vertical);
    const contacts = readContacts(world).filter(
      (c: ContactReading) => segments.has(c.body1!) || segments.has(c.body2!),
    );
    const loaded = contacts.filter((c) => c.normalForce >= LOAD_BEARING_FORCE);
    loadBearingContacts = Math.max(loadBearingContacts, loaded.length);
    for (const c of loaded)
      maxLoadBearingUtilization = Math.max(maxLoadBearingUtilization, c.utilization);
    lightContactsAtLimit = Math.max(
      lightContactsAtLimit,
      contacts.filter((c) => c.normalForce < LOAD_BEARING_FORCE && c.utilization >= 0.99).length,
    );
  }
  return {
    settleTime,
    storedAtSettle,
    minStored,
    maxStored,
    maxKe,
    maxInPlane,
    maxVertical,
    maxLoadBearingUtilization,
    loadBearingContacts,
    lightContactsAtLimit,
    maxStressRatio: Math.max(...weave.sticks.flatMap((s) => s.jointStressRatios())),
    minStickEnergy: Math.min(...weave.sticks.map((s) => s.elasticEnergy())),
    heldAtPlayDamping,
  };
}

describe('BASKET_WEAVE: a six-stick bomb held by friction', () => {
  let world: PhysicsWorld;
  let weave: Weave;
  let result: HoldResult;

  beforeAll(() => {
    ({ world, weave } = buildScene());
    const settleTime = tensionAndSettle(world, weave);
    result = holdAndMeasure(world, weave, settleTime);
  }, 120_000);

  afterAll(() => world?.dispose());

  it('is a real weave: every stick crosses three others, over and under in turn', () => {
    const plan = planWeave(
      BASKET_WEAVE,
      weave.sticks.map((s) => ({
        length: s.params.length,
        thickness: 2 * s.params.segmentHalfExtents.y,
        width: 2 * s.params.segmentHalfExtents.z,
      })),
    );
    expect(weave.sticks).toHaveLength(6);
    expect(plan.crossings).toHaveLength(9);
    weave.sticks.forEach((_, i) => {
      const mine = plan.crossings
        .filter((c) => c.a === i || c.b === i)
        .map((c) => ({ s: c.a === i ? c.sA : c.sB, over: c.over === i }))
        .sort((x, y) => x.s - y.s);
      expect(mine).toHaveLength(3);
      expect(mine[0]!.over).not.toBe(mine[1]!.over);
      expect(mine[1]!.over).not.toBe(mine[2]!.over);
    });
  });

  it('holds nothing in place by other means: all dynamic, no sleeping, no kinematic bodies', () => {
    expect(BODY_DEFAULTS.allowSleeping).toBe(false);
    for (const body of world.allBodies()) {
      expect(body.jolt.IsKinematic()).toBe(false);
      if (!body.jolt.IsDynamic()) continue;
      expect(body.jolt.GetMotionProperties().GetLinearDamping()).toBe(0);
      expect(body.jolt.GetMotionProperties().GetAngularDamping()).toBe(0);
    }
    expect(allSegments(weave).every((s) => s.jolt.IsDynamic() && s.jolt.IsActive())).toBe(true);
  });

  it('settles into equilibrium after it is loaded', () => {
    expect(result.settleTime).toBeLessThan(MAX_SETTLE_TIME);
  });

  it('stays tensioned: every stick stays bent and the stored energy does not leak', () => {
    // ≈ 118 mJ in total; each stick holds a share (the middle ones most).
    expect(result.storedAtSettle).toBeGreaterThan(energyToSim(0.1));
    expect(result.minStickEnergy).toBeGreaterThan(energyToSim(0.005));
    expect((result.maxStored - result.minStored) / result.storedAtSettle).toBeLessThan(0.001);
    // Bent hard, but below birch's modulus of rupture (a real stick would not snap).
    expect(result.maxStressRatio).toBeLessThan(0.8);
  });

  it(`stays put for ${HOLD_TIME} s at the play damping ratio`, () => {
    expect(HOLD_DAMPING_RATIO).toBe(STICK_SIM_TUNING.playDampingRatio);
    expect(result.heldAtPlayDamping).toBe(true);
    expect(result.maxKe).toBeLessThan(MAX_HOLD_KE);
    expect(result.maxInPlane).toBeLessThan(MAX_IN_PLANE_CREEP);
    expect(result.maxVertical).toBeLessThan(MAX_VERTICAL_SETTLING);
  });

  it('keeps every load-bearing contact inside its friction cone, with margin', () => {
    expect(result.loadBearingContacts).toBeGreaterThanOrEqual(9); // the nine crossings
    expect(result.maxLoadBearingUtilization).toBeLessThan(MAX_LOAD_BEARING_UTILIZATION);
    // At most one or two incidental contacts (measured: 0) carry almost nothing at the limit.
    expect(result.lightContactsAtLimit).toBeLessThanOrEqual(2);
  });

  // Runs last: it releases the weave the tests above measured, straight after the 5 s hold at
  // play damping, the state #15's explosions start from.
  it('springs apart when released at play damping, without gaining energy', () => {
    // The state at release is still at rest (the flutter reached ~3e-6 J by now).
    expect(Math.max(...weave.sticks.map((s) => s.kineticEnergy()))).toBeLessThan(MAX_HOLD_KE);
    const stored = weave.elasticEnergy();
    const before = mechanicalEnergy(weave);
    for (const segment of allSegments(weave)) segment.friction = RELEASE_FRICTION;
    let peakGain = Number.NEGATIVE_INFINITY;
    let peakKe = 0;
    for (let i = 0; i < Math.round(RELEASE_TIME / world.frameDt); i++) {
      world.step();
      peakGain = Math.max(peakGain, mechanicalEnergy(weave) - before);
      peakKe = Math.max(peakKe, ...weave.sticks.map((s) => s.kineticEnergy()));
    }
    // The sticks slide out and straighten within a few frames, and collisions between them take
    // most of the energy (measured: ≈ 74% gone within 3 frames, 88% after 0.5 s).
    expect(weave.elasticEnergy()).toBeLessThan(0.02 * stored);
    // A sanity check, not a flutter detector: elastic + kinetic + gravity never rises above its
    // value at release (measured: 53% lower after the first frame), within 1% of stored. A
    // flutter's ~1e-6 J would hide under that drop; the KE check above is what rules it out.
    expect(peakGain).toBeLessThan(0.01 * stored);
    // No stick moves with more energy than the weave stored (measured peak ≈ 7% of it).
    expect(peakKe).toBeLessThan(stored);
  });
});

describe('BASKET_WEAVE without friction', () => {
  it('springs apart: the weave was held by friction, not by geometry', { timeout: 120_000 }, () => {
    const { world, weave } = buildScene(0.02);
    try {
      weave.tension(TENSION_TIME);
      const frames = Math.round(2 / world.frameDt);
      let peakKe = 0;
      for (let i = 0; i < frames; i++) {
        world.step();
        if (i % 24 === 0) peakKe = Math.max(peakKe, ...weave.sticks.map((s) => s.kineticEnergy()));
      }
      // The sticks slide out and straighten: most of the stored energy is released (the same
      // loading with friction stores ≈ 118 mJ and keeps it).
      expect(weave.elasticEnergy()).toBeLessThan(energyToSim(0.02));
      expect(peakKe).toBeGreaterThan(energyToSim(1e-5));
    } finally {
      world.dispose();
    }
  });
});

describe('buildWeave', () => {
  it("switches its world to the weave's Jolt settings (#84), leaving the others alone", () => {
    const world = new PhysicsWorld();
    try {
      expect(world.physicsSettings.baumgarte).toBe(DEFAULT_PHYSICS_SETTINGS.baumgarte);
      buildWeave(world, BASKET_WEAVE);
      expect(WEAVE_PHYSICS_SETTINGS.baumgarte).toBe(0.05); // pins the value ADR 001 measured
      expect(world.system.GetPhysicsSettings().mBaumgarte).toBeCloseTo(0.05, 6);
      expect(world.physicsSettings.numVelocitySteps).toBe(
        DEFAULT_PHYSICS_SETTINGS.numVelocitySteps,
      );
    } finally {
      world.dispose();
    }
  });
});

describe('basketWeave', () => {
  it('lays out rows along x and columns along z, crossing in a checkerboard', () => {
    const d = basketWeave('b', 3, 4);
    expect(d.sticks.map((s) => s.center)).toEqual([
      { x: 0, z: -4 },
      { x: 0, z: 0 },
      { x: 0, z: 4 },
      { x: -4, z: 0 },
      { x: 0, z: 0 },
      { x: 4, z: 0 },
    ]);
    // BASKET_WEAVE puts its crossings on segment centres (3 segment lengths apart).
    expect(BASKET_WEAVE.sticks[2]!.center.z).toBeCloseTo((3 * 11.4) / 9, 9);
    expect(d.crossings.filter((c) => c.over === c.a)).toHaveLength(5);
    expect(() => basketWeave('b', 1, 4)).toThrow(RangeError);
  });

  it('rejects designs whose crossings do not match the geometry', () => {
    const sizes = BASKET_WEAVE.sticks.map(() => ({ length: 11.4, thickness: 0.2, width: 1 }));
    const missing = { ...BASKET_WEAVE, crossings: BASKET_WEAVE.crossings.slice(1) };
    expect(() => planWeave(missing, sizes)).toThrow(
      /row-1 and column-1 cross, but the weave does not say which is over/,
    );
    const twice = {
      ...BASKET_WEAVE,
      crossings: [...BASKET_WEAVE.crossings, BASKET_WEAVE.crossings[0]!],
    };
    expect(() => planWeave(twice, sizes)).toThrow(/twice/);
    const parallel = {
      ...BASKET_WEAVE,
      crossings: [...BASKET_WEAVE.crossings, { a: 0, b: 1, over: 0 }],
    };
    expect(() => planWeave(parallel, sizes)).toThrow(
      /row-1 and row-2 are listed as crossing, but they do not cross/,
    );
  });
});

describe('planWeave refuses a weave no flat-ish bend can make (#119)', () => {
  const standard = mapStickToSim(STICK_PRESETS.standard);
  const sizes = Array.from({ length: 5 }, () => ({
    length: standard.length,
    thickness: 2 * standard.segmentHalfExtents.y,
    width: 2 * standard.segmentHalfExtents.z,
  }));
  /** Steepest planned slope over every stick, rad, sampled far finer than `planWeave` checks. */
  const steepest = (plan: ReturnType<typeof planWeave>) =>
    Math.max(
      ...plan.profiles.flatMap((p) =>
        Array.from({ length: 1001 }, (_, i) =>
          Math.atan(Math.abs(slopeAt(p, -p.halfLength + (2 * p.halfLength * i) / 1000))),
        ),
      ),
    );

  it('plans the layout before stick 4 is turned, gently', () => {
    const plan = planWeave(weaveDesignFromDescription(crowdedWeave()), sizes);
    expect(steepest(plan)).toBeLessThan(MAX_BEND_SLOPE);
  });

  it('refuses stick 4 turned 25° across sticks 3 and 5, naming a stick, instead of diverging', () => {
    // Before #119 the corner corrections grew tenfold a round and the plan came back with heights
    // around 1e49 cm, which built the sticks at an infinite height.
    const design = weaveDesignFromDescription(crowdedWeaveTurned(25));
    expect(() => planWeave(design, sizes)).toThrow(RangeError);
    expect(() => planWeave(design, sizes)).toThrow(/stick-\d .*too steep/);
  });

  it('every plan it returns is finite and no steeper than a bent stick may be', () => {
    for (let degrees = 0; degrees <= 60; degrees++) {
      let plan;
      try {
        plan = planWeave(weaveDesignFromDescription(crowdedWeaveTurned(degrees)), sizes);
      } catch (error) {
        expect(error, `${degrees}°`).toBeInstanceOf(RangeError);
        continue;
      }
      expect(steepest(plan), `${degrees}°`).toBeLessThanOrEqual(MAX_BEND_SLOPE);
    }
  });
});

describe('planWeave refuses sticks lying on each other without crossing (#149)', () => {
  const standard = mapStickToSim(STICK_PRESETS.standard);
  const size = {
    length: standard.length,
    thickness: 2 * standard.segmentHalfExtents.y,
    width: 2 * standard.segmentHalfExtents.z,
  };
  const sizesFor = (design: WeaveDesign) => design.sticks.map(() => size);
  /** Two sticks along x, `dx` apart along their line and `dz` across it. */
  const pair = (dx: number, dz: number): WeaveDesign => ({
    name: 'pair',
    sticks: [
      { name: 'left', center: { x: 0, z: 0 }, heading: 0 },
      { name: 'right', center: { x: dx, z: dz }, heading: 0 },
    ],
    crossings: [],
    definition: STICK_PRESETS.standard,
  });

  it('refuses two sticks on one line that overlap along their length', () => {
    // A 2 cm lap.
    const lap = pair(size.length - 2, 0);
    expect(() => planWeave(lap, sizesFor(lap))).toThrow(
      /left and right lie on each other without crossing, which a weave cannot plan/,
    );
    // Also a near-parallel lap, whose centrelines cross far beyond both sticks.
    const skew: WeaveDesign = {
      ...lap,
      sticks: [lap.sticks[0]!, { ...lap.sticks[1]!, heading: 0.02 }],
    };
    expect(() => planWeave(skew, sizesFor(skew))).toThrow(/left and right lie on each other/);
  });

  it('plans them once they are apart, end to end or side by side', () => {
    for (const apart of [
      pair(size.length + 0.5, 0),
      // Lapping along their length, but a width and a millimetre apart across it.
      pair(size.length - 2, size.width + 0.1),
      // Just touching side to side (within the tolerance).
      pair(4, size.width),
    ]) {
      expect(() => planWeave(apart, sizesFor(apart))).not.toThrow();
    }
  });

  it('refuses a stick whose end reaches into another’s side short of its centreline', () => {
    const t: WeaveDesign = {
      name: 't',
      sticks: [
        { name: 'bar', center: { x: 0, z: 0 }, heading: 0 },
        // Along z, its end 2 mm into the bar's width: the centrelines do not cross.
        {
          name: 'stem',
          center: { x: 0, z: size.length / 2 + size.width / 2 - 0.2 },
          heading: Math.PI / 2,
        },
      ],
      crossings: [],
      definition: STICK_PRESETS.standard,
    };
    expect(() => planWeave(t, sizesFor(t))).toThrow(/bar and stem lie on each other/);
  });

  it('refuses the Spear: an Arrowhead and an X-Wing sharing a bar, their centre sticks lapping', () => {
    // As #123 tried it: the X-Wing's top bar is the Arrowhead's bottom bar, and the X-Wing's
    // centre stick runs on along the Arrowhead's centre line, overlapping its centre stick by
    // about 5 cm beyond the bar.
    const arrowhead = arrowheadDesign(STICK_PRESETS.standard);
    const xWing = xWingDesign(STICK_PRESETS.standard);
    const shared = arrowhead.sticks.findIndex((s) => s.name === 'bottom-bar');
    const xTop = xWing.sticks.findIndex((s) => s.name === 'top-bar');
    const shift = arrowhead.sticks[shared]!.center.z - xWing.sticks[xTop]!.center.z;
    const xIndex = (i: number) =>
      i === xTop ? shared : arrowhead.sticks.length + i - (i > xTop ? 1 : 0);
    const spear: WeaveDesign = {
      name: 'spear',
      sticks: [
        ...arrowhead.sticks,
        ...xWing.sticks
          .filter((_, i) => i !== xTop)
          .map((s) => ({
            ...s,
            name: `x-wing ${s.name}`,
            center: { x: s.center.x, z: s.center.z + shift },
          })),
      ],
      crossings: [
        ...arrowhead.crossings,
        ...xWing.crossings.map((c): WeaveCrossingSpec => ({
          a: xIndex(c.a),
          b: xIndex(c.b),
          over: xIndex(c.over),
        })),
      ],
      definition: STICK_PRESETS.standard,
    };
    expect(() => planWeave(spear, sizesFor(spear))).toThrow(/lie on each other without crossing/);
    // The lap itself: the Arrowhead plus only the X-Wing's centre stick, under the shared bar.
    const centre = spear.sticks.findIndex((s) => s.name === 'x-wing centre');
    const lapOnly: WeaveDesign = {
      ...arrowhead,
      sticks: [...arrowhead.sticks, spear.sticks[centre]!],
      crossings: [...arrowhead.crossings, { a: shared, b: arrowhead.sticks.length, over: shared }],
    };
    expect(() => planWeave(lapOnly, sizesFor(lapOnly))).toThrow(
      /^centre and x-wing centre lie on each other without crossing/,
    );
  });

  it('refuses past the 0.1 mm tolerance, not within it', () => {
    // Side by side: across them, the footprints overlap by the width less the centres' gap.
    const within = pair(4, size.width - 0.009);
    const past = pair(4, size.width - 0.011);
    expect(() => planWeave(within, sizesFor(within))).not.toThrow();
    expect(() => planWeave(past, sizesFor(past))).toThrow(/left and right lie on each other/);
  });

  it('never refuses a shipped bomb, in any stick preset or perturbed layout, for a lap', () => {
    // Some perturbed jumbo and mini layouts are refused for other reasons (#119, #142); none
    // for this one. Measured: every non-crossing pair at least 0.45 cm apart.
    for (const definition of Object.values(STICK_PRESETS)) {
      const p = mapStickToSim(definition);
      const sizeOf = {
        length: p.length,
        thickness: 2 * p.segmentHalfExtents.y,
        width: 2 * p.segmentHalfExtents.z,
      };
      for (const base of [
        wovenBombDesign(definition),
        arrowheadDesign(definition),
        xWingDesign(definition),
        fourStickDesign(definition),
      ]) {
        for (const perturbation of WEAVE_PERTURBATIONS) {
          const design = perturbedDesign(base, perturbation);
          try {
            planWeave(
              design,
              design.sticks.map(() => sizeOf),
            );
          } catch (error) {
            expect(String(error)).not.toMatch(/lie on each other/);
          }
        }
        expect(() =>
          planWeave(
            base,
            base.sticks.map(() => sizeOf),
          ),
        ).not.toThrow();
      }
    }
  });
});
