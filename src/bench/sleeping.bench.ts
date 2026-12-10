/**
 * Jolt sleeping (#133, ADR 008): what sleeping saves after a woven bomb goes off, and on a field
 * of sticks at rest, under the shipped (off) setting and candidate sleep thresholds.
 *
 * For each bomb: loaded with sleeping off (as the app's shipped states were), released by the
 * friction trigger at 0.05× the predicted threshold (the robustness tests' release), then stepped
 * until the equilibrium detector reports rest (when the app's worker freezes the scene again,
 * ADR 007) and on for {@link TAIL} s. Reported: sim time to rest, wall time, awake bodies at
 * the end, peak kinetic energy over the stored energy, and how far the rest pose lies from the
 * sleeping-off run's.
 *
 * Run with `npm run bench:sleep`. Sim-time columns are deterministic; wall-clock columns depend
 * on the machine. It reports numbers only and is not part of `npm run verify`. It lives outside
 * `src/sim` because it reads `process` and `performance`, which the headless sim may not use.
 */
import { test } from 'vitest';
import { readContacts, summarizeFriction } from '../sim/contact-forces';
import { totalKineticEnergy } from '../sim/energy';
import { EquilibriumDetector } from '../sim/equilibrium';
import { StickFriction } from '../sim/friction-control';
import { SURFACES, groundFrictionFor } from '../sim/ground';
import { DEFAULT_STICK } from '../sim/stick-definition';
import { markdownTable } from '../sim/testing/settle-quality';
import { stickField } from '../sim/testing/stick-field';
import { loadWovenBomb, perturbedBasketWeave, weavePerturbation } from '../sim/testing/woven-bombs';
import { arrowheadDesign, xWingDesign, type WeaveDesign } from '../sim/weave';
import type { PhysicsSettings, PhysicsWorld } from '../sim/world';

interface Variant {
  readonly name: string;
  readonly sleep?: Partial<PhysicsSettings>;
  /**
   * Turns off `PhysicsWorld`'s skipped-rotation pass (#34) for the upper bound. That pass sets
   * slow bodies' rotations through `BodyInterface.SetRotation`, which resets Jolt's sleep timer,
   * so no body sleeps while it runs (ADR 008). Without it long sticks never come to rest (#34):
   * measurement only, not a setting the app could ship.
   */
  readonly withoutRotationPass?: boolean;
}

/** Replaces the world's private skipped-rotation pass with a no-op (see `withoutRotationPass`). */
function dropRotationPass(world: PhysicsWorld): void {
  (world as unknown as { integrateSkippedRotations: () => void }).integrateSkippedRotations =
    () => {};
}

const VARIANTS: readonly Variant[] = [
  { name: 'off (shipped)' },
  { name: '0.01 cm/s, 0.5 s', sleep: { allowSleeping: true } },
  // Jolt's SI default read in cm: 3 cm/s.
  { name: '3 cm/s, 0.5 s', sleep: { allowSleeping: true, pointVelocitySleepThreshold: 3 } },
  { name: 'off, no rotation pass', withoutRotationPass: true },
  {
    name: '0.01 cm/s, no rotation pass',
    sleep: { allowSleeping: true },
    withoutRotationPass: true,
  },
];

const BOMBS: readonly { readonly name: string; readonly design: () => WeaveDesign }[] = [
  { name: 'woven bomb', design: () => perturbedBasketWeave(weavePerturbation(0, 0)) },
  { name: 'arrowhead', design: () => arrowheadDesign() },
  { name: 'x-wing', design: () => xWingDesign() },
];

/** Release share of the predicted holding friction (the robustness tests'). */
const RELEASE_SHARE = 0.05;
/** Longest the cascade is followed, s. */
const MAX_SETTLE = 10;
/** Stepped on after rest, s: the post-explosion idle the issue asks about. */
const TAIL = 2;
const TIMEOUT = { timeout: 3_600_000 };

const r3 = (x: number) => Number(x.toPrecision(3));
const print = (title: string, rows: readonly Record<string, string | number>[]) =>
  process.stdout.write(`\n${title}\n${markdownTable(rows)}\n`);

/** Wall seconds to step `frames` frames. */
function timedSteps(world: PhysicsWorld, frames: number, each?: () => void): number {
  const start = performance.now();
  for (let i = 0; i < frames; i++) {
    world.step();
    each?.();
  }
  return (performance.now() - start) / 1000;
}

for (const bomb of BOMBS) {
  test(`sleeping after a release: ${bomb.name}`, TIMEOUT, () => {
    const { world, weave, loader, ground } = loadWovenBomb(bomb.design());
    try {
      if (!loader.armed) throw new Error(`${bomb.name} did not arm`);
      loader.dispose();
      const sticks = weave.sticks;
      const segments = sticks.flatMap((s) => s.segments);
      const friction = new StickFriction(sticks.map((stick, i) => ({ name: `s${i}`, stick })));
      const pair = SURFACES.table.stickPairFriction;
      friction.onChange(() => {
        const mu = friction.global ?? DEFAULT_STICK.staticFriction;
        ground.friction = mu > 0 ? groundFrictionFor(pair, mu) : pair;
      });
      const armed = world.saveState();
      world.step();
      const predicted = summarizeFriction(readContacts(world)).holdingFriction;
      const elastic = () => sticks.reduce((sum, s) => sum + s.elasticEnergy(), 0);

      let reference: { x: number; y: number; z: number }[] | undefined;
      const rows = VARIANTS.map((v) => {
        world.setPhysicsSettings({ allowSleeping: false });
        world.restoreState(armed);
        friction.setGlobal(undefined);
        world.setPhysicsSettings({ allowSleeping: false, ...v.sleep });
        delete (world as unknown as { integrateSkippedRotations?: unknown })
          .integrateSkippedRotations;
        if (v.withoutRotationPass) dropRotationPass(world);
        const stored = elastic() + totalKineticEnergy(segments);
        friction.setGlobal(RELEASE_SHARE * predicted);
        world.wakeAll();
        const rest = new EquilibriumDetector(segments);
        let peak = 0;
        let settled = Number.POSITIVE_INFINITY;
        const t0 = world.time;
        const start = performance.now();
        for (let i = 0; i < Math.round(MAX_SETTLE / world.frameDt); i++) {
          world.step();
          peak = Math.max(peak, totalKineticEnergy(segments));
          if (rest.update(world.time).settled) {
            settled = world.time - t0;
            break;
          }
        }
        const releaseWall = (performance.now() - start) / 1000;
        const awakeAtRest = world.activeBodyCount;
        const tailWall = timedSteps(world, Math.round(TAIL / world.frameDt));
        const poses = segments.map((b) => b.position());
        reference ??= poses;
        const offset = Math.max(
          ...poses.map((p, k) => {
            const q = reference![k]!;
            return Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
          }),
        );
        return {
          variant: v.name,
          'rest after s': r3(settled),
          'release wall s': r3(releaseWall),
          'awake at rest': `${awakeAtRest}/${segments.length}`,
          [`${TAIL} s tail wall s`]: r3(tailWall),
          'awake after tail': world.activeBodyCount,
          'peak KE / stored': r3(peak / stored),
          'rest pose vs off, cm': r3(offset),
        };
      });
      print(`${bomb.name} (${segments.length} segments)`, rows);
    } finally {
      world.dispose();
    }
  });
}

test('sleeping on a field of 100 sticks at rest', TIMEOUT, () => {
  const rows = VARIANTS.map((v) => {
    const { world } = stickField(100);
    try {
      world.setPhysicsSettings({ allowSleeping: false, ...v.sleep });
      if (v.withoutRotationPass) dropRotationPass(world);
      const frames = Math.round(2 / world.frameDt);
      const wall = timedSteps(world, frames);
      return {
        variant: v.name,
        '2 s wall s': r3(wall),
        'ms per frame': r3((wall * 1000) / frames),
        'awake after 2 s': `${world.activeBodyCount}/${world.bodyCount - 1}`,
      };
    } finally {
      world.dispose();
    }
  });
  print('100 sticks lying crossed on the ground', rows);
});
