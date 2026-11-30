import { rm } from 'node:fs/promises';
import { isRunDir, runDistDir } from './dist-dir';

// Deletes the build this run made in `.e2e-dist/` (#53). Runs after the tests and before
// Playwright stops the preview server, which only reads files on request. `dist/` (CI, or a
// reused `npm run preview`) is never touched.
export default async function globalTeardown(): Promise<void> {
  const dir = runDistDir();
  if (!isRunDir(dir)) return;
  try {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  } catch (error) {
    // A locked file (antivirus, an indexer) must not fail a green run; the next run prunes it.
    console.warn(`Could not delete ${dir}; the next e2e run will.`, error);
  }
}
