import { expect, test, type Page } from '@playwright/test';
import { waitForSim } from './support/sim';

// Recovering from a physics or worker error without reloading the page (#126). The failures are
// forced through the test hook (`debug.failPhysics`), which makes the worker fail as a real error
// would. Read through `window.__stickPhysics` (sim units: cm, s), never canvas pixels.

/** The engine loads in about a second; a restart loads it again. CI may be much slower. */
const RESTART_TIMEOUT_MS = 30_000;
/** Two builder sticks settle in well under a second of sim time; CI may be slower. */
const SETTLE_TIMEOUT_MS = 45_000;

/** The errors a forced failure logs (on purpose: the original error goes to the console). */
const EXPECTED_ERRORS = [
  /StickPhysics: the simulation stopped after an error/,
  /StickPhysics: the scene could not be built/,
  /StickPhysics test failure/,
];

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto('./');
  await waitForSim(page);
  // Marks this page load: a reload would lose it.
  await page.evaluate(() => ((window as unknown as { pageMark: number }).pageMark = 1));
});

test.afterEach(() => {
  expect(errors.filter((e) => !EXPECTED_ERRORS.some((pattern) => pattern.test(e)))).toEqual([]);
});

const state = (page: Page) =>
  page.evaluate(() => {
    const h = window.__stickPhysics!;
    return {
      physics: h.physics,
      preset: h.sim?.preset,
      frameCount: h.sim?.frameCount ?? 0,
      gravitySI: h.sim?.gravitySI,
      pageMark: (window as unknown as { pageMark?: number }).pageMark,
    };
  });

const fail = (page: Page, mode: 'step' | 'worker' | 'load') =>
  page.evaluate((m) => window.__stickPhysics!.debug!.failPhysics(m), mode);

const restartButton = (page: Page) => page.getByRole('button', { name: 'Restart simulation' });

/** Waits for the recovery message, and checks the page did not die (or reload). */
async function expectStopped(page: Page) {
  await expect(page.getByRole('heading', { name: 'The simulation stopped' })).toBeVisible();
  await expect(page.locator('#recovery-message')).toHaveText(/details are in the browser console/);
  await expect(page.locator('#recovery-message')).toHaveAttribute('role', 'alert');
  await expect(restartButton(page)).toBeFocused();
  expect((await state(page)).physics).toBe('error');
}

/** Restarts and waits until a scene runs again in the new worker. */
async function restart(page: Page) {
  await restartButton(page).click();
  await expect
    .poll(async () => (await state(page)).physics, { timeout: RESTART_TIMEOUT_MS })
    .toBe('ready');
  await expect(page.locator('#recovery')).toBeHidden({ timeout: RESTART_TIMEOUT_MS });
}

test('a step error stops the simulation; Restart brings the same scene back without a reload', async ({
  page,
}) => {
  await page.getByRole('combobox', { name: 'Scene' }).selectOption({ label: 'Three-point bend' });
  const gravity = page.getByRole('spinbutton', { name: 'Gravity (m/s²)' });
  await gravity.fill('9.5');
  await gravity.press('Enter');
  await expect
    .poll(async () => {
      const s = await state(page);
      return s.preset === 'three-point-bend' && s.gravitySI === 9.5;
    })
    .toBe(true);

  await fail(page, 'step');
  await expectStopped(page);
  await expect(page.getByRole('combobox', { name: 'Scene' })).toBeDisabled();

  await restart(page);
  const first = await state(page);
  expect(first.preset).toBe('three-point-bend');
  expect(first.gravitySI).toBe(9.5);
  expect(first.pageMark).toBe(1);
  // It runs: frames go on, and the panels are back.
  await expect.poll(async () => (await state(page)).frameCount).toBeGreaterThan(first.frameCount);
  await expect(page.getByRole('combobox', { name: 'Scene' })).toBeEnabled();
  await expect(page.getByRole('combobox', { name: 'Scene' })).toHaveValue('three-point-bend');
  expect(errors.some((e) => /a step failed/.test(e))).toBe(true); // logged for bug reports
});

test('an error thrown by the worker itself is recovered the same way', async ({ page }) => {
  await fail(page, 'worker');
  await expectStopped(page);
  await restart(page);
  expect((await state(page)).preset).toBe('drop');
  expect((await state(page)).pageMark).toBe(1);
});

test('a restart whose scene fails again falls back to the default scene', async ({ page }) => {
  await page.getByRole('combobox', { name: 'Scene' }).selectOption({ label: 'Three-point bend' });
  await expect.poll(async () => (await state(page)).preset).toBe('three-point-bend');
  await fail(page, 'step');
  await expectStopped(page);
  await restart(page);
  expect((await state(page)).preset).toBe('three-point-bend');

  // The rebuilt scene fails too: the next Restart does not try it a third time.
  await fail(page, 'step');
  await expectStopped(page);
  await restart(page);
  expect((await state(page)).preset).toBe('drop');
  await expect(page.getByRole('combobox', { name: 'Scene' })).toHaveValue('drop');
  await expect(page.locator('#status')).toHaveText(/Restarted with the default scene/);
});

test('a first scene that cannot be built falls back to the default scene with a message', async ({
  page,
}) => {
  await page.getByRole('combobox', { name: 'Scene' }).selectOption({ label: 'Three-point bend' });
  await expect.poll(async () => (await state(page)).preset).toBe('three-point-bend');
  await fail(page, 'step');
  await expectStopped(page);
  // The new worker's first load (the three-point bend again) is refused: nothing runs there yet.
  await restartButton(page).click();
  await fail(page, 'load');
  await expect
    .poll(async () => (await state(page)).preset, { timeout: RESTART_TIMEOUT_MS })
    .toBe('drop');
  expect((await state(page)).physics).toBe('ready');
  await expect(page.locator('#recovery')).toBeHidden();
  await expect(page.locator('#status')).toHaveText(
    /The Three-point bend scene could not be built .*Showing the default scene instead\./,
  );
  await expect(page.getByRole('combobox', { name: 'Scene' })).toHaveValue('drop');
});

test.describe('the builder', () => {
  test.beforeEach(async ({ page }) => {
    await page
      .getByRole('combobox', { name: 'Scene' })
      .selectOption({ label: 'Stick bomb builder' });
    await expect(page.getByRole('heading', { name: 'Build' })).toBeVisible();
  });

  const builder = (page: Page) =>
    page.evaluate(() => {
      const b = window.__stickPhysics!.builder!;
      return {
        ids: b.sticks.map((s) => s.id),
        phase: b.phase,
        canUndo: b.canUndo,
        simSticks: [
          ...new Set(window.__stickPhysics!.sim?.bodies.map((x) => x.name.split('/')[0]) ?? []),
        ],
      };
    });

  test('keeps its sticks and undo history through a failure', async ({ page }) => {
    const add = page.getByRole('button', { name: 'Add stick' });
    await add.click();
    await add.click();
    await expect.poll(async () => (await builder(page)).ids).toEqual(['stick-1', 'stick-2']);
    await page.getByRole('button', { name: 'Settle' }).click();
    await expect
      .poll(async () => (await builder(page)).phase, { timeout: SETTLE_TIMEOUT_MS })
      .toBe('settled');

    await fail(page, 'step');
    await expectStopped(page);
    await restart(page);
    await expect
      .poll(async () => (await builder(page)).simSticks.sort())
      .toEqual(['stick-1', 'stick-2']);
    const after = await builder(page);
    expect(after.ids).toEqual(['stick-1', 'stick-2']);
    expect(after.canUndo).toBe(true);
    // Undo still steps back through the edits made before the failure.
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(async () => (await builder(page)).ids).toEqual(['stick-1']);
  });

  test('takes back an edit whose scene failed before it was settled', async ({ page }) => {
    const add = page.getByRole('button', { name: 'Add stick' });
    await add.click();
    await page.getByRole('button', { name: 'Settle' }).click();
    await expect
      .poll(async () => (await builder(page)).phase, { timeout: SETTLE_TIMEOUT_MS })
      .toBe('settled');
    // The next edit builds a new scene, not settled yet: on trial.
    await add.click();
    await expect
      .poll(async () => {
        const b = await builder(page);
        return b.simSticks.includes('stick-2') && b.phase === 'building';
      })
      .toBe(true);

    await fail(page, 'step');
    await expectStopped(page);
    await restart(page);
    // The edit that was on trial is gone; the one before it is kept, and runs.
    await expect.poll(async () => (await builder(page)).simSticks).toEqual(['stick-1']);
    expect((await builder(page)).ids).toEqual(['stick-1']);
    await expect(page.getByText(/Not applied: this edit stopped the simulation/)).toBeVisible();
    // Nothing is lost: Undo brings the edit back.
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(async () => (await builder(page)).ids).toEqual(['stick-1', 'stick-2']);
  });
});

test('a restart keeps the time scale and the poke tool', async ({ page }) => {
  const timeScale = page.getByRole('slider', { name: 'Time scale' });
  await timeScale.fill('0.5');
  await page.getByRole('checkbox', { name: 'Poke tool' }).check();
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.sim!.timeScale))
    .toBeCloseTo(0.5, 6);
  await fail(page, 'step');
  await expectStopped(page);
  await restart(page);
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.sim!.timeScale))
    .toBeCloseTo(0.5, 6);
  await expect(timeScale).toHaveValue('0.5');
  await expect(page.getByRole('checkbox', { name: 'Poke tool' })).toBeChecked();
});

test.describe('on the first page load', () => {
  // Refuses the page's very first scene: armed as soon as the hook exists, before the engine has
  // loaded, so the worker applies it before the first load.
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      let hook: unknown;
      Object.defineProperty(window, '__stickPhysics', {
        configurable: true,
        get: () => hook,
        set(value) {
          hook = value;
          // `main.ts` adds `debug` later in the same task.
          queueMicrotask(() =>
            (value as { debug?: { failPhysics(m: string): void } }).debug?.failPhysics('load'),
          );
        },
      });
    });
    await page.goto('./?first-load');
  });

  test('the default scene itself refused stops the simulation, and Restart recovers', async ({
    page,
  }) => {
    // The first scene is the default one: nothing to fall back to, so it stops, recoverably.
    await expectStopped(page);
    await restart(page);
    expect((await state(page)).preset).toBe('drop');
  });
});
