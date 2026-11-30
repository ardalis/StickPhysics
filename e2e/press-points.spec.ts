import { expect, test, type Page } from '@playwright/test';

// Press points and the three-point-bend release (#10, story #2). Assertions read simulation
// state through `window.__stickPhysics` (sim units: cm, s), never canvas pixels.

// Resting contacts sit within the penetration slop (0.01 cm); allow a little more.
const REST_HEIGHT_TOLERANCE_CM = 0.02;
const REST_SPEED_CM_PER_S = 0.05;
// The held stick's centre is 10 cm up; the released stick rises ≈ 1.2 m. 10 cm is unmistakable.
const RISE_CM = 10;
// One 9-segment stick runs at about 2× real time on a fast core (ADR 001); CI machines may be
// several times slower, so wait generously.
const SETTLE_TIMEOUT_MS = 45_000;

const sim = (page: Page) =>
  page.evaluate(
    ({ restHeight, restSpeed }) => {
      const s = window.__stickPhysics!.sim!;
      const ys = s.bodies.map((b) => b.position.y);
      return {
        time: s.time,
        preset: s.preset,
        rampComplete: s.pressRampComplete,
        pressPoints: s.pressPoints,
        centreY: ys.reduce((a, b) => a + b, 0) / ys.length,
        atRestOnGround: s.bodies.every((b) => {
          const v = b.linearVelocity;
          return (
            Math.abs(b.position.y - b.halfExtents.y) < restHeight &&
            Math.hypot(v.x, v.y, v.z) < restSpeed
          );
        }),
      };
    },
    { restHeight: REST_HEIGHT_TOLERANCE_CM, restSpeed: REST_SPEED_CM_PER_S },
  );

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
  await expect.poll(() => page.evaluate(() => window.__stickPhysics?.sim !== undefined)).toBe(true);
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** Loads the preset and waits until the stick is bent and held by all three press points. */
async function loadThreePointBend(page: Page) {
  const scene = page.getByRole('combobox', { name: 'Scene' });
  await expect(scene).toBeEnabled();
  await scene.selectOption({ label: 'Three-point bend' });
  await expect(page.getByRole('heading', { name: 'Press points' })).toBeVisible();
  await expectHeld(page);
}

async function expectHeld(page: Page) {
  await expect
    .poll(
      async () => {
        const s = await sim(page);
        return (
          s.preset === 'three-point-bend' &&
          s.rampComplete &&
          s.pressPoints.length === 3 &&
          s.pressPoints.every((p) => !p.removed && p.touching && p.forceN > 5)
        );
      },
      { timeout: SETTLE_TIMEOUT_MS },
    )
    .toBe(true);
}

test('removing a press point launches the stick, which then comes back to rest', async ({
  page,
}) => {
  test.setTimeout(2 * SETTLE_TIMEOUT_MS + 30_000);
  await loadThreePointBend(page);
  const held = await sim(page);
  expect(held.pressPoints.map((p) => p.name)).toEqual([
    'Left support',
    'Right support',
    'Centre press',
  ]);
  expect(held.centreY).toBeGreaterThan(5); // held up in the air, not on the ground

  const remove = page.getByRole('button', { name: 'Remove Centre press' });
  await remove.click();
  // aria-disabled (not disabled), so keyboard focus stays on the button.
  await expect(remove).toHaveAttribute('aria-disabled', 'true');

  // It goes up...
  let peakY = held.centreY;
  await expect
    .poll(
      async () => {
        peakY = Math.max(peakY, (await sim(page)).centreY);
        return peakY - held.centreY;
      },
      { timeout: SETTLE_TIMEOUT_MS, intervals: [50] },
    )
    .toBeGreaterThan(RISE_CM);

  // ...and comes back down to rest on the ground.
  await expect
    .poll(async () => (await sim(page)).atRestOnGround, {
      timeout: SETTLE_TIMEOUT_MS,
      intervals: [250],
    })
    .toBe(true);
  // Nothing holds it any more.
  expect((await sim(page)).pressPoints.every((p) => p.removed || !p.touching)).toBe(true);
});

test('Reset simulation bends the stick again after a release; number keys remove press points', async ({
  page,
}) => {
  test.setTimeout(2 * SETTLE_TIMEOUT_MS + 30_000);
  await loadThreePointBend(page);

  // Key 1 removes the left support (focus outside any form field).
  await page.getByRole('application', { name: '3D stick bomb simulation view' }).focus();
  await page.keyboard.press('1');
  await expect
    .poll(async () => (await sim(page)).pressPoints.map((p) => p.removed))
    .toEqual([true, false, false]);
  await expect(page.getByRole('listitem').filter({ hasText: 'Left support' })).toContainText(
    'removed',
  );
  // The stick falls off its supports.
  await expect
    .poll(async () => (await sim(page)).centreY, { timeout: SETTLE_TIMEOUT_MS })
    .toBeLessThan(5);

  // Nothing saved: #11's Reset returns to the start, and the press points ramp in again.
  await page.getByRole('button', { name: 'Reset simulation' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: 'Left support' })).not.toContainText(
    'removed',
  );
  await expectHeld(page);
  expect((await sim(page)).centreY).toBeGreaterThan(9); // back up on its supports, bent
});

test('Save state then Reset simulation replays the release from the held bend', async ({
  page,
}) => {
  test.setTimeout(2 * SETTLE_TIMEOUT_MS + 30_000);
  await loadThreePointBend(page);
  await page.getByRole('button', { name: 'Save state' }).click();
  const saved = await page.evaluate(() => window.__stickPhysics!.sim!.savedTime);
  expect(saved).toBeDefined();
  const held = await sim(page);

  await page.getByRole('button', { name: 'Remove Centre press' }).click();
  await expect
    .poll(async () => (await sim(page)).centreY - held.centreY, { intervals: [50] })
    .toBeGreaterThan(RISE_CM);

  await page.getByRole('button', { name: 'Reset simulation' }).click();
  // Straight back to the held bend: the saved press points are all back and loaded.
  await expect
    .poll(async () => (await sim(page)).pressPoints.every((p) => !p.removed && p.touching))
    .toBe(true);
  const reset = await sim(page);
  expect(Math.abs(reset.centreY - held.centreY)).toBeLessThan(0.05);
  expect(await page.evaluate(() => window.__stickPhysics!.sim!.savedTime)).toBe(saved);
});

test('the drop scene has no press points panel', async ({ page }) => {
  await expect(page.getByRole('combobox', { name: 'Scene' })).toHaveValue('drop');
  await expect(page.getByRole('heading', { name: 'Press points' })).toBeHidden();
  expect(await page.evaluate(() => window.__stickPhysics!.sim!.pressPoints)).toEqual([]);
});
