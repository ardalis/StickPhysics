import { expect, test } from '@playwright/test';
import { waitForEngine } from './support/sim';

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
  await waitForEngine(page);
  expect(errors).toEqual([]);
});

test('wide screens keep the corner panels and show no phone chrome (#111)', async ({ page }) => {
  await page.goto('./');
  await expect(page.getByRole('region', { name: 'Scene settings' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Simulation controls' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Stick', exact: true })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Quick controls' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Close controls' })).toBeHidden();
  // Opposite corners, as before the drawer existed.
  const settings = (await page.locator('#settings-panel').boundingBox())!;
  const stick = (await page.locator('#stick-panel').boundingBox())!;
  expect(settings.x).toBeLessThan(40);
  expect(stick.x + stick.width).toBeGreaterThan(page.viewportSize()!.width - 40);
});
