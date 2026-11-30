// Explosion triggers (#15, story #4), proven on the woven bomb: the app's `basket-weave` scene
// (`BASKET_WEAVE`'s six standard sticks), loaded at the settling damping ratio and armed at the
// play ratio (ζ = 0.05) by `WeaveLoader`, exactly as the browser runs it. Each test starts from the
// same armed snapshot.
//
// What is checked, per the `physics-testing` skill (outcomes, not trajectories):
// - friction: the stability readout's predicted holding threshold, that slipping starts near it,
//   and that well below it the bomb lets go;
// - the poke tool: one impulse at a joint sets it off;
// - the cascade after either trigger: it runs at play damping, every stick straightens and moves
//   (none is removed by hand), the peak kinetic energy stays within the stored energy plus the
//   poke's work plus gravity's, and the sticks come to rest on the ground.
//
// The solver settings are ADR 001's (20 velocity steps, 16 substeps at 1/240 s): the tension
// releases through the neighbours with them, so #15's "check the solver iteration and substep
// settings" needs no change.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readContacts, summarizeFriction } from './contact-forces';
import { DemoScene } from './demo-scene';
import { EquilibriumDetector } from './equilibrium';
import { ExplosionDetector } from './explosion';
import type { StickFriction } from './friction-control';
import { GROUND_HALF_SIZE, SURFACES, combinedFriction } from './ground';
import { vec3, type Vec3 } from './math';
import { pokeStick } from './poke';
import type { SegmentedStick } from './stick-body';
import { DEFAULT_STICK } from './stick-definition';
import { energyToSim, impulseToSim } from './units';
import { DEFAULT_PHYSICS_SETTINGS, SUBSTEPS, type WorldSnapshot } from './world';
import { totalKineticEnergy } from './energy';

/** The bomb must arm within this long, s of sim time (measured ≈ 1.9 s). */
const MAX_ARM_TIME = 4;
/** How long a "does it hold?" trial runs, s. */
const HOLD_TRIAL = 1;
/** After a trigger, the sticks must be back at rest within this long, s (measured 1.6–4.0 s). */
const MAX_SETTLE_AFTER = 6;

/** No stick moves faster than this while the bomb holds (resting KE ≈ 5e-13 J). */
const HOLDING_KE = energyToSim(1e-9);
/** A stick sliding at a crossing: kinetic energy above this (a slip measured ≈ 2e-6 J). */
const SLIPPING_KE = energyToSim(1e-7);
/** Released: each stick keeps under this share of the energy it held (measured: ≈ 0). */
const RELEASED_SHARE = 0.05;
/** Every stick must move at least this far, cm (its farthest segment; measured ≥ 4.9 mm). */
const MIN_DISPLACEMENT = 0.3;
/**
 * Highest a resting segment may sit, cm: on the ground (y = 0.1) or on a pile of sticks a few
 * thicknesses high (measured ≤ 0.56 cm).
 */
const MAX_REST_HEIGHT = 1.2;

/**
 * Friction for the full release, as a share of the predicted holding threshold. Measured: at
 * 0.5× the weave shifts and catches again (each stick keeps about half its energy); at 0.4× and
 * below it lets go completely. Far lower (0.1×, μ ≈ 0.015) a stick slips out with almost all of
 * its energy and flies past where the old 2 m ground slab ended (see {@link LOW_FRICTION_SHARE}).
 */
const FULL_RELEASE_SHARE = 0.3;
/**
 * #83's reproduction: 0.1× the threshold, μ ≈ 0.015. Sticks fly up to 2.2 m out (measured), past
 * the 1 m edge of the old 2 m slab, where they fell forever and the scene never settled.
 */
const LOW_FRICTION_SHARE = 0.1;
/** Half the old ground slab's side, cm (#83). */
const OLD_GROUND_HALF_SIZE = 100;

/** A release's peak kinetic energy is at least this share of the stored energy. */
const MIN_PEAK_SHARE = 0.1;

/** The centre crossing's upper stick and segment, and the poke (sim units) that trips it. */
const POKE = { stick: 'row-2', segment: 4, impulse: vec3(0, -impulseToSim(0.01), 0) };

interface CascadeResult {
  readonly stored: number;
  readonly peakKe: number;
  readonly pokeWork: number;
  readonly gravityWork: number;
  readonly explosions: number;
  readonly settleTime: number;
  readonly releasedShare: readonly number[];
  readonly minDisplacement: number;
  readonly maxRestHeight: number;
  readonly minRestHeight: number;
  /** Farthest a segment came to rest from the centre along x or z, cm. */
  readonly maxReach: number;
  /** Farthest a segment got from the centre along x or z at any time in the cascade, cm. */
  readonly maxFlight: number;
  readonly finalKe: number;
}

let scene: DemoScene;
let armed: WorldSnapshot;
let friction: StickFriction;
let armTime: number;

const sticks = (): readonly SegmentedStick[] => scene.sticks.map((s) => s.stick);
const segments = () => sticks().flatMap((s) => s.segments);
const elastic = () => sticks().reduce((sum, s) => sum + s.elasticEnergy(), 0);
/** Kinetic energy as the solver integrates it (scaled bend inertia), the energy it conserves. */
const kinetic = () => totalKineticEnergy(segments());
/** Σ m·g·y over the segments, sim units. */
const potential = () =>
  sticks().reduce(
    (sum, s) =>
      sum + s.segments.reduce((e, b) => e + s.params.segmentMass * 981 * b.position().y, 0),
    0,
  );
const maxStickKe = () => Math.max(...sticks().map((s) => s.kineticEnergy()));

/** Farthest any segment is from the centre along x or z, cm. */
const reach = () =>
  Math.max(...segments().map((b) => Math.max(Math.abs(b.position().x), Math.abs(b.position().z))));

function restoreArmed(): void {
  scene.world.restoreState(armed);
  friction.setGlobal(undefined);
  for (const name of friction.names) friction.setOverride(name, undefined);
}

/** Steps `seconds` and returns the largest stick KE seen (sampled every frame). */
function holdTrial(seconds: number): number {
  let peak = 0;
  for (let i = 0; i < Math.round(seconds / scene.world.frameDt); i++) {
    scene.world.step();
    peak = Math.max(peak, maxStickKe());
  }
  return peak;
}

/** From the armed state: `trigger()` (returns the work it did), then follows the cascade. */
function runCascade(trigger: () => number): CascadeResult {
  restoreArmed();
  const world = scene.world;
  const detector = new ExplosionDetector();
  // The detector sees the quiet, armed bomb first.
  for (let i = 0; i < 5; i++) {
    world.step();
    detector.update(kinetic(), elastic());
  }
  expect(detector.armed).toBe(true);
  const stored = elastic();
  const storedPerStick = sticks().map((s) => s.elasticEnergy());
  const start = sticks().map((s) => s.segmentPoses().map((p) => p.position));
  const potential0 = potential();
  const mechanical0 = stored + kinetic();
  const pokeWork = trigger();
  const rest = new EquilibriumDetector(segments());
  let peakKe = 0;
  let gravityWork = 0;
  let maxFlight = 0;
  let settleTime = Number.POSITIVE_INFINITY;
  const t0 = world.time;
  for (let i = 0; i < Math.round(MAX_SETTLE_AFTER / world.frameDt); i++) {
    world.step();
    const ke = kinetic();
    peakKe = Math.max(peakKe, ke);
    gravityWork = Math.max(gravityWork, potential0 - potential());
    maxFlight = Math.max(maxFlight, reach());
    detector.update(ke, elastic());
    if (rest.update(world.time).settled) {
      settleTime = world.time - t0;
      break;
    }
  }
  const displacement = (a: readonly Vec3[], b: readonly Vec3[]) =>
    Math.max(...a.map((p, k) => Math.hypot(p.x - b[k]!.x, p.y - b[k]!.y, p.z - b[k]!.z)));
  return {
    stored: mechanical0,
    peakKe,
    pokeWork,
    gravityWork,
    explosions: detector.explosions,
    settleTime,
    releasedShare: sticks().map((s, i) => s.elasticEnergy() / storedPerStick[i]!),
    minDisplacement: Math.min(
      ...sticks().map((s, i) =>
        displacement(
          s.segmentPoses().map((p) => p.position),
          start[i]!,
        ),
      ),
    ),
    maxRestHeight: Math.max(...segments().map((b) => b.position().y)),
    minRestHeight: Math.min(...segments().map((b) => b.position().y)),
    maxReach: reach(),
    maxFlight,
    finalKe: kinetic(),
  };
}

function expectFullCascade(r: CascadeResult): void {
  // All sticks released, none removed by hand: each straightened and moved.
  for (const share of r.releasedShare) expect(share).toBeLessThan(RELEASED_SHARE);
  expect(r.minDisplacement).toBeGreaterThan(MIN_DISPLACEMENT);
  // Energy: the motion comes from the stored energy (plus the poke and the fall), never more,
  // and it is a real release, not a nudge (measured peaks: 23–27% of the stored energy).
  expect(r.peakKe).toBeLessThanOrEqual(r.stored + r.pokeWork + r.gravityWork);
  expect(r.peakKe).toBeGreaterThan(MIN_PEAK_SHARE * r.stored);
  // The explosion was noticed once (what switches the app to slow motion).
  expect(r.explosions).toBe(1);
  // The sticks hit the ground and each other and come to rest, lying low.
  expect(r.settleTime).toBeLessThan(MAX_SETTLE_AFTER);
  expect(r.maxRestHeight).toBeLessThan(MAX_REST_HEIGHT);
  // On the ground: not sunk through it, and still on it (#83: off the edge they fall).
  expect(r.minRestHeight).toBeGreaterThan(0);
  expect(r.maxReach).toBeLessThan(GROUND_HALF_SIZE);
}

beforeAll(() => {
  scene = new DemoScene({ preset: 'basket-weave' });
  const loader = scene.weave!;
  friction = scene.friction;
  const detector = new ExplosionDetector();
  let falseAlarms = 0;
  for (let i = 0; i < Math.round(MAX_ARM_TIME / scene.world.frameDt) && !loader.armed; i++) {
    scene.world.step();
    if (detector.update(kinetic(), elastic())) falseAlarms++;
  }
  armTime = loader.armed ? scene.world.time : Number.POSITIVE_INFINITY;
  // One more frame: the loader arms at the start of a frame, before that frame's step.
  scene.world.step();
  expect(falseAlarms).toBe(0);
  armed = scene.world.saveState();
}, 120_000);

afterAll(() => scene?.dispose());

describe('the armed woven bomb', () => {
  it('loads and arms at play damping', () => {
    expect(armTime).toBeLessThan(MAX_ARM_TIME);
    expect(scene.weave!.phase).toBe('armed');
    for (const s of sticks()) expect(s.dampingRatio).toBe(DEFAULT_STICK.dampingRatio);
    expect(elastic()).toBeGreaterThan(energyToSim(0.1)); // ≈ 118 mJ
    // The ADR 001 solver settings the cascades below run with.
    expect(DEFAULT_PHYSICS_SETTINGS.numVelocitySteps).toBe(20);
    expect(SUBSTEPS).toBe(16);
  });
});

describe('friction trigger', () => {
  let predicted: number;

  beforeAll(() => {
    restoreArmed();
    scene.world.step();
    predicted = summarizeFriction(readContacts(scene.world)).holdingFriction;
  });

  it('reads a holding threshold from the stability readout', () => {
    // Sticks μ = 0.4, the worst crossing at ≈ 0.37 of it: 0.149 measured.
    expect(predicted).toBeGreaterThan(0.1);
    expect(predicted).toBeLessThan(0.2);
  });

  it('holds just above the predicted threshold', () => {
    restoreArmed();
    friction.setGlobal(1.05 * predicted);
    expect(holdTrial(HOLD_TRIAL)).toBeLessThan(HOLDING_KE);
  });

  it('starts to slip just below it', () => {
    restoreArmed();
    friction.setGlobal(0.9 * predicted);
    // Measured: a crossing slides and catches again as the forces redistribute; the whole bomb
    // lets go only between 0.4× and 0.5× (see FULL_RELEASE_SHARE).
    expect(holdTrial(HOLD_TRIAL)).toBeGreaterThan(SLIPPING_KE);
  });

  it(
    `explodes at ${FULL_RELEASE_SHARE}× it, in a cascade that settles on the ground`,
    { timeout: 120_000 },
    () => {
      const r = runCascade(() => {
        friction.setGlobal(FULL_RELEASE_SHARE * predicted);
        return 0;
      });
      expectFullCascade(r);
    },
  );

  it(
    `explodes at ${LOW_FRICTION_SHARE}× it (#83), throwing sticks far out, and still settles on the ground`,
    { timeout: 120_000 },
    () => {
      const r = runCascade(() => {
        friction.setGlobal(LOW_FRICTION_SHARE * predicted);
        return 0;
      });
      expect(LOW_FRICTION_SHARE * predicted).toBeGreaterThan(0.01);
      expect(LOW_FRICTION_SHARE * predicted).toBeLessThan(0.02);
      // Past where the old slab ended: this run used to never settle.
      expect(r.maxFlight).toBeGreaterThan(OLD_GROUND_HALF_SIZE);
      expectFullCascade(r);
      expect(r.finalKe).toBeLessThan(HOLDING_KE);
    },
  );

  it('can be lowered for one stick only (a per-stick override)', () => {
    restoreArmed();
    friction.setOverride('row-2', 0.5 * predicted);
    expect(scene.sticks[1]!.stick.segments[0]!.friction).toBeCloseTo(0.5 * predicted, 6);
    expect(scene.sticks[0]!.stick.segments[0]!.friction).toBeCloseTo(
      DEFAULT_STICK.staticFriction,
      6,
    );
  });

  it('changes the friction between sticks, not between a stick and the ground', () => {
    restoreArmed();
    friction.setGlobal(0.05);
    const pair = combinedFriction(
      scene.sticks[0]!.stick.segments[0]!.friction,
      scene.ground.friction,
    );
    expect(pair).toBeCloseTo(SURFACES.table.stickPairFriction, 6);
    friction.setGlobal(undefined);
    expect(scene.ground.friction).toBeCloseTo(
      SURFACES.table.stickPairFriction ** 2 / DEFAULT_STICK.staticFriction,
      6,
    );
  });
});

describe('poke trigger', () => {
  it('a small poke moves the bomb but does not set it off, and is not taken for one', () => {
    restoreArmed();
    const detector = new ExplosionDetector();
    for (let i = 0; i < 5; i++) {
      scene.world.step();
      detector.update(kinetic(), elastic());
    }
    const stored = elastic();
    const target = scene.sticks.find((s) => s.name === 'row-1')!.stick;
    // 1 mN·s down on an outer crossing: measured to hold (the plan's poke grid).
    pokeStick(target, target.segments[1]!.position(), vec3(0, -impulseToSim(0.001), 0));
    let peak = 0;
    for (let i = 0; i < Math.round(HOLD_TRIAL / scene.world.frameDt); i++) {
      scene.world.step();
      peak = Math.max(peak, kinetic());
      detector.update(kinetic(), elastic());
    }
    expect(peak).toBeGreaterThan(SLIPPING_KE); // it did move
    expect(elastic()).toBeGreaterThan(0.95 * stored);
    expect(detector.explosions).toBe(0);
  });

  it(
    'a push at a joint sets the bomb off, in a cascade that settles on the ground',
    { timeout: 120_000 },
    () => {
      const r = runCascade(() => {
        const target = scene.sticks.find((s) => s.name === POKE.stick)!.stick;
        const point = target.segments[POKE.segment]!.position();
        return pokeStick(target, point, POKE.impulse).work;
      });
      expect(r.pokeWork).toBeGreaterThan(0);
      expectFullCascade(r);
    },
  );
});
