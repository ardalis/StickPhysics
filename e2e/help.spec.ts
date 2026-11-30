import { expect, test, type Page } from '@playwright/test';
import { STARTING_POINTS, modeHint } from '../src/ui/first-visit';
import { waitForSim } from './support/sim';

// First-time help (#112). playwright.config.ts presets the "welcome seen" flag for every other
// spec; these start as a first-time visitor with empty storage.
test.use({ storageState: { cookies: [], origins: [] } });

let errors: string[] = [];

test.beforeEach(({ page }) => {
  errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const welcome = (page: Page) => page.getByRole('dialog', { name: 'Welcome to StickPhysics' });
const helpButton = (page: Page) => page.getByRole('button', { name: 'Help', exact: true });

test('a first visit shows the welcome; closing it is remembered across reloads', async ({
  page,
}) => {
  await page.goto('./');
  const dialog = welcome(page);
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('aria-modal', 'true');
  for (const point of STARTING_POINTS) {
    await expect(dialog.getByRole('button', { name: point.label, exact: true })).toBeVisible();
  }
  // Focus starts inside the dialog.
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.closest('dialog') !== null))
    .toBe(true);

  await dialog.getByRole('button', { name: 'Close help' }).click();
  await expect(dialog).toBeHidden();

  await page.reload();
  await waitForSim(page);
  await expect(welcome(page)).toBeHidden();
});

test('Escape and a click outside close it; Help reopens it and gets focus back', async ({
  page,
}) => {
  await page.goto('./');
  const dialog = welcome(page);
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await helpButton(page).click();
  await expect(dialog).toBeVisible();
  // Every how-to is there.
  for (const title of ['Press points', 'Building a bomb', 'Setting it off', 'Moving around']) {
    await expect(dialog.getByText(title, { exact: true })).toBeVisible();
  }
  // The backdrop is the dialog element outside its content: click near the page's corner.
  await page.mouse.click(5, 5);
  await expect(dialog).toBeHidden();
  await expect(helpButton(page)).toBeFocused();
});

test('Tab stays inside the dialog and its keys do not reach the shortcuts', async ({ page }) => {
  await page.goto('./');
  await waitForSim(page);
  const dialog = welcome(page);
  await expect(dialog).toBeVisible();
  const playing = () => page.evaluate(() => window.__stickPhysics!.sim!.playing);
  const wasPlaying = await playing();
  // "K" toggles play/pause on the page; not from inside the dialog.
  await page.keyboard.press('k');
  expect(await playing()).toBe(wasPlaying);

  for (let i = 0; i < 15; i++) {
    await page.keyboard.press('Tab');
    expect(
      await page.evaluate(() => document.activeElement?.closest('#help-dialog') !== null),
    ).toBe(true);
  }
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('Shift+Tab');
    expect(
      await page.evaluate(() => document.activeElement?.closest('#help-dialog') !== null),
    ).toBe(true);
  }
});

for (const point of STARTING_POINTS) {
  test(`"${point.label}" opens the ${point.preset} scene`, async ({ page }) => {
    await page.goto('./');
    await waitForSim(page);
    await welcome(page).getByRole('button', { name: point.label, exact: true }).click();
    await expect(welcome(page)).toBeHidden();
    await expect
      .poll(() => page.evaluate(() => window.__stickPhysics!.sim!.preset))
      .toBe(point.preset);
    await expect(page.getByRole('combobox', { name: 'Scene' })).toHaveValue(point.preset);
    await expect(page.locator('#scene-hint')).toHaveText(modeHint(point.preset));
  });
}

test('a starting point chosen before the engine is ready is the first scene built', async ({
  page,
}) => {
  // Hold the physics engine's WASM back until the starting point has been chosen.
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let held = false;
  await page.route('**/*.wasm', async (route) => {
    held = true;
    await released;
    await route.continue();
  });
  await page.goto('./');
  await welcome(page).getByRole('button', { name: 'Explode a stick bomb', exact: true }).click();
  expect(await page.evaluate(() => window.__stickPhysics?.physics)).not.toBe('ready');
  release();
  await waitForSim(page);
  expect(held, 'the WASM request was held back').toBe(true);
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.sim!.preset))
    .toBe('basket-weave');
});

test('a share link does not open the welcome', async ({ page }) => {
  // Not a valid scene; the page reports that, but the welcome stays closed either way.
  await page.goto('./#scene=not-a-real-scene');
  await waitForSim(page);
  await expect(welcome(page)).toBeHidden();
  await expect(helpButton(page)).toBeVisible();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true });

  test('the dialog fits the screen, scrolls inside and has a 44 px close target', async ({
    page,
  }) => {
    await page.goto('./');
    const dialog = welcome(page);
    await expect(dialog).toBeVisible();
    const box = (await dialog.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(375);
    expect(box.y + box.height).toBeLessThanOrEqual(667);

    const close = dialog.getByRole('button', { name: 'Close help' });
    const closeBox = (await close.boundingBox())!;
    expect(closeBox.width).toBeGreaterThanOrEqual(44);
    expect(closeBox.height).toBeGreaterThanOrEqual(44);

    // Open every how-to so the content is taller than the screen, then scroll to the end.
    for (const summary of await dialog.locator('summary').all()) await summary.click();
    const done = dialog.getByRole('button', { name: 'Start exploring' });
    await done.scrollIntoViewIfNeeded();
    await expect(done).toBeInViewport();
    expect(
      await dialog.locator('.help-body').evaluate((el) => el.scrollTop > 0),
      'the dialog body scrolls',
    ).toBe(true);
    await done.tap();
    await expect(dialog).toBeHidden();

    const help = (await helpButton(page).boundingBox())!;
    expect(help.width).toBeGreaterThanOrEqual(44);
    expect(help.height).toBeGreaterThanOrEqual(44);
  });
});
