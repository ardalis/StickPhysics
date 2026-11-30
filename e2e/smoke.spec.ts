import { expect, test } from '@playwright/test';

test('app loads and shows the simulation canvas', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto('./');

  await expect(page).toHaveTitle('StickPhysics');
  const canvas = page.getByRole('application', { name: '3D stick bomb simulation view' });
  await expect(canvas).toBeVisible();
  expect(errors).toEqual([]);
});

test('loads the Jolt physics WASM from under the /StickPhysics/ base', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  const wasmResponse = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith('.wasm'),
  );

  await page.goto('./');

  const response = await wasmResponse;
  expect(new URL(response.url()).pathname).toMatch(/^\/StickPhysics\/assets\/.+\.wasm$/);
  expect(response.status()).toBe(200);
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics?.physics), { timeout: 15_000 })
    .toBe('ready');
  expect(errors).toEqual([]);
});
