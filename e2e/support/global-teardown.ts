import { rm } from 'node:fs/promises';
import { isRunDir, runDistDir } from './dist-dir';

// Deletes the build this run made in `.e2e-dist/` (#53). Runs after the tests and before
// Playwright stops the preview server, which only reads files on request. `dist/` (CI, or a
// reused `npm run preview`) is never touched.
export default async function globalTeardown(): Promise<void> {
  const dir = runDistDir();
  if (!isRunDir(dir)) return;
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
}
