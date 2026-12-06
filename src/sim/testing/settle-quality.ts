/**
 * How fast a scene settles and how still it then stays (#132): settle time, then idle kinetic
 * energy, point speed and drift over a few seconds at play damping, for one scene under one
 * variant of the contact and damping settings.
 *
 * A variant is applied to a scene that is already built (`PhysicsWorld.setPhysicsSettings`, and
 * each stick's damping ratio once Settle has started), so no production code needs a seam for
 * it. Used by `src/bench/settle-quality.bench.ts`; it reports numbers and asserts nothing. Sim time only: the bench adds the wall-clock time.
 */
import { DemoScene } from '../demo-scene';
import { DEFAULT_REST_SPEED, EquilibriumDetector } from '../equilibrium';
import {
  MIN_SETTLE_SECONDS,
  SceneSettler,
  settleUntilEquilibrium,
  type SettleOutcome,
} from '../scene-settler';
import type { ScenePreset } from '../scene-presets';
import type { SceneDescription } from '../scene-description';
import type { SegmentedStick } from '../stick-body';
import { energyFromSim } from '../units';
import { arrowheadDesign, xWingDesign, type Weave, type WeaveDesign } from '../weave';
import type { WeaveLoader } from '../weave-loader';
import type { PhysicsSettings, PhysicsWorld } from '../world';
import { builderBasketWeave, crossedSticks, heldBentStick } from './builder-scenes';
import { crowdedWeave } from './crowded-weave';
import {
  WEAVE_PERTURBATIONS,
  WEAVE_PERTURBATION_GROUPS,
  buildWovenBomb,
  perturbedBasketWeave,
  perturbedDesign,
} from './woven-bombs';

/** A change to the shipped settings. Absent fields keep what the scene was built with. */
export interface SettleVariant {
  readonly name: string;
  /** Jolt settings to set on the built world (every scene, woven or not). */
  readonly physics?: Partial<PhysicsSettings>;
  /** Damping ratio ζ while settling, instead of `STICK_SIM_TUNING.settlingDampingRatio`. */
  readonly settlingDampingRatio?: number;
  /** Damping ratio ζ in play (after settling), instead of each stick's own. */
  readonly playDampingRatio?: number;
}

export type SettleKind = 'play' | 'loader' | 'settler';

/** A scene to measure. */
export interface SettleScene {
  readonly name: string;
  /**
   * How it comes to rest: `play` steps at play damping until rest (`drop`, `three-point-bend`,
   * which never run Settle in the app), `loader` is a woven bomb's `WeaveLoader`, `settler` the
   * builder's Settle (`SceneSettler`).
   */
  readonly kind: SettleKind;
  readonly build: () => BuiltScene;
}

/** What {@link measureSettleQuality} needs of a built scene. */
export interface BuiltScene {
  readonly world: PhysicsWorld;
  readonly sticks: readonly SegmentedStick[];
  /** A woven bomb's loader (`loader` scenes): it has started loading; nothing has stepped. */
  readonly loader?: WeaveLoader | undefined;
  /** A woven builder scene's weave (`settler` scenes). */
  readonly builderWeave?: Weave | undefined;
  dispose(): void;
}

const fromDemo = (scene: DemoScene): BuiltScene => ({
  world: scene.world,
  sticks: scene.sticks.map((s) => s.stick),
  loader: scene.weave,
  builderWeave: scene.builderWeave,
  dispose: () => scene.dispose(),
});
const preset = (name: ScenePreset, kind: SettleKind): SettleScene => ({
  name,
  kind,
  build: () => fromDemo(new DemoScene({ preset: name })),
});
const builder = (name: string, description: () => SceneDescription): SettleScene => ({
  name: `builder: ${name}`,
  kind: 'settler',
  build: () => fromDemo(new DemoScene({ preset: 'builder', description: description() })),
});
const wovenDesign = (name: string, design: () => WeaveDesign): SettleScene => ({
  name,
  kind: 'loader',
  build: () => {
    const { world, weave, loader } = buildWovenBomb(design());
    return {
      world,
      sticks: weave.sticks,
      loader,
      dispose: () => {
        loader.dispose();
        world.dispose();
      },
    };
  },
});

/** Every preset, then the builder fixtures. */
export const SETTLE_SCENES: readonly SettleScene[] = [
  preset('drop', 'play'),
  preset('three-point-bend', 'play'),
  preset('basket-weave', 'loader'),
  preset('arrowhead', 'loader'),
  preset('x-wing', 'loader'),
  preset('four-stick', 'loader'),
  builder('crossed sticks', crossedSticks),
  builder('held bent stick', heldBentStick),
  builder('bent-stick basket weave (unwoven)', builderBasketWeave),
  builder('woven five sticks (#119)', crowdedWeave),
];

/**
 * Woven bombs under layout perturbations, as the woven-bomb robustness tests build them: a woven
 * bomb's settle time depends on the last bits of its layout, so one layout cannot show that a
 * setting helps. The basket weave gets #84's 20 layouts (`WEAVE_PERTURBATIONS`); the Arrowhead
 * and the X-Wing the 5 their hold tests use (`WEAVE_PERTURBATION_GROUPS.hold`; ±0.05 mm spacing
 * bends the Arrowhead's middle bar past `buildWeave`'s limit).
 */
export const PERTURBED_SETTLE_SCENES: readonly SettleScene[] = [
  ...WEAVE_PERTURBATIONS.map((p) =>
    wovenDesign(`perturbed basket-weave: ${p.label}`, () => perturbedBasketWeave(p)),
  ),
  ...WEAVE_PERTURBATION_GROUPS.hold.map((p) =>
    wovenDesign(`perturbed arrowhead: ${p.label}`, () => perturbedDesign(arrowheadDesign(), p)),
  ),
  ...WEAVE_PERTURBATION_GROUPS.hold.map((p) =>
    wovenDesign(`perturbed x-wing: ${p.label}`, () => perturbedDesign(xWingDesign(), p)),
  ),
];

export interface SettleQuality {
  readonly scene: string;
  readonly variant: string;
  /** Came to rest before the cap. */
  readonly settled: boolean;
  /** Sim time until rest (detector's 0.5 s hold included), s. */
  readonly settleSeconds: number;
  /** Over the idle window after rest, at play damping: */
  readonly idlePeakKineticEnergyMicroJ: number;
  readonly idleMeanKineticEnergyMicroJ: number;
  /** Fastest point speed of any segment, cm/s. */
  readonly idlePeakSpeed: number;
  /** Largest distance any segment centre moved from its settled position, µm. */
  readonly idleDriftMicrons: number;
  /** Stored elastic energy at the end of the idle window ÷ at rest (1 = unchanged). */
  readonly storedEnergyRatio: number;
}

/** The rest speed the idle peak speed is judged against, cm/s. */
export const IDLE_REST_SPEED = DEFAULT_REST_SPEED;

/** Settle time cap for `play` scenes, s of sim time (the builder's `MAX_SETTLE_SECONDS`). */
const PLAY_MAX_SECONDS = 20;

export function measureSettleQuality(
  spec: SettleScene,
  variant: SettleVariant,
  idleSeconds = 3,
): SettleQuality {
  const scene = spec.build();
  try {
    const { world, sticks } = scene;
    if (variant.physics) world.setPhysicsSettings(variant.physics);
    const settling = (zeta: number | undefined) => {
      if (zeta !== undefined) for (const s of sticks) s.setDampingRatio(zeta);
    };

    let outcome: Pick<SettleOutcome, 'settled' | 'seconds'>;
    if (spec.kind === 'play') {
      settling(variant.playDampingRatio);
      outcome = settleAtPlay(world, sticks);
    } else if (spec.kind === 'loader') {
      const loader = scene.loader!;
      // The loader started settling when the scene was built; nothing has stepped yet.
      settling(variant.settlingDampingRatio);
      const maxFrames = Math.ceil((loader.maxSeconds + 1) / world.frameDt);
      for (let i = 0; i < maxFrames && loader.phase === 'loading'; i++) world.step();
      outcome = loader.outcome ?? { settled: false, seconds: Number.NaN };
    } else {
      const settler = new SceneSettler(world, sticks, { weave: scene.builderWeave });
      settler.startSettle();
      settling(variant.settlingDampingRatio);
      outcome = settleUntilEquilibrium(settler);
      settler.dispose();
    }
    // Settle switched back to each stick's play ratio.
    if (spec.kind !== 'play') settling(variant.playDampingRatio);

    const idle = measureIdle(world, sticks, idleSeconds);
    return {
      scene: spec.name,
      variant: variant.name,
      settled: outcome.settled,
      settleSeconds: outcome.seconds,
      ...idle,
    };
  } finally {
    scene.dispose();
  }
}

function settleAtPlay(
  world: PhysicsWorld,
  sticks: readonly SegmentedStick[],
): Pick<SettleOutcome, 'settled' | 'seconds'> {
  const detector = new EquilibriumDetector(sticks.flatMap((s) => s.segments));
  const start = world.time;
  const maxFrames = Math.ceil(PLAY_MAX_SECONDS / world.frameDt);
  for (let i = 0; i < maxFrames; i++) {
    world.step();
    // As `SceneSettler` with nothing to load: sampled every frame, at rest once the detector says
    // so and no sooner than `MIN_SETTLE_SECONDS` (a stick about to fall is at rest for an instant).
    const settled = detector.update(world.time).settled;
    if (settled && world.time - start >= MIN_SETTLE_SECONDS) {
      return { settled: true, seconds: world.time - start };
    }
  }
  return { settled: false, seconds: world.time - start };
}

function measureIdle(world: PhysicsWorld, sticks: readonly SegmentedStick[], seconds: number) {
  const detector = new EquilibriumDetector(sticks.flatMap((s) => s.segments));
  const stored = () => sticks.reduce((sum, s) => sum + s.elasticEnergy(), 0);
  const storedAtRest = stored();
  const start = sticks.map((s) => s.segmentPoses().map((p) => p.position));
  let peakKe = 0;
  let sumKe = 0;
  let peakSpeed = 0;
  let drift = 0;
  const frames = Math.round(seconds / world.frameDt);
  for (let f = 0; f < frames; f++) {
    world.step();
    const state = detector.update(world.time);
    peakKe = Math.max(peakKe, state.kineticEnergy);
    sumKe += state.kineticEnergy;
    peakSpeed = Math.max(peakSpeed, state.maxSpeed);
    sticks.forEach((s, i) =>
      s.segmentPoses().forEach((p, k) => {
        const q = start[i]![k]!;
        drift = Math.max(
          drift,
          Math.hypot(p.position.x - q.x, p.position.y - q.y, p.position.z - q.z),
        );
      }),
    );
  }
  const microJ = (sim: number) => energyFromSim(sim) * 1e6;
  return {
    idlePeakKineticEnergyMicroJ: microJ(peakKe),
    idleMeanKineticEnergyMicroJ: microJ(frames > 0 ? sumKe / frames : 0),
    idlePeakSpeed: peakSpeed,
    idleDriftMicrons: drift * 1e4, // cm → µm
    storedEnergyRatio: storedAtRest > 0 ? stored() / storedAtRest : 1,
  };
}

/** One row per measurement, rounded for a console table. */
export function settleQualityRow(q: SettleQuality): Record<string, string | number | boolean> {
  const r = (x: number, digits: number) => Number(x.toPrecision(digits));
  return {
    variant: q.variant,
    settled: q.settled,
    'settle s': r(q.settleSeconds, 3),
    'idle peak KE µJ': r(q.idlePeakKineticEnergyMicroJ, 3),
    'idle mean KE µJ': r(q.idleMeanKineticEnergyMicroJ, 3),
    'idle peak cm/s': r(q.idlePeakSpeed, 3),
    'idle drift µm': r(q.idleDriftMicrons, 3),
    'stored ×': r(q.storedEnergyRatio, 4),
  };
}

/** Rows as a Markdown table (paste-ready for the ADR). */
export function markdownTable(rows: readonly Record<string, string | number | boolean>[]): string {
  const keys = Object.keys(rows[0] ?? {});
  const line = (cells: readonly string[]) => `| ${cells.join(' | ')} |`;
  return [
    line(keys),
    line(keys.map(() => '---')),
    ...rows.map((row) => line(keys.map((k) => String(row[k])))),
  ].join('\n');
}
