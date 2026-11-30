import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { FullConfig } from '@playwright/test';

// Fails the run when the server under test is not serving this checkout's build (#45).
// Playwright starts the `webServer` before global setup, so the page is up by now.

/** Matches vite.config.ts, which stamps each production build with a random id. */
const BUILD_ID = /<meta\s+name="stickphysics-build"\s+content="([^"]+)"/;

const DIST_INDEX = fileURLToPath(new URL('../../dist/index.html', import.meta.url));

export default async function globalSetup(config: FullConfig): Promise<void> {
  const baseURL = config.projects[0]?.use.baseURL;
  if (!baseURL) throw new Error('playwright.config.ts must set use.baseURL.');

  const local = BUILD_ID.exec(await readFile(DIST_INDEX, 'utf8'))?.[1];
  if (!local) {
    throw new Error(`${DIST_INDEX} has no build-id meta tag; rebuild with \`npm run build\`.`);
  }

  const response = await fetch(baseURL);
  if (!response.ok) throw new Error(`${baseURL} answered ${response.status}.`);
  const served = BUILD_ID.exec(await response.text())?.[1];

  if (served !== local) {
    throw new Error(
      `The server at ${baseURL} is not serving this checkout's build: it reports build id ` +
        `'${served ?? 'none'}', but ${DIST_INDEX} has '${local}'. Another worktree's server, ` +
        'or a stale build, is probably on that port. Unset E2E_REUSE_SERVER, or rebuild and ' +
        'restart the preview server on E2E_PORT.',
    );
  }
}
