import { expect, test } from '@playwright/test';
import { waitForSim } from './support/sim';

// Stick bomb presets (#14): a preset in the Scene dropdown loads already settled and tensioned,
// Reset keeps it settled, and Edit in builder loads its woven description into the builder.
// One lean test (the physics is heavy on CI); the hold itself is proven headless in
// `src/sim/bomb-presets.test.ts`. Assertions read `window.__stickPhysics`, never pixels.

test('the basket weave preset loads settled, survives Reset, and opens in the builder', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('./');
  await waitForSim(page);

  const pause = page.getByRole('button', { name: 'Pause' });
  await pause.click();
  await page.getByRole('combobox', { name: 'Scene' }).selectOption({
    label: 'Stick bomb: basket weave (6 sticks)',
  });
  // It settles while it is built: a few seconds of stepping, with "Settling the bomb…" shown.
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.sim?.preset), { timeout: 30_000 })
    .toBe('basket-weave');
  await expect(page.locator('#bomb-status')).toBeEmpty();

  // Settled at load: six bent sticks storing ≈ 118 mJ (≈ 20 mJ each) in all, below rupture.
  const sticks = () => page.evaluate(() => window.__stickPhysics!.sim!.sticks);
  const loaded = await sticks();
  expect(loaded).toHaveLength(6);
  const total = (list: typeof loaded) => list.reduce((sum, s) => sum + s.elasticEnergy, 0);
  // Sim energy units are 1e-4 J: 0.1 J = 1000.
  expect(total(loaded)).toBeGreaterThan(1000);
  for (const s of loaded) expect(s.maxStressRatio).toBeLessThan(0.8);
  const loadTime = await page.evaluate(() => window.__stickPhysics!.sim!.time);
  expect(loadTime).toBeGreaterThan(0.5);

  // Play a little, then Reset: back to the settled bomb (the scene's initial state).
  await page.getByRole('button', { name: 'Play' }).click();
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.sim!.time))
    .toBeGreaterThan(loadTime + 0.05);
  await page.getByRole('button', { name: 'Pause' }).click();
  await page.getByRole('button', { name: 'Reset simulation' }).click();
  expect(await page.evaluate(() => window.__stickPhysics!.sim!.time)).toBeCloseTo(loadTime, 6);
  const reset = await sticks();
  expect(Math.abs(total(reset) - total(loaded)) / total(loaded)).toBeLessThan(0.001);

  // Edit in builder: the builder gets the weave's six held sticks, ready to Settle.
  await page.getByRole('button', { name: 'Edit in builder' }).click();
  await expect(page.getByRole('combobox', { name: 'Scene' })).toHaveValue('builder');
  await expect.poll(() => page.evaluate(() => window.__stickPhysics!.sim?.preset)).toBe('builder');
  const builder = await page.evaluate(() => window.__stickPhysics!.builder!);
  expect(builder.sticks).toHaveLength(6);
  expect(builder.sticks.every((s) => s.held)).toBe(true);
  expect(builder.phase).toBe('building');
  await expect(page.getByRole('button', { name: 'Settle' })).toBeEnabled();
  expect(errors).toEqual([]);
});
