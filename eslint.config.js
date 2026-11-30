// @ts-check
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/', 'coverage/', 'test-results/', 'playwright-report/', '.e2e-dist/'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts'],
    ignores: ['src/sim/**'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['*.config.{js,ts}', 'e2e/**/*.ts', 'scripts/**/*.mjs'],
    languageOptions: { globals: globals.node },
  },
  {
    // Throwaway engine experiments (issue #5). Run by Node directly; not part of the app build.
    files: ['spikes/**/*.ts'],
    languageOptions: { globals: globals.node },
  },
  {
    // The simulation must stay headless so Vitest can run it without a DOM or renderer.
    // Rendering reads simulation state; the simulation never imports rendering code.
    // No browser globals here; tsconfig.sim.json also type-checks this folder without DOM types.
    files: ['src/sim/**/*.ts'],
    languageOptions: { globals: globals.es2021 },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['three', 'three/*'],
              message: 'src/sim must stay headless: do not import Three.js here.',
            },
            {
              group: ['**/render', '**/render/*', '../main', '**/main'],
              message: 'src/sim must not depend on rendering or app bootstrap code.',
            },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'window', message: 'src/sim must stay headless (no DOM).' },
        { name: 'document', message: 'src/sim must stay headless (no DOM).' },
        {
          name: 'requestAnimationFrame',
          message: 'Step the simulation with a fixed timestep, not the frame clock.',
        },
      ],
    },
  },
  prettier,
);
