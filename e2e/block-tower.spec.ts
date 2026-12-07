import { expect, test, type Page } from '@playwright/test';
import { waitForSim, waitForSynced } from './support/sim';

// The block tower game (#176). Assertions read simulation state through `window.__stickPhysics`
// and the visible status line, never canvas pixels (see the `physics-testing` skill).

// 54 blocks run at about half real time headless on a fast core; CI may be several times slower.
const PULL_TIMEOUT_MS = 60_000;

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto('./');
  await waitForSim(page);
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const bodyNames = (page: Page) =>
  page.evaluate(() => window.__stickPhysics!.sim!.bodies.map((b) => b.name));

test('the block tower stands 54 blocks high and counts a block poked off the top', async ({
  page,
}) => {
  test.setTimeout(PULL_TIMEOUT_MS + 30_000);
  await page
    .getByRole('combobox', { name: 'Scene' })
    .selectOption({ label: 'Block tower game (54 blocks)' });
  await expect.poll(async () => (await bodyNames(page)).length).toBe(54);

  const names = await bodyNames(page);
  expect(names[0]).toBe('level-1/block-1/segment-0');
  expect(names.at(-1)).toBe('level-18/block-3/segment-0');

  const status = page.getByRole('status').filter({ hasText: 'pulled' });
  await expect(status).toHaveText('0 blocks pulled. The tower is standing.');

  // The top level lies along z: poke its middle block off along +z (the hook pokes the block's
  // centre with the slider's impulse), poke after poke as a player would, until it is out.
  await expect
    .poll(
      async () => {
        await page.evaluate(() =>
          window.__stickPhysics!.triggers!.poke('level-18/block-2', 0, { x: 0, y: 0, z: 1 }),
        );
        await waitForSynced(page);
        return status.textContent();
      },
      { timeout: PULL_TIMEOUT_MS, intervals: [1_000] },
    )
    .toBe('1 block pulled. The tower is standing.');

  // Reset simulation rebuilds the tower and starts the count again.
  await page.getByRole('button', { name: 'Reset simulation' }).click();
  await expect(status).toHaveText('0 blocks pulled. The tower is standing.');
});
