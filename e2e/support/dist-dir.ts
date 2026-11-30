import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Where each local e2e run builds and serves its own copy of the app (#53). Gitignored.

// Each run's directory is `<port>-<pid>`, the pid being the Playwright runner's.

/** Relative to the repository root, as playwright.config.ts passes it to `vite --outDir`. */
export const E2E_DIST_ROOT = '.e2e-dist';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** Absolute path of the `.e2e-dist` folder. */
export const E2E_DIST_ROOT_PATH = resolve(REPO_ROOT, E2E_DIST_ROOT);

/** Absolute path of the directory this run built and serves (`E2E_DIST_DIR`). */
export function runDistDir(): string {
  const dir = process.env.E2E_DIST_DIR;
  if (!dir) throw new Error('E2E_DIST_DIR is not set; playwright.config.ts sets it.');
  return resolve(REPO_ROOT, dir);
}

/** True when `dir` is a run directory directly inside `.e2e-dist`, and so safe to delete. */
export function isRunDir(dir: string): boolean {
  return dirname(resolve(dir)) === E2E_DIST_ROOT_PATH;
}

/** The runner pid in a run directory's `<port>-<pid>` name, or undefined if it has another name. */
export function runDirPid(dir: string): number | undefined {
  const match = /^\d+-(\d+)$/.exec(basename(dir));
  return match ? Number(match[1]) : undefined;
}
