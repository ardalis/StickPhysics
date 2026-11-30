import { expect, test } from '@playwright/test';
import { waitForSim } from './support/sim';

// Stability feedback (#13): with the debug overlay shown, the app tracks equilibrium and the
// contacts' friction use. Kept to one short test: the physics is heavy on CI. Assertions read the
// overlay text and `window.__stickPhysics` (see the `physics-testing` skill), never pixels.

test('the debug overlay shows when the scene has settled and how close contacts are to slipping', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('./');
  await waitForSim(page);

  // Stability is tracked only while the overlay shows it.
  expect(await page.evaluate(() => window.__stickPhysics!.sim!.stability)).toBeUndefined();
  await page.getByRole('checkbox', { name: 'Show debug overlay' }).check();
  const overlay = page.getByRole('region', { name: 'Debug overlay' });
  const stat = (id: string) => overlay.locator(`[data-stat="${id}"]`);

  // The dropped stick lands, comes to rest on the ground, and the overlay says so.
  await expect(stat('settled')).toHaveText(/^yes \(\d+\.\d s\)$/, { timeout: 20_000 });
  await expect(stat('friction')).toHaveText(/^max \d\.\d{2}/);
  const stability = await page.evaluate(() => window.__stickPhysics!.sim!.stability!);
  expect(stability.settled).toBe(true);
  expect(stability.loadedContacts).toBeGreaterThan(0);
  // Inside the friction cone. A dropped stick lands slightly bent and friction holds that
  // residual bend, so some of its ground contacts sit right at the limit (≈ 1) without moving.
  expect(stability.maxFrictionUtilization).toBeLessThanOrEqual(1.01);
  // Per-stick stored energy: the demo's one stick, at rest.
  const sticks = await page.evaluate(() => window.__stickPhysics!.sim!.sticks);
  expect(sticks).toHaveLength(1);
  expect(sticks[0]!.elasticEnergy).toBeGreaterThanOrEqual(0);
  expect(sticks[0]!.maxStressRatio).toBeLessThan(1);
  expect(errors).toEqual([]);
});
