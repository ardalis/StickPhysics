import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { FullConfig } from '@playwright/test';

// Fails the run when the server under test is not serving this checkout's build (#45).
// Playwright starts the `webServer` and waits for its URL before global setup runs.

/** Matches vite.config.ts, which stamps each production build with a random id. */
const BUILD_ID = /<meta\s+name="stickphysics-build"\s+content="([^"]+)"/;

const DIST_INDEX = fileURLToPath(new URL('../../dist/index.html', import.meta.url));

/** How long to wait for the served page; locally there is no global timeout to stop a hang. */
const FETCH_TIMEOUT_MS = 10_000;

export default async function globalSetup(config: FullConfig): Promise<void> {
  const baseURL = config.projects[0]?.use.baseURL;
  if (!baseURL) throw new Error('playwright.config.ts must set use.baseURL.');
  const reusing = process.env.E2E_REUSE_SERVER === '1';
  const otherServer = reusing
    ? 'Rebuild and restart the preview server on E2E_PORT, or unset E2E_REUSE_SERVER.'
    : 'Another process took the port while this run was building; run the tests again.';

  let localHtml: string;
  try {
    localHtml = await readFile(DIST_INDEX, 'utf8');
  } catch (error) {
    throw new Error(
      `Cannot read ${DIST_INDEX}, so the served build cannot be checked. ${otherServer}`,
      { cause: error },
    );
  }
  const local = BUILD_ID.exec(localHtml)?.[1];
  if (!local) {
    throw new Error(`${DIST_INDEX} has no build-id meta tag; rebuild with \`npm run build\`.`);
  }

  const response = await fetch(baseURL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${baseURL} answered ${response.status}.`);
  const served = BUILD_ID.exec(await response.text())?.[1];

  if (served !== local) {
    throw new Error(
      `The server at ${baseURL} is not serving this checkout's build: it reports build id ` +
        `'${served ?? 'none'}', but ${DIST_INDEX} has '${local}'. ${otherServer}`,
    );
  }
}
