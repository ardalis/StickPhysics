/**
 * Settle quality (#132): for every preset and the builder fixtures
 * (`src/sim/testing/settle-quality.ts`), how long the scene takes to come to rest, then over 3 s
 * idle at play damping its peak and mean kinetic energy, peak point speed, drift and
 * stored-energy change, under the shipped settings and each candidate change. ADR 001's #132
 * amendment records a run.
 *
 * Run with `npm run bench:settle`. Narrow it with `SETTLE_VARIANTS` and `SETTLE_SCENES`
 * (comma-separated, matched against the names below as substrings), e.g.
 * `SETTLE_VARIANTS=shipped,"settle ζ 0.7" SETTLE_SCENES=weave npm run bench:settle`.
 * `SETTLE_PERTURBED=1` adds the woven bombs under layout perturbations (`PERTURBED_SETTLE_SCENES`),
 * or a comma-separated filter of them (e.g. `SETTLE_PERTURBED=x-wing`), summarised per variant (several minutes per variant; split the variants across processes).
 *
 * Settle times and idle numbers are sim time and deterministic; only the wall-clock column depends
 * on the machine. It reports numbers only and is not part of `npm run verify`. It lives outside
 * `src/sim` because it reads `process` and `performance`, which the headless sim may not use.
 */
import { test } from 'vitest';
import {
  IDLE_REST_SPEED,
  PERTURBED_SETTLE_SCENES,
  SETTLE_SCENES,
  markdownTable,
  measureSettleQuality,
  settleQualityRow,
  type SettleQuality,
  type SettleScene,
  type SettleVariant,
} from '../sim/testing/settle-quality';

const VARIANTS: readonly SettleVariant[] = [
  { name: 'shipped' },
  { name: 'baumgarte 0.05', physics: { baumgarte: 0.05 } },
  { name: 'settle ζ 0.6', settlingDampingRatio: 0.6 },
  { name: 'settle ζ 0.7', settlingDampingRatio: 0.7 },
  { name: 'settle ζ 0.8', settlingDampingRatio: 0.8 },
  { name: 'settle ζ 1.0', settlingDampingRatio: 1 },
  { name: 'settle ζ 0.3', settlingDampingRatio: 0.3 },
  { name: 'play ζ 0.1', playDampingRatio: 0.1 },
  { name: 'baumgarte 0.05, settle ζ 0.7', physics: { baumgarte: 0.05 }, settlingDampingRatio: 0.7 },
  { name: '4 position steps', physics: { numPositionSteps: 4 } },
  { name: '10 velocity steps', physics: { numVelocitySteps: 10 } },
];

const filter = <T extends { readonly name: string }>(items: readonly T[], env?: string) => {
  const keys = env
    ?.split(',')
    .map((k) => k.trim())
    .filter(Boolean);
  return keys?.length ? items.filter((i) => keys.some((k) => i.name.includes(k))) : items;
};

const variants = filter(VARIANTS, process.env.SETTLE_VARIANTS);
const scenes = filter(SETTLE_SCENES, process.env.SETTLE_SCENES);
const perturbedEnv = process.env.SETTLE_PERTURBED;
const perturbed = !perturbedEnv
  ? []
  : perturbedEnv === '1'
    ? PERTURBED_SETTLE_SCENES
    : filter(PERTURBED_SETTLE_SCENES, perturbedEnv);
const TIMEOUT = { timeout: 7_200_000 };

/** Vitest's bench mode swallows console output; write straight to stdout. */
const print = (title: string, rows: readonly Record<string, string | number | boolean>[]) =>
  process.stdout.write(`\n${title}\n${markdownTable(rows)}\n`);

function timed(scene: SettleScene, variant: SettleVariant): [SettleQuality, number] {
  const start = performance.now();
  const quality = measureSettleQuality(scene, variant);
  return [quality, (performance.now() - start) / 1000];
}

for (const scene of scenes) {
  test(`settle quality: ${scene.name}`, TIMEOUT, () => {
    const rows = variants.map((v) => {
      const [quality, wall] = timed(scene, v);
      return { ...settleQualityRow(quality), 'wall s': Number(wall.toPrecision(3)) };
    });
    print(`${scene.name} (${scene.kind})`, rows);
  });
}

const median = (xs: readonly number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const r3 = (x: number) => Number(x.toPrecision(3));

for (const group of ['perturbed basket-weave', 'perturbed arrowhead', 'perturbed x-wing']) {
  const members = perturbed.filter((s) => s.name.startsWith(group));
  if (members.length === 0) continue;
  test(`settle quality: ${group} (${members.length} layouts)`, TIMEOUT, () => {
    const rows = variants.map((v) => {
      const results = members.map((s) => measureSettleQuality(s, v));
      const armed = results.filter((q) => q.settled);
      const times = armed.map((q) => q.settleSeconds);
      /** A statistic over the armed layouts, or '—' when none armed. */
      const over = (xs: readonly number[], f: (xs: readonly number[]) => number) =>
        xs.length ? r3(f(xs)) : '—';
      const max = (xs: readonly number[]) => Math.max(...xs);
      const peaks = armed.map((q) => q.idlePeakSpeed);
      return {
        variant: v.name,
        armed: `${armed.length} of ${results.length}`,
        'settle s min': over(times, (xs) => Math.min(...xs)),
        'settle s median': over(times, median),
        'settle s max': over(times, max),
        // Armed, then moving faster than the rest speed again at play damping (#84's flapping).
        'moved again': peaks.filter((p) => p > IDLE_REST_SPEED).length,
        'idle peak cm/s max': over(peaks, max),
        'idle mean KE µJ median': over(
          armed.map((q) => q.idleMeanKineticEnergyMicroJ),
          median,
        ),
        'idle drift µm max': over(
          armed.map((q) => q.idleDriftMicrons),
          max,
        ),
      };
    });
    print(`${group} (${members.length} layouts)`, rows);
  });
}
