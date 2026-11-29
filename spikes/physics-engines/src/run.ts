// Runs every experiment for issue #5 and writes results/results.md.
// Usage: npm start            (full suite, several minutes)
//        npm start -- --quick (fewer, cheaper rows; for checking the harness)
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { gzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cannonEngine } from './engines/cannon.ts';
import { joltEngine } from './engines/jolt.ts';
import { rapierEngine } from './engines/rapier.ts';
import { femThreePointBend, initRapierFem } from './engines/rapier-fem.ts';
import type { Engine } from './engine.ts';
import { SCALES, type UnitScale } from './model.ts';
import {
  heldBendCreep,
  inclineCreep,
  jointStiffness,
  pile,
  release,
  restOnRollers,
  threePointBend,
  type RunConfig,
} from './scenarios.ts';

const quick = process.argv.includes('--quick');
const FRAME = 1 / 240;
const here = dirname(fileURLToPath(import.meta.url));

const rapier = rapierEngine({
  id: 'rapier',
  packageName: '@dimforge/rapier3d-compat',
  load: async () => (await import('@dimforge/rapier3d-compat')).default,
});
// Recommended Jolt settings: 20 velocity iterations (default 10). See the release table.
// Rapier with the heaviest tuning tried: 32 solver iterations (default 4) and contact
// natural frequency 10 kHz (default 30 Hz).
const rapierTuned = rapierEngine({
  id: 'rapier-tuned',
  packageName: '@dimforge/rapier3d-compat',
  load: async () => (await import('@dimforge/rapier3d-compat')).default,
  solverIterations: 32,
  contactNaturalFrequency: 1e4,
});
const jolt = joltEngine({ velocitySteps: 20 });
const joltDefaults = joltEngine();
const cannon = cannonEngine();
await Promise.all([
  rapier.init(),
  rapierTuned.init(),
  jolt.init(),
  joltDefaults.init(),
  cannon.init(),
  initRapierFem(),
]);

const out: string[] = [];
const log = (line = '') => {
  out.push(line);
  console.log(line);
};
const pct = (x: number) => (Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : 'n/a');
const mm = (x: number) => (Number.isFinite(x) ? (x * 1000).toFixed(3) : 'n/a');
const num = (x: number, digits = 0) => (Number.isFinite(x) ? x.toFixed(digits) : 'n/a');
const sci = (x: number) => (Number.isFinite(x) ? x.toExponential(1) : 'n/a');
const hz = (substeps: number) => `${Math.round(substeps / FRAME)}`;

function cfg(
  engine: Engine,
  substeps: number,
  segments: number,
  extra: Partial<RunConfig> = {},
): RunConfig {
  return { engine, scale: SCALES.cmKg, dt: FRAME, substeps, segments, ...extra };
}

function engineLabel(engine: Engine): string {
  if (engine === jolt) return 'Jolt';
  if (engine === joltDefaults) return 'Jolt, 10 velocity iterations';
  if (engine === rapierTuned) return 'Rapier, 32 iterations';
  return engine === rapier ? 'Rapier' : engine.id;
}

function table(header: string[], rows: string[][]) {
  log(`| ${header.join(' | ')} |`);
  log(`| ${header.map(() => '---').join(' | ')} |`);
  for (const r of rows) log(`| ${r.join(' | ')} |`);
  log();
}

log('# Engine spike results (issue #5)');
log();
log(
  `Generated ${new Date().toISOString()} on ${cpus()[0]?.model ?? 'unknown CPU'}, Node ${process.version}.`,
);
log('Standard stick (114 × 10 × 2 mm, birch, E = 12 GPa, EI = 0.080 N·m²), single-threaded WASM.');
log('Frame = 1/240 s; "substep Hz" = frame rate × substeps. Unit scale cm/kg unless noted.');
log('"Jolt" = 20 velocity iterations (Jolt default is 10); "bend inertia × 10" multiplies each');
log("segment's rotational inertia about the bending axis by 10.");
log(quick ? '\n**Quick run: reduced matrix.**\n' : '');

// --- 1. joint stiffness -----------------------------------------------------------------
log('## 1. One bending joint in isolation');
log();
log(
  'Static joint angle under a known moment divided by the exact angle M/k, k = EI/ℓ (ℓ = 12.7 mm).',
);
log('1.00 = the joint has exactly the requested stiffness; > 1 = softer; n/a = blew up.');
log();
{
  const subs = quick ? [4, 64] : [4, 16, 64, 256];
  const rows: string[][] = [];
  for (const [name, engine, extra] of [
    ['Rapier (revolute motor, ForceBased)', rapier, {}],
    ['Rapier, 32 iterations, contact 10 kHz', rapierTuned, {}],
    ['Jolt (hinge motor spring)', jolt, {}],
    ['Jolt, bend inertia × 10', jolt, { bendInertiaScale: 10 }],
    ['cannon-es (explicit torque spring)', cannon, {}],
  ] as const) {
    rows.push([
      name,
      ...subs.map((s) => num(jointStiffness(cfg(engine, s, 9, extra)).complianceRatio, 2)),
    ]);
  }
  table(['Engine', ...subs.map((s) => `${hz(s)} Hz`)], rows);
}

// --- 1b. resting contact ---------------------------------------------------------------
log('## 1b. Resting contact on the supports (no load)');
log();
log('A straight N=9 stick laid on the two 3 mm rollers under gravity alone for 1 s. "Sink" is');
log('how far it went into the rollers; anything over ~0.1 mm means contacts are not holding.');
log();
{
  const rows: string[][] = [];
  for (const [label, engine, extra] of [
    ['Jolt', jolt, { bendInertiaScale: 10 }],
    ['Rapier', rapier, {}],
    ['Rapier, 32 iterations, contact 10 kHz', rapierTuned, {}],
  ] as const) {
    for (const scale of [SCALES.si, SCALES.cmKg] as UnitScale[]) {
      for (const s of quick ? [16] : [4, 64]) {
        const r = restOnRollers(cfg(engine, s, 9, { scale, ...extra }));
        rows.push([
          label,
          scale.name,
          hz(s),
          r.stable ? 'yes' : '**no** (fell through)',
          mm(r.sink),
        ]);
      }
    }
  }
  table(['Engine', 'Units', 'Substep Hz', 'Stable', 'Sink (mm)'], rows);
}

// --- 2. three-point bend ----------------------------------------------------------------
log('## 2. Three-point bend (force-controlled)');
log();
log('Span 100 mm on two rollers, F = 10 N at mid-span, δ_theory = F·L³/(48·EI) = 2.604 mm.');
log('Residual KE = kinetic energy after 1.5 s divided by the work F·δ/2 (settling check).');
log();
{
  const rows: string[][] = [];
  const add = (label: string, c: RunConfig) => {
    const r = threePointBend(c);
    rows.push([
      label,
      String(c.segments),
      hz(c.substeps),
      c.scale.name,
      r.stable ? 'yes' : '**no**',
      mm(r.deflection),
      pct(r.relError),
      sci(r.residualKeRatio),
      num(r.wallMsPerSimSecond),
    ]);
  };
  const subs = quick ? [4, 64] : [4, 16, 64, 256];
  for (const n of quick ? [9] : [5, 9, 17]) for (const s of subs) add('Jolt', cfg(jolt, s, n));
  for (const n of quick ? [9] : [5, 7, 9, 17])
    for (const s of quick ? [16] : [4, 8, 16, 64])
      add('Jolt, bend inertia × 10', cfg(jolt, s, n, { bendInertiaScale: 10 }));
  if (!quick) {
    for (const scale of [30, 100])
      for (const s of [4, 8, 16])
        add(`Jolt, bend inertia × ${scale}`, cfg(jolt, s, 9, { bendInertiaScale: scale }));
  }
  for (const scale of [SCALES.si, SCALES.cmG] as UnitScale[])
    add('Jolt', cfg(jolt, 64, 9, { scale }));
  for (const s of quick ? [64] : [4, 64, 256]) add('Rapier', cfg(rapier, s, 9));
  for (const s of quick ? [64] : [4, 64, 256])
    add('Rapier, 32 iterations, contact 10 kHz', cfg(rapierTuned, s, 9));
  for (const s of quick ? [64] : [64, 256]) add('cannon-es', cfg(cannon, s, 9));
  table(
    [
      'Engine',
      'N',
      'Substep Hz',
      'Units',
      'Stable',
      'δ (mm)',
      'Error vs theory',
      'Residual KE',
      'Wall ms / sim s',
    ],
    rows,
  );
}

log('### Rapier FEM soft body (same load and supports)');
log();
{
  const rows: string[][] = [];
  for (const s of quick ? [4] : [4, 64]) {
    const r = femThreePointBend(
      { scale: SCALES.cmKg, dt: FRAME, substeps: s, resolution: [15, 3, 3] },
      10,
      quick ? 0.5 : 1,
    );
    rows.push([
      `${r.particles} particles (15×3×3)`,
      hz(s),
      r.stable ? 'yes' : '**no**',
      mm(r.deflection),
      pct(r.relError),
      num(r.wallMsPerSimSecond),
    ]);
  }
  table(['Mesh', 'Substep Hz', 'Stable', 'δ (mm)', 'Error vs theory', 'Wall ms / sim s'], rows);
}

// --- 3. release -------------------------------------------------------------------------
log('## 3. Release: bent stick held by three points, one support removed');
log();
log('Kinematic roller presses mid-span down 5 mm between two rollers (lower 0.4 s, hold 0.6 s),');
log('then the +x roller is removed and the stick is tracked for 0.5 s. Joint damping 5% of');
log('critical, restitution 0.3. Stored energy: model = Σ½kθ², theory = 24·EI·δ²/L³.');
log();
const determinism: string[][] = [];
{
  const rows: string[][] = [];
  const configs: [string, RunConfig][] = quick
    ? [['Jolt N=9, ×10 inertia', cfg(jolt, 16, 9, { bendInertiaScale: 10 })]]
    : [
        ['Jolt N=9', cfg(jolt, 64, 9)],
        [
          'Jolt N=9, ×10 inertia, default 10 velocity iterations',
          cfg(joltDefaults, 16, 9, { bendInertiaScale: 10 }),
        ],
        ['Jolt N=9, ×10 inertia', cfg(jolt, 16, 9, { bendInertiaScale: 10 })],
        ['Jolt N=7, ×10 inertia', cfg(jolt, 8, 7, { bendInertiaScale: 10 })],
        ['Jolt N=9, ×10 inertia', cfg(jolt, 64, 9, { bendInertiaScale: 10 })],
        ['Jolt N=17, ×10 inertia', cfg(jolt, 64, 17, { bendInertiaScale: 10 })],
      ];
  for (const [label, c] of configs) {
    const r = release(c);
    rows.push([
      label,
      hz(c.substeps),
      r.stable ? 'yes' : '**no**',
      mm(r.heldDeflection),
      num(r.storedModel * 1000, 2),
      num(r.storedTheory * 1000, 2),
      num(r.peakKe * 1000, 2),
      pct(r.peakKeRatio),
      num(r.peakCenterSpeed, 2),
      num(r.peakSpin, 0),
      mm(r.comRise),
      num(r.wallMsPerSimSecond),
    ]);
    const again = release(c);
    const same =
      r.finalState.length === again.finalState.length &&
      r.finalState.every((v, i) => Object.is(v, again.finalState[i]));
    determinism.push([label, hz(c.substeps), same ? 'bit-identical' : '**differs**']);
  }
  table(
    [
      'Config',
      'Substep Hz',
      'Stable',
      'Held δ (mm)',
      'Stored, model (mJ)',
      'Stored, theory (mJ)',
      'Peak KE (mJ)',
      'Peak KE / stored',
      'Peak speed (m/s)',
      'Peak spin (rad/s)',
      'COM rise (mm)',
      'Wall ms / sim s',
    ],
    rows,
  );
}

// --- 4. friction ------------------------------------------------------------------------
log('## 4. Static friction holds (no creep over 5 s)');
log();
log('Incline: straight stick resting on a 15° slope, μ = 0.4 (tan 15° = 0.27 < 0.4).');
log('Held bend: the 5 mm three-point bend above (μ = 0.4 at all three contacts), then an axial');
log(
  'pull equal to a fraction of the friction capacity μ·(P + P/2 + P/2), P = 48·EI·δ/L³ = 19.2 N.',
);
log('Below capacity the stick must not move; above it, it must slip. "Shift on load" is the');
log('elastic give in the first 0.5 s after the pull starts; "creep after" is the drift over the');
log('following window.');
log();
{
  const rows: string[][] = [];
  const window = quick ? 1 : 5;
  const incline: [string, RunConfig][] = [
    ['Jolt N=1 (rigid stick)', cfg(jolt, 16, 1)],
    ['Jolt N=9, ×10 inertia', cfg(jolt, 16, 9, { bendInertiaScale: 10 })],
  ];
  if (!quick) incline.push(['Jolt N=9', cfg(jolt, 64, 9)]);
  for (const [label, c] of incline) {
    const r = inclineCreep(c, 15, window);
    rows.push([
      label,
      hz(c.substeps),
      'incline 15°',
      '–',
      r.stable ? 'held' : '**unstable**',
      '–',
      mm(r.creep),
      `${window} s`,
    ]);
  }
  const held: [string, RunConfig][] = [
    ['Jolt N=9, ×10 inertia', cfg(jolt, 16, 9, { bendInertiaScale: 10 })],
  ];
  if (!quick) held.push(['Jolt N=9', cfg(jolt, 64, 9)]);
  for (const [label, c] of held) {
    for (const fraction of [0.5, 0.9, 1.1, 1.5]) {
      const r = heldBendCreep(c, fraction, window);
      rows.push([
        label,
        hz(c.substeps),
        'held bend',
        `${num(r.pull, 1)} N (${fraction}× capacity)`,
        r.slipped ? 'slipped' : 'held',
        mm(r.shift),
        mm(r.creep),
        `${window} s`,
      ]);
    }
  }
  table(
    [
      'Config',
      'Substep Hz',
      'Test',
      'Pull',
      'Result',
      'Shift on load (mm)',
      'Creep after (mm)',
      'Window',
    ],
    rows,
  );
}

// --- 5. performance ---------------------------------------------------------------------
log('## 5. Time per step: many sticks');
log();
log('Sticks in crossed layers of 5, dropped onto the ground and left to settle (1 s measured');
log('after 0.2 s warm-up). Bend inertia × 10, single-threaded WASM in Node. Rapier rows are');
log('cost only: its contacts do not hold these sticks (section 1b), so its piles are not valid.');
log();
{
  const rows: string[][] = [];
  const cases: [Engine, number, number, number][] = quick
    ? [[jolt, 10, 9, 16]]
    : [
        [jolt, 5, 9, 16],
        [jolt, 20, 9, 16],
        [jolt, 40, 9, 16],
        [jolt, 40, 7, 8],
        [joltDefaults, 20, 9, 16],
        [rapier, 5, 9, 16],
        [rapier, 20, 9, 16],
        [rapierTuned, 20, 9, 16],
      ];
  for (const [engine, sticks, n, s] of cases) {
    const r = pile(cfg(engine, s, n, { bendInertiaScale: 10 }), sticks, quick ? 0.25 : 1);
    rows.push([
      engineLabel(engine),
      String(sticks),
      String(n),
      String(r.bodies),
      hz(s),
      r.stable ? 'yes' : '**no**',
      num(r.wallMsPerSubstep, 3),
      num(r.wallMsPerSimSecond),
      num(1000 / r.wallMsPerSimSecond, 3),
    ]);
  }
  table(
    [
      'Engine',
      'Sticks',
      'N',
      'Bodies',
      'Substep Hz',
      'Stable',
      'Wall ms / substep',
      'Wall ms / sim s',
      'Real-time factor',
    ],
    rows,
  );
}

// --- 6. determinism ---------------------------------------------------------------------
log('## 6. Determinism');
log();
log('The release scenario run twice in fresh worlds in the same process; final segment');
log('positions and rotations compared bit for bit.');
log();
table(['Config', 'Substep Hz', 'Result'], determinism);

// --- 7. package size --------------------------------------------------------------------
log('## 7. Package size');
log();
{
  const pkgRoot = (name: string) => join(here, '..', 'node_modules', name);
  const files: [string, string, string][] = [
    ['@dimforge/rapier3d-compat', 'dist/rapier.mjs', 'JS with inlined WASM'],
    ['jolt-physics', 'dist/jolt-physics.wasm-compat.js', 'JS with inlined WASM (default export)'],
    ['jolt-physics', 'dist/jolt-physics.wasm.js', 'JS loader'],
    ['jolt-physics', 'dist/jolt-physics.wasm.wasm', 'separate WASM'],
    ['cannon-es', 'dist/cannon-es.js', 'pure JS'],
  ];
  const rows = files.map(([pkg, file, kind]) => {
    const path = join(pkgRoot(pkg), file);
    const version = JSON.parse(readFileSync(join(pkgRoot(pkg), 'package.json'), 'utf8'))
      .version as string;
    return [
      `${pkg}@${version}`,
      file,
      kind,
      num(statSync(path).size / 1024),
      num(gzipSync(readFileSync(path)).length / 1024),
    ];
  });
  table(['Package', 'File', 'Kind', 'Raw (KiB)', 'gzip (KiB)'], rows);
}

mkdirSync(join(here, '..', 'results'), { recursive: true });
const file = join(here, '..', 'results', quick ? 'results-quick.md' : 'results.md');
writeFileSync(file, out.join('\n'));
console.log(`\nWrote ${file}`);
