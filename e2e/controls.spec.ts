import { expect, test, type Page } from '@playwright/test';
import { waitForSim, waitForSynced } from './support/sim';

// Simulation controls (#11). Assertions read sim state through `window.__stickPhysics` (sim
// units: cm, s) or visible UI, never canvas pixels (see the `physics-testing` skill).

const FRAME_DT = 1 / 240;

// Since #106 the physics runs in a worker: positions after a click arrive one message later, so
// every read waits for the page's mirror to catch up first.
const sim = async (page: Page) => {
  await waitForSynced(page);
  return page.evaluate(() => {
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
};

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
  await waitForSim(page);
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
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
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

  await page.getByRole('button', { name: 'Play', exact: true }).click();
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
  // The measured speed (0.5 s windows) is capped by the time scale. It may be lower still: the
  // 9-segment stick at 3840 Hz does not keep up with real time on CI's software renderer, so only
  // the cap is asserted, plus that time still moves. Polling tolerates a stalled window.
  await expect
    .poll(
      async () => {
        const { simSpeed } = await sim(page);
        return simSpeed > 0 && simSpeed <= 0.25 + 0.05;
      },
      { timeout: 10_000 },
    )
    .toBe(true);

  await slider.fill('0.05');
  await expect.poll(async () => (await sim(page)).timeScale).toBeCloseTo(0.05, 9);
});

test('Reset returns to the initial state, or to a saved one', async ({ page }) => {
  // The 9-segment stick at 3840 Hz runs well below real time on CI's software renderer, and
  // every click waits for a frame, so this multi-step flow gets more than the default 30 s.
  test.setTimeout(90_000);
  // Let the stick fall for a while, so Reset has something to undo.
  await expect
    .poll(async () => (await sim(page)).frameCount, { timeout: 20_000 })
    .toBeGreaterThan(24);

  const reset = page.getByRole('button', { name: 'Reset simulation' });
  await page.getByRole('button', { name: 'Pause' }).click();
  await reset.click();
  const initial = await sim(page);
  expect(initial.frameCount).toBe(0);
  expect(initial.position).toEqual(initial.spawnPosition);
  expect(initial.playing).toBe(false); // reset keeps play/pause

  // Step to a known frame, save, run on, and reset back to it.
  const step = page.getByRole('button', { name: 'Step' });
  for (let i = 0; i < 6; i++) await step.click();
  await page.getByRole('button', { name: 'Save state' }).click();
  const saved = await sim(page);
  expect(saved.frameCount).toBe(6);
  expect(saved.savedTime).toBeCloseTo(6 * FRAME_DT, 9);

  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect
    .poll(async () => (await sim(page)).frameCount, { timeout: 20_000 })
    .toBeGreaterThan(18);
  await page.getByRole('button', { name: 'Pause' }).click();
  await reset.click();
  const restored = await sim(page);
  expect(restored.frameCount).toBe(6);
  expect(restored.position).toEqual(saved.position);
  await expect(
    page.getByRole('status').filter({ hasText: /^Reset to saved state/ }),
  ).toBeAttached();
  await expect(page.locator('#reset-target')).toHaveText(
    'Reset returns to the state saved at 0.025 s.',
  );

  // Clearing the save sends Reset back to the start.
  await page.getByRole('button', { name: 'Clear saved state' }).click();
  await expect(page.locator('#reset-target')).toHaveText('Reset returns to the start.');
  await expect(page.getByRole('button', { name: 'Clear saved state' })).toBeDisabled();
  await reset.click();
  expect((await sim(page)).frameCount).toBe(0);
});

test('keyboard shortcuts drive the controls, but not while typing', async ({ page }) => {
  await page.locator('body').press(' ');
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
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
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  expect((await sim(page)).playing).toBe(false);
});

test('the debug overlay shows FPS, bodies, contacts and energy', async ({ page }) => {
  const overlay = page.getByRole('region', { name: 'Debug overlay' });
  await expect(overlay).toBeHidden();

  await page.getByRole('checkbox', { name: 'Show debug overlay' }).check();
  await expect(overlay).toBeVisible();
  // Its own Close is for phones only (#117); here the toggle and D are at hand.
  await expect(overlay.getByRole('button', { name: 'Close debug overlay' })).toBeHidden();
  const stat = (id: string) => overlay.locator(`[data-stat="${id}"]`);
  await expect(stat('fps')).toHaveText(/^\d+$/);
  await expect(stat('bodies')).toHaveText('10'); // ground + the demo stick's 9 segments
  await expect(stat('time')).toHaveText(/^\d+\.\d{3} s$/);
  await expect(stat('kinetic')).toHaveText(/mJ$/);
  await expect(stat('elastic')).toHaveText(/mJ$/); // the demo stick's stored bending energy
  // Once the stick rests on the ground its segments touch it: contacts, no kinetic energy.
  await expect(stat('contacts')).toHaveText(/^[1-9]\d*$/, { timeout: 10_000 });
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.sim!.kineticEnergy), {
      timeout: 10_000,
    })
    .toBeLessThan(1e-3);

  await page.locator('body').press('d');
  await expect(overlay).toBeHidden();
  await expect(page.getByRole('checkbox', { name: 'Show debug overlay' })).not.toBeChecked();
});

test('keyboard shortcuts can be turned off, and keep focus on the Step button', async ({
  page,
}) => {
  await page.locator('body').press('k');
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();

  // Resuming with K while Step is focused: Step becomes unavailable but keeps focus.
  const step = page.getByRole('button', { name: 'Step' });
  await step.focus();
  await page.keyboard.press('k');
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  await expect(step).toBeDisabled();
  await expect(step).toBeFocused();

  const shortcuts = page.getByRole('checkbox', { name: 'Keyboard shortcuts' });
  await shortcuts.uncheck();
  await page.locator('body').press('k');
  await page.keyboard.press('r');
  expect((await sim(page)).playing).toBe(true);
  await expect(page.getByRole('button', { name: 'Pause' })).not.toHaveAttribute(
    'aria-keyshortcuts',
  );

  // The choice survives a reload.
  await page.reload();
  await expect(page.getByRole('checkbox', { name: 'Keyboard shortcuts' })).not.toBeChecked();
});

test('the gravity preset names Earth, sets Moon, and shows Custom for a typed value', async ({
  page,
}) => {
  const preset = page.getByRole('combobox', { name: 'Gravity', exact: true });
  const gravity = page.getByRole('spinbutton', { name: 'Gravity (m/s²)' });
  const gravitySI = () => page.evaluate(() => window.__stickPhysics!.sim!.gravitySI);
  await expect(preset).toBeEnabled();
  await expect(preset).toHaveValue('earth');
  await expect(preset.locator('option:checked')).toHaveText('Earth');
  await expect(gravity).toHaveValue('9.81');

  await preset.selectOption({ label: 'Moon' });
  await expect(gravity).toHaveValue('1.62');
  await expect.poll(gravitySI).toBe(1.62);

  await gravity.fill('5');
  await gravity.press('Enter');
  await expect(preset).toHaveValue('custom');
  await expect.poll(gravitySI).toBe(5);

  // Custom only names a typed value: picking it changes nothing.
  await preset.selectOption({ label: 'Custom' });
  await expect(gravity).toHaveValue('5');

  // An invalid entry shows Custom, so a preset recovers from it.
  await preset.selectOption({ label: 'Moon' });
  await gravity.fill('200');
  await gravity.press('Enter');
  await expect(gravity).toHaveAttribute('aria-invalid', 'true');
  await expect(preset).toHaveValue('custom');
  await preset.selectOption({ label: 'Moon' });
  await expect(gravity).toHaveValue('1.62');
  await expect(gravity).toHaveAttribute('aria-invalid', 'false');
  await expect(page.getByText('Enter a gravity between 0 and 100 m/s².')).toBeHidden();
  expect(await gravitySI()).toBe(1.62);

  await gravity.fill('9.81');
  await gravity.press('Enter');
  await expect(preset).toHaveValue('earth');

  await preset.selectOption({ label: 'Moon' });
  await preset.selectOption({ label: 'Earth' });
  await expect(gravity).toHaveValue('9.81');
  await expect.poll(gravitySI).toBe(9.81);
});
