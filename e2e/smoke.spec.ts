import { expect, test } from '@playwright/test';

test('app loads and shows the simulation canvas', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto('./');

  await expect(page).toHaveTitle('StickPhysics');
  const canvas = page.getByRole('img', { name: '3D stick bomb simulation view' });
  await expect(canvas).toBeVisible();
  expect(errors).toEqual([]);
});
