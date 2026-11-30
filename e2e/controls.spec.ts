import { expect, test, type Page } from '@playwright/test';

// Simulation controls (#11). Assertions read sim state through `window.__stickPhysics` (sim
// units: cm, s) or visible UI, never canvas pixels (see the `physics-testing` skill).

const FRAME_DT = 1 / 240;

const sim = (page: Page) =>
  page.evaluate(() => {
    const s = window.__stickPhysics!.sim!;
    const box = s.bodies[0]!;
    return {
      time: s.time,
      frameCount: s.frameCount,
      playing: s.playing,
      timeScale: s.timeScale,
      simSpeed: s.simSpeed,
      savedTime: s.savedTime,
      position: box.position,
      spawnPosition: box.spawnPosition,
    };
  });

/** Waits long enough for several display frames, so a running sim would visibly advance. */
const afewFrames = (page: Page) => page.waitForTimeout(300);

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto('./');
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics?.physics), { timeout: 15_000 })
    .toBe('ready');
  await expect(page.getByRole('button', { name: 'Pause' })).toBeEnabled();
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

test('pause stops the simulation, Step advances one frame, Play resumes', async ({ page }) => {
  const step = page.getByRole('button', { name: 'Step' });
  await expect(step).toBeDisabled(); // only while paused
  await expect.poll(async () => (await sim(page)).frameCount).toBeGreaterThan(0);

  await page.getByRole('button', { name: 'Pause' }).click();
  await expect(page.getByRole('button', { name: 'Play' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: /^Paused at/ })).toBeAttached();
  const paused = await sim(page);
  expect(paused.playing).toBe(false);
  await afewFrames(page);
  expect((await sim(page)).frameCount).toBe(paused.frameCount);

  await expect(step).toBeEnabled();
  await step.click();
  await step.click();
  const stepped = await sim(page);
  expect(stepped.frameCount).toBe(paused.frameCount + 2);
  expect(stepped.time).toBeCloseTo(paused.time + 2 * FRAME_DT, 9);

  await page.getByRole('button', { name: 'Play' }).click();
  await expect(step).toBeDisabled();
  await expect.poll(async () => (await sim(page)).frameCount).toBeGreaterThan(stepped.frameCount);
});

test('the time-scale slider sets slow motion', async ({ page }) => {
  const slider = page.getByRole('slider', { name: 'Time scale' });
  await expect(slider).toHaveValue('1');
  await expect(page.locator('#time-scale-value')).toHaveText('1.00×');

  await slider.focus();
  await page.keyboard.press('ArrowLeft');
  await expect.poll(async () => (await sim(page)).timeScale).toBeCloseTo(0.95, 9);

  await slider.fill('0.25');
  await expect.poll(async () => (await sim(page)).timeScale).toBeCloseTo(0.25, 9);
  await expect(page.locator('#time-scale-value')).toHaveText('0.25×');
  await expect(slider).toHaveAttribute('aria-valuetext', '0.25× speed');
  // The measured speed follows (one box keeps up with real time even on slow CI machines).
  await expect.poll(async () => (await sim(page)).simSpeed, { timeout: 10_000 }).toBeLessThan(0.3);
  expect((await sim(page)).simSpeed).toBeGreaterThan(0.15);

  await slider.fill('0.05');
  await expect.poll(async () => (await sim(page)).timeScale).toBeCloseTo(0.05, 9);
});

test('Reset returns to the initial state, or to a saved one', async ({ page }) => {
  // Let the box fall and land.
  await expect.poll(async () => (await sim(page)).time, { timeout: 10_000 }).toBeGreaterThan(0.5);

  const reset = page.getByRole('button', { name: 'Reset simulation' });
  await page.getByRole('button', { name: 'Pause' }).click();
  await reset.click();
  const initial = await sim(page);
  expect(initial.frameCount).toBe(0);
  expect(initial.position).toEqual(initial.spawnPosition);
  expect(initial.playing).toBe(false); // reset keeps play/pause

  // Step to a known frame, save, run on, and reset back to it.
  for (let i = 0; i < 12; i++) await page.getByRole('button', { name: 'Step' }).click();
  await page.getByRole('button', { name: 'Save state' }).click();
  const saved = await sim(page);
  expect(saved.frameCount).toBe(12);
  expect(saved.savedTime).toBeCloseTo(12 * FRAME_DT, 9);

  await page.getByRole('button', { name: 'Play' }).click();
  await expect.poll(async () => (await sim(page)).frameCount).toBeGreaterThan(40);
  await page.getByRole('button', { name: 'Pause' }).click();
  await reset.click();
  const restored = await sim(page);
  expect(restored.frameCount).toBe(12);
  expect(restored.position).toEqual(saved.position);
  await expect(
    page.getByRole('status').filter({ hasText: /^Reset to saved state/ }),
  ).toBeAttached();
});

test('keyboard shortcuts drive the controls, but not while typing', async ({ page }) => {
  await page.locator('body').press(' ');
  await expect(page.getByRole('button', { name: 'Play' })).toBeVisible();
  const paused = await sim(page);

  await page.keyboard.press('.');
  expect((await sim(page)).frameCount).toBe(paused.frameCount + 1);

  await page.keyboard.press('r');
  expect((await sim(page)).frameCount).toBe(0);

  await page.keyboard.press('[');
  expect((await sim(page)).timeScale).toBeCloseTo(0.5, 9);
  await page.keyboard.press('[');
  expect((await sim(page)).timeScale).toBeCloseTo(0.25, 9);
  await page.keyboard.press(']');
  expect((await sim(page)).timeScale).toBeCloseTo(0.5, 9);
  await expect(page.getByRole('slider', { name: 'Time scale' })).toHaveValue('0.5');

  await page.keyboard.press('k');
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();

  // Typing in a text field does not trigger shortcuts.
  await expect.poll(async () => (await sim(page)).frameCount).toBeGreaterThan(10);
  const gravity = page.getByRole('spinbutton', { name: 'Gravity (m/s²)' });
  await gravity.focus();
  await page.keyboard.press('r');
  await page.keyboard.press('k');
  expect((await sim(page)).frameCount).toBeGreaterThan(10);
  expect((await sim(page)).playing).toBe(true);

  // Space on a focused button activates it once (no double toggle with the shortcut).
  await page.getByRole('button', { name: 'Pause' }).focus();
  await page.keyboard.press(' ');
  await expect(page.getByRole('button', { name: 'Play' })).toBeVisible();
  expect((await sim(page)).playing).toBe(false);
});

test('the debug overlay shows FPS, bodies, contacts and energy', async ({ page }) => {
  const overlay = page.getByRole('region', { name: 'Debug overlay' });
  await expect(overlay).toBeHidden();

  await page.getByRole('checkbox', { name: 'Show debug overlay' }).check();
  await expect(overlay).toBeVisible();
  const stat = (id: string) => overlay.locator(`[data-stat="${id}"]`);
  await expect(stat('fps')).toHaveText(/^\d+$/);
  await expect(stat('bodies')).toHaveText('2'); // ground + placeholder box
  await expect(stat('time')).toHaveText(/^\d+\.\d{3} s$/);
  await expect(stat('kinetic')).toHaveText(/mJ$/);
  await expect(stat('elastic')).toHaveText('n/a'); // until #9 supplies an energy source
  // Once the box rests on the ground it touches it: one contact pair, no kinetic energy.
  await expect(stat('contacts')).toHaveText('1', { timeout: 10_000 });
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.sim!.kineticEnergy), {
      timeout: 10_000,
    })
    .toBeLessThan(1e-3);

  await page.locator('body').press('d');
  await expect(overlay).toBeHidden();
  await expect(page.getByRole('checkbox', { name: 'Show debug overlay' })).not.toBeChecked();
});
