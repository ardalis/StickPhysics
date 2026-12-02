import { expect, test, type Page } from '@playwright/test';
import { waitForSim } from './support/sim';

// Assertions read simulation state through `window.__stickPhysics` (sim units: cm, s), never
// canvas pixels (see the `physics-testing` skill).

// Resting contacts sit within the penetration slop (0.01 cm); allow a little more.
const REST_HEIGHT_TOLERANCE_CM = 0.02;
const REST_SPEED_CM_PER_S = 0.05;
// One 9-segment stick runs at about 2× real time on a fast core (ADR 001); CI machines may be
// several times slower, so wait generously.
const SETTLE_TIMEOUT_MS = 30_000;

/** The stick's segments (the scene's bodies) and the sim clock. */
const stick = (page: Page) =>
  page.evaluate(() => {
    const sim = window.__stickPhysics!.sim!;
    return { time: sim.time, simSpeed: sim.simSpeed, segments: sim.bodies };
  });

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto('./');
  await waitForSim(page);
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

test('the segmented stick falls onto the ground and comes to rest', async ({ page }) => {
  test.setTimeout(SETTLE_TIMEOUT_MS + 30_000);
  const start = await stick(page);
  expect(start.segments.map((b) => b.name)).toEqual(
    Array.from({ length: 9 }, (_, i) => `stick/segment-${i}`),
  );
  expect(Math.min(...start.segments.map((b) => b.spawnPosition.y))).toBeGreaterThan(5);

  await expect
    .poll(
      async () => {
        const s = await stick(page);
        return (
          s.time > 1 &&
          s.segments.every((b) => {
            const v = b.linearVelocity;
            return (
              Math.abs(b.position.y - b.halfExtents.y) < REST_HEIGHT_TOLERANCE_CM &&
              Math.hypot(v.x, v.y, v.z) < REST_SPEED_CM_PER_S
            );
          })
        );
      },
      { timeout: SETTLE_TIMEOUT_MS, intervals: [250] },
    )
    .toBe(true);

  const rest = await stick(page);
  // Still one stick: neighbouring segments stay a segment length apart (the hinges hold).
  for (let i = 1; i < rest.segments.length; i++) {
    const a = rest.segments[i - 1]!.position;
    const b = rest.segments[i]!.position;
    expect(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z)).toBeCloseTo(
      2 * rest.segments[i]!.halfExtents.x,
      2,
    );
  }
  // The fixed-step loop is driven by the page: sim time keeps advancing at a measurable rate.
  expect(rest.simSpeed).toBeGreaterThan(0);
  await expect.poll(async () => (await stick(page)).time).toBeGreaterThan(rest.time);
});

test('gravity and surface settings update the running simulation', async ({ page }) => {
  const gravity = page.getByRole('spinbutton', { name: 'Gravity (m/s²)' });
  const surface = page.getByRole('combobox', { name: 'Surface' });
  await expect(gravity).toBeEnabled();
  await expect(gravity).toHaveValue('9.81');
  await expect(surface).toHaveValue('table');

  await gravity.fill('1.62');
  await gravity.press('Enter');
  await gravity.blur();
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.sim!.gravitySI))
    .toBeCloseTo(1.62, 4);

  const tableFriction = await page.evaluate(() => window.__stickPhysics!.sim!.groundFriction);
  await surface.selectOption({ label: 'Carpet' });
  await expect.poll(() => page.evaluate(() => window.__stickPhysics!.sim!.surface)).toBe('carpet');
  const carpetFriction = await page.evaluate(() => window.__stickPhysics!.sim!.groundFriction);
  expect(carpetFriction).toBeGreaterThan(tableFriction);

  // Out-of-range input is flagged and not applied.
  await gravity.fill('-5');
  await gravity.blur();
  await expect(gravity).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('alert')).toHaveText(/between 0 and 100/);
  expect(await page.evaluate(() => window.__stickPhysics!.sim!.gravitySI)).toBeCloseTo(1.62, 4);
});

test('the camera pans from the keyboard and Reset view restores it', async ({ page }) => {
  const cameraTarget = () => page.evaluate(() => window.__stickPhysics!.camera!.target);
  const start = await cameraTarget();

  await page.getByRole('application', { name: '3D stick bomb simulation view' }).focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft');
  await expect
    .poll(async () => Math.abs((await cameraTarget()).x - start.x))
    .toBeGreaterThan(0.001);

  await page.getByRole('button', { name: 'Reset view' }).click();
  await expect
    .poll(async () => {
      const t = await cameraTarget();
      return Math.hypot(t.x - start.x, t.y - start.y, t.z - start.z);
    })
    .toBeLessThan(1e-4);
});

test('the camera rotates and zooms from the keyboard', async ({ page }) => {
  const camera = () => page.evaluate(() => window.__stickPhysics!.camera!);
  const distance = (c: Awaited<ReturnType<typeof camera>>) =>
    Math.hypot(c.position.x - c.target.x, c.position.y - c.target.y, c.position.z - c.target.z);
  const start = await camera();

  await page.getByRole('application', { name: '3D stick bomb simulation view' }).focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press('+');
  await expect.poll(async () => distance(await camera())).toBeLessThan(distance(start) * 0.9);

  const beforeRotate = await camera();
  for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowLeft');
  await expect
    .poll(async () => {
      const c = await camera();
      return Math.hypot(
        c.position.x - beforeRotate.position.x,
        c.position.z - beforeRotate.position.z,
      );
    })
    .toBeGreaterThan(0.001);
  // Rotating orbits the target rather than panning it.
  const after = await camera();
  expect(Math.hypot(after.target.x - start.target.x, after.target.z - start.target.z)).toBeLessThan(
    1e-6,
  );
});

test('the +/− keys do not zoom while a mouse press pokes a stick (#150)', async ({ page }) => {
  test.setTimeout(SETTLE_TIMEOUT_MS + 30_000);
  const distance = () =>
    page.evaluate(() => {
      const c = window.__stickPhysics!.camera!;
      const p = c.position;
      const t = c.target;
      return Math.hypot(p.x - t.x, p.y - t.y, p.z - t.z);
    });
  await page.getByRole('checkbox', { name: 'Poke tool' }).check();
  // A finger or mouse aimed at a stick that is still settling lands where it was.
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.sim!.kineticEnergy), {
      timeout: SETTLE_TIMEOUT_MS,
    })
    .toBeLessThan(1e-3);
  const target = await page.evaluate(() => {
    const h = window.__stickPhysics!;
    const name = h.sim!.bodies[0]!.name.split('/')[0]!;
    return { name, ...h.camera!.project(h.triggers!.segmentPosition(name, 4)!) };
  });
  await page.getByRole('application', { name: '3D stick bomb simulation view' }).focus();
  const start = await distance();

  await page.mouse.move(target.x, target.y);
  await page.mouse.down();
  for (let i = 0; i < 3; i++) await page.keyboard.press('+');
  await page.mouse.up();
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.triggers!.lastPoke?.stick), {
      timeout: 15_000,
    })
    .toBe(target.name);
  // Damping would carry a zoom on over a few frames: give it time to show.
  await page.waitForTimeout(500);
  expect(await distance()).toBeCloseTo(start, 6);

  // After the release the keys zoom again (the view kept its focus).
  for (let i = 0; i < 3; i++) await page.keyboard.press('+');
  await expect.poll(distance).toBeLessThan(start * 0.9);
});
