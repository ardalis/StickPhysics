// Regenerates src/sim/settled-states.data.ts (#131, ADR 007): settles the built-in woven bombs
// headless and stores their armed states. Run it (`npm run bake:settled`) whenever
// `settled-states.test.ts` reports that a shipped state no longer matches a fresh settle.
import { spawnSync } from 'node:child_process';

const run = (command, env = {}) => {
  const result = spawnSync(command, {
    shell: true,
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
};

run('npx vitest run src/worker/bake-settled-states.test.ts', { BAKE_SETTLED_STATES: '1' });
run('npx prettier --write src/sim/settled-states.data.ts');
