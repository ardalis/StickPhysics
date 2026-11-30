import { expect, test, type Page } from '@playwright/test';
import { waitForSim } from './support/sim';

// Wide-screen panel layout (#115): the scene settings panel (top left) stops above the simulation
// controls (bottom left) however tall those are, and scrolls instead of hiding its last controls
// behind them. Phones show one panel at a time in a drawer (e2e/mobile.spec.ts).

/** The gap style.css keeps between the two panels, px (0.5rem). */
const PANEL_GAP_PX = 8;

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const settings = (page: Page) => page.getByRole('region', { name: 'Scene settings' });
const sim = (page: Page) => page.getByRole('region', { name: 'Simulation controls' });

/** How far the settings panel's bottom edge is above the simulation panel's top edge, px. */
async function gapAbove(page: Page): Promise<number> {
  const top = await settings(page).boundingBox();
  const bottom = await sim(page).boundingBox();
  if (!top || !bottom) throw new Error('a panel is not rendered');
  return bottom.y - (top.y + top.height);
}

for (const size of [
  { width: 1280, height: 720 },
  { width: 1024, height: 600 },
]) {
  test(`at ${size.width}×${size.height} the settings panel stops above the simulation controls`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await page.goto('./');
    await waitForSim(page);

    await expect.poll(() => gapAbove(page)).toBeGreaterThanOrEqual(PANEL_GAP_PX - 1);

    // The settings panel's last controls are reached by scrolling it, and are then clickable:
    // nothing covers them.
    const resetView = page.getByRole('button', { name: 'Reset view' });
    await resetView.scrollIntoViewIfNeeded();
    await resetView.click({ trial: true });
    const gravity = page.getByRole('spinbutton', { name: /Gravity/ });
    await gravity.scrollIntoViewIfNeeded();
    await gravity.click({ trial: true });
    const simBox = (await sim(page).boundingBox())!;
    const gravityBox = (await gravity.boundingBox())!;
    expect(gravityBox.y + gravityBox.height).toBeLessThanOrEqual(simBox.y);
  });
}

test('the settings panel shrinks when the replay controls make the simulation panel taller', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('./');
  await waitForSim(page);
  const before = (await sim(page).boundingBox())!.height;

  const replay = page.getByRole('button', { name: 'Replay last 10 s' });
  await expect(replay).toHaveAttribute('aria-disabled', 'false', { timeout: 30_000 });
  await replay.click();
  await expect.poll(() => page.evaluate(() => window.__stickPhysics!.replay!.active)).toBe(true);

  await expect.poll(async () => (await sim(page).boundingBox())!.height).toBeGreaterThan(before);
  await expect.poll(() => gapAbove(page)).toBeGreaterThanOrEqual(PANEL_GAP_PX - 1);
});
