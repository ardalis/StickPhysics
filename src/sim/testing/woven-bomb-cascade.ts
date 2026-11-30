// The friction trigger on an armed woven bomb (#15, #99), measured as `explosion.test.ts` measures
// the standard one, for any perturbed layout: the bomb is loaded as `DemoScene` loads it
// (`loadWovenBomb`), its friction is driven by a `StickFriction` that keeps the stick–ground pair
// at the surface's value (as `DemoScene.friction` does), and the cascade is followed until the
// sticks are at rest again. Headless; sim units.
import { readContacts, summarizeFriction } from '../contact-forces';
import { totalKineticEnergy } from '../energy';
import { EquilibriumDetector } from '../equilibrium';
import { ExplosionDetector } from '../explosion';
import { StickFriction } from '../friction-control';
import { SURFACES, groundFrictionFor } from '../ground';
import type { StickDefinition } from '../stick-definition';
import type { WeaveDesign } from '../weave';
import type { WeavePerturbation } from './woven-bombs';
import { loadWovenBomb, perturbedBasketWeave } from './woven-bombs';

/** How long after a friction change the hold check starts, s (the change's transient). */
export const FRICTION_TRANSIENT = 0.1;

export interface CascadeOptions {
  /** Friction above the predicted threshold for the hold check, as a share of it. */
  readonly holdShare: number;
  /** How long the hold check runs, s. */
  readonly holdTime: number;
  /** Friction for the release, as a share of the predicted threshold. */
  readonly releaseShare: number;
  /** The cascade must be back at rest within this long, s (it stops following it then). */
  readonly maxSettle: number;
}

export interface CascadeMeasurement {
  /** The sticks' names, in design order (the per-stick arrays below follow it). */
  readonly names: readonly string[];
  readonly armedAfter: number;
  /** The stability readout's predicted holding threshold (stick μ). */
  readonly predicted: number;
  /** Largest stick KE in the hold check, after {@link FRICTION_TRANSIENT}, sim units. */
  readonly holdPeakKe: number;
  /** Stored energy at the end of the hold check over that at its start. */
  readonly holdEnergyRatio: number;
  /** Elastic + kinetic energy when released, sim units. */
  readonly stored: number;
  readonly peakKe: number;
  /** Most gravity did on the sticks during the cascade (Σ m·g·Δy, ≥ 0), sim units. */
  readonly gravityWork: number;
  readonly explosions: number;
  /** s after the friction change; infinite if not at rest within `maxSettle`. */
  readonly settleTime: number;
  /** Each stick's elastic energy at rest over what it held when released, in design order. */
  readonly releasedShare: readonly number[];
  /** Each stick's largest segment displacement from where it was when released, cm. */
  readonly displacement: readonly number[];
  /** Each stick's largest joint angle when released, rad (its bend). */
  readonly bend: readonly number[];
  readonly maxRestHeight: number;
  readonly minRestHeight: number;
  /** Farthest a segment came to rest from the centre along x or z, cm. */
  readonly maxReach: number;
}

/**
 * Loads the perturbed woven bomb, checks it holds above the threshold, then releases it. Give a
 * `design` for another bomb (the Arrowhead, #121); its sticks must be `definition` sticks, whose
 * μ the friction trigger restores.
 */
export function measureFrictionCascade(
  perturbation: WeavePerturbation,
  definition: StickDefinition,
  options: CascadeOptions,
  design: WeaveDesign = perturbedBasketWeave(perturbation, definition),
): CascadeMeasurement {
  const { world, weave, loader, armedAfter, ground } = loadWovenBomb(design);
  try {
    if (!loader.armed) throw new Error(`the bomb did not arm (${perturbation.label})`);
    const sticks = weave.sticks;
    const friction = new StickFriction(sticks.map((stick, i) => ({ name: `stick-${i}`, stick })));
    const pair = SURFACES.table.stickPairFriction;
    friction.onChange(() => {
      const mu = friction.global ?? definition.staticFriction;
      ground.friction = mu > 0 ? groundFrictionFor(pair, mu) : pair;
    });
    const segments = sticks.flatMap((s) => s.segments);
    const elastic = () => sticks.reduce((sum, s) => sum + s.elasticEnergy(), 0);
    const kinetic = () => totalKineticEnergy(segments);
    const potential = () =>
      sticks.reduce(
        (sum, s) =>
          sum + s.segments.reduce((e, b) => e + s.params.segmentMass * 981 * b.position().y, 0),
        0,
      );
    const armed = world.saveState();
    const restore = () => {
      world.restoreState(armed);
      friction.setGlobal(undefined);
    };

    world.step();
    const predicted = summarizeFriction(readContacts(world)).holdingFriction;

    restore();
    friction.setGlobal(options.holdShare * predicted);
    const before = elastic();
    let holdPeakKe = 0;
    for (let i = 0; i < Math.round(options.holdTime / world.frameDt); i++) {
      world.step();
      if (i * world.frameDt >= FRICTION_TRANSIENT) {
        holdPeakKe = Math.max(holdPeakKe, ...sticks.map((s) => s.kineticEnergy()));
      }
    }
    const holdEnergyRatio = elastic() / before;

    restore();
    const detector = new ExplosionDetector();
    for (let i = 0; i < 5; i++) {
      world.step();
      detector.update(kinetic(), elastic());
    }
    const stored = elastic() + kinetic();
    const storedPerStick = sticks.map((s) => s.elasticEnergy());
    const bend = sticks.map((s) => Math.max(...s.jointAngles().map(Math.abs)));
    const start = sticks.map((s) => s.segmentPoses().map((p) => p.position));
    const potential0 = potential();
    friction.setGlobal(options.releaseShare * predicted);
    const rest = new EquilibriumDetector(segments);
    let peakKe = 0;
    let gravityWork = 0;
    let settleTime = Number.POSITIVE_INFINITY;
    const t0 = world.time;
    for (let i = 0; i < Math.round(options.maxSettle / world.frameDt); i++) {
      world.step();
      const ke = kinetic();
      peakKe = Math.max(peakKe, ke);
      gravityWork = Math.max(gravityWork, potential0 - potential());
      detector.update(ke, elastic());
      if (rest.update(world.time).settled) {
        settleTime = world.time - t0;
        break;
      }
    }
    const heights = segments.map((b) => b.position().y);
    return {
      names: design.sticks.map((s) => s.name),
      armedAfter,
      predicted,
      holdPeakKe,
      holdEnergyRatio,
      stored,
      peakKe,
      gravityWork,
      explosions: detector.explosions,
      settleTime,
      releasedShare: sticks.map((s, i) => s.elasticEnergy() / storedPerStick[i]!),
      displacement: sticks.map((s, i) =>
        Math.max(
          ...s.segmentPoses().map((p, k) => {
            const q = start[i]![k]!;
            return Math.hypot(p.position.x - q.x, p.position.y - q.y, p.position.z - q.z);
          }),
        ),
      ),
      bend,
      maxRestHeight: Math.max(...heights),
      minRestHeight: Math.min(...heights),
      maxReach: Math.max(
        ...segments.map((b) => Math.max(Math.abs(b.position().x), Math.abs(b.position().z))),
      ),
    };
  } finally {
    loader.dispose();
    world.dispose();
  }
}
