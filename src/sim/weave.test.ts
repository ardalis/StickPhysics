// The headline proof for #13: a multi-stick tensioned weave (`BASKET_WEAVE`, six standard sticks
// woven over and under) settles on the ground and then stays put for 5 s, held only by friction:
// no sleeping, no kinematic bodies or pins, no body damping.
//
// The joints keep ADR 001's settling damping ratio (ζ = 0.5) through the hold. At the play ratio
// (ζ = 0.05, and also at 0.15 and 0.3) the sticks' free tips develop a growing flutter 1–2 s into
// the hold, with no contact on the tip: the weave stays tensioned (stored energy within 0.1%) but
// moves by millimetres. Doubling the substep rate or the bend inertia does not cure it. Joint
// damping only resists joints bending relative to each other; it cannot hold a stick against
// sliding, so friction is still what holds the weave. ADR 004 has the measurements; the flutter is
// a follow-up issue.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readContacts, type ContactReading } from './contact-forces';
import { EquilibriumDetector } from './equilibrium';
import { GROUND_HALF_EXTENTS, SURFACES, groundFrictionFor } from './ground';
import { vec3 } from './math';
import type { SegmentPose } from './stick-body';
import { DEFAULT_STICK, stickDefinitionToSI } from './stick-definition';
import { STICK_SIM_TUNING } from './stick-mapping';
import { energyToSim, forceToSim } from './units';
import { BASKET_WEAVE, basketWeave, buildWeave, planWeave, type Weave } from './weave';
import { BODY_DEFAULTS, PhysicsWorld } from './world';

/** Loading ramp: the rest shapes straighten over this long, s. */
const TENSION_TIME = 0.5;
/** The weave must reach equilibrium within this long of starting to load, s. */
const MAX_SETTLE_TIME = 3;
/** The `physics-testing` rule: a stability test simulates at least 5 s. */
const HOLD_TIME = 5;
/** Samples during the hold, s apart. */
const SAMPLE_EVERY = 0.25;

/**
 * In-plane (x, z) movement of any segment over the hold, cm. Friction holding means no sliding:
 * 20 µm (measured ≈ 7 µm) is a tenth of one stick's thickness.
 */
const MAX_IN_PLANE_CREEP = 0.002;
/**
 * Vertical movement of any segment over the hold, cm: resting contacts may sink within Jolt's
 * 0.1 mm penetration slop (ADR 001). Measured ≈ 22 µm.
 */
const MAX_VERTICAL_SETTLING = 0.01;
/** Largest stick kinetic energy during the hold (measured ≈ 2e-11 J; a flutter is ~1e-6 J). */
const MAX_HOLD_KE = energyToSim(1e-9);
/**
 * Contacts carrying at least this force bear the weave's load (the nine crossings carry
 * 6–26 N). Below it are slivers where a crossing straddles a segment boundary (< 0.03 N, < 0.2%
 * of the load): these may sit at the friction limit and shear by micrometres without moving any
 * stick, so they are counted but not required to be inside the cone.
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
}

function buildScene(stickFriction?: number): { world: PhysicsWorld; weave: Weave } {
  const world = new PhysicsWorld();
  const ground = world.addBox({
    halfExtents: GROUND_HALF_EXTENTS,
    position: vec3(0, -GROUND_HALF_EXTENTS.y, 0),
    motion: 'static',
  });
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
  // The sticks keep the settling damping ratio they were built with (see the file comment).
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
    for (const c of loaded) maxLoadBearingUtilization = Math.max(maxLoadBearingUtilization, c.utilization);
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
    // The numbers the PR and ADR 003 quote.
    console.info('basket weave hold', {
      settleTime: result.settleTime.toFixed(3),
      storedMilliJoules: (result.storedAtSettle * 0.1).toFixed(2),
      maxKeJoules: (result.maxKe * 1e-4).toExponential(2),
      inPlaneMicrons: (result.maxInPlane * 1e4).toFixed(1),
      verticalMicrons: (result.maxVertical * 1e4).toFixed(1),
      maxLoadBearingUtilization: result.maxLoadBearingUtilization.toFixed(3),
      loadBearingContacts: result.loadBearingContacts,
      lightContactsAtLimit: result.lightContactsAtLimit,
      maxStressRatio: result.maxStressRatio.toFixed(3),
    });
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
      if (body.jolt.IsDynamic()) expect(body.jolt.GetMotionProperties().GetLinearDamping()).toBe(0);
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

  it(`stays put for ${HOLD_TIME} s`, () => {
    expect(result.maxKe).toBeLessThan(MAX_HOLD_KE);
    expect(result.maxInPlane).toBeLessThan(MAX_IN_PLANE_CREEP);
    expect(result.maxVertical).toBeLessThan(MAX_VERTICAL_SETTLING);
  });

  it('keeps every load-bearing contact inside its friction cone, with margin', () => {
    expect(result.loadBearingContacts).toBeGreaterThanOrEqual(9); // the nine crossings
    expect(result.maxLoadBearingUtilization).toBeLessThan(MAX_LOAD_BEARING_UTILIZATION);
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
    expect(() => planWeave(missing, sizes)).toThrow(/not listed/);
    const twice = { ...BASKET_WEAVE, crossings: [...BASKET_WEAVE.crossings, BASKET_WEAVE.crossings[0]!] };
    expect(() => planWeave(twice, sizes)).toThrow(/twice/);
    const parallel = { ...BASKET_WEAVE, crossings: [...BASKET_WEAVE.crossings, { a: 0, b: 1, over: 0 }] };
    expect(() => planWeave(parallel, sizes)).toThrow(/do not cross/);
  });
});
