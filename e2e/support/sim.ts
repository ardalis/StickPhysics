import { errors, type Page } from '@playwright/test';

// The one place e2e specs wait for the physics engine and the simulation to start (#39).

/**
 * How long `waitForEngine` waits after the page loads. On an unloaded machine the engine is
 * ready in about 0.5 s (about 1.5 s at the local worker cap). Going past 15 s means the machine
 * is CPU-starved, not that the engine is slow, so this timeout is not raised to cover it (see
 * `playwright.config.ts` and docs/plans/2026-11-29-issue-039-e2e-worker-timeouts.md).
 */
export const ENGINE_READY_TIMEOUT_MS = 15_000;

/**
 * Polls on a timer rather than `requestAnimationFrame`. Under CPU load, frames are what get
 * starved.
 */
const POLL_MS = 100;

/**
 * Waits until `window.__stickPhysics.physics` is `'ready'`. Fails at once if the engine reports
 * `'error'`. On timeout, the error message says what status the page showed and what usually
 * causes the timeout.
 */
export async function waitForEngine(page: Page, timeout = ENGINE_READY_TIMEOUT_MS): Promise<void> {
  let status: string;
  try {
    status = await page
      .waitForFunction(
        () => {
          const s = window.__stickPhysics?.physics;
          return s === 'ready' || s === 'error' ? s : undefined;
        },
        undefined,
        { timeout, polling: POLL_MS },
      )
      .then(async (handle) => {
        const value = (await handle.jsonValue()) as string;
        await handle.dispose();
        return value;
      });
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error;
    const seen = await page
      .evaluate(() => window.__stickPhysics?.physics ?? 'no test hook')
      .catch(() => 'unknown (the page did not respond)');
    // Still loading is the CPU starvation of #39; anything else is a different failure.
    const hint =
      seen === 'loading'
        ? ' Each Playwright worker renders WebGL in software, which uses about 2 CPU cores while ' +
          'its scene plays, so too many workers or other CPU load starve the Jolt WASM compile. ' +
          'Try fewer workers (--workers=N; see playwright.config.ts).'
        : '';
    throw new Error(
      `The physics engine was not ready within ${timeout / 1000} s ` +
        `(window.__stickPhysics.physics was '${seen}' afterwards).${hint}`,
      { cause: error },
    );
  }
  if (status === 'error') {
    throw new Error(
      "The physics engine failed to start (window.__stickPhysics.physics is 'error'); " +
        "the page's console errors say why.",
    );
  }
}

/** How long `waitForSim` waits for the scene once the engine is ready (it is built at once). */
const SIM_TIMEOUT_MS = 5_000;

/** Waits for the engine, then for the running simulation (`window.__stickPhysics.sim`). */
export async function waitForSim(page: Page): Promise<void> {
  await waitForEngine(page);
  try {
    const handle = await page.waitForFunction(
      () => window.__stickPhysics?.sim !== undefined,
      undefined,
      { timeout: SIM_TIMEOUT_MS, polling: POLL_MS },
    );
    await handle.dispose();
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error;
    throw new Error(
      `The physics engine is ready but window.__stickPhysics.sim did not appear within ` +
        `${SIM_TIMEOUT_MS / 1000} s, so the scene was not built.`,
      { cause: error },
    );
  }
}

/**
 * Waits until the page's mirror of the physics worker (ADR 006) reflects every command sent so
 * far (`window.__stickPhysics.sim.synced`). Since #106 a click's effect on values the page cannot
 * predict (positions, energies) arrives one worker message later; read those after this.
 */
export async function waitForSynced(page: Page): Promise<void> {
  const handle = await page.waitForFunction(
    () => window.__stickPhysics?.sim?.synced === true,
    undefined,
    { polling: POLL_MS },
  );
  await handle.dispose();
}
