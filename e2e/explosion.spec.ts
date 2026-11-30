import { expect, test, type Page } from '@playwright/test';
import { waitForSim } from './support/sim';

// Explosion triggers (#15, story #4) on the woven bomb. Lean by design: the physics is proven
// headless (`src/sim/explosion.test.ts`); these check the app wiring. Everything is read through
// `window.__stickPhysics` (sim units: cm, s), never canvas pixels.

/** Loading the bomb is ≈ 3.3 s of sim time (#84), a few seconds of wall time; CI may be much slower. */
const ARM_TIMEOUT_MS = 90_000;
/** The release itself takes a few frames of sim time. */
const RELEASE_TIMEOUT_MS = 30_000;
/** Released: the sticks keep under this share of the stored energy (≈ 0 measured headless). */
const RELEASED_SHARE = 0.05;
/** Every stick moves at least this far, cm (≥ 4.9 mm measured headless). */
const MIN_MOVE_CM = 0.3;

const state = (page: Page) =>
  page.evaluate(() => {
    const h = window.__stickPhysics!;
    const s = h.sim!;
    return {
      time: s.time,
      playing: s.playing,
      timeScale: s.timeScale,
      weavePhase: s.weavePhase,
      elastic: s.sticks.reduce((sum, x) => sum + x.elasticEnergy, 0),
      kinetic: s.kineticEnergy,
      positions: s.bodies.map((b) => ({ name: b.name, ...b.position })),
      explosions: h.triggers!.explosions,
      lastPoke: h.triggers!.lastPoke,
    };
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

/** Loads the woven bomb, waits until it is armed, and pauses. */
async function loadArmedBomb(page: Page) {
  await page.getByRole('combobox', { name: 'Scene' }).selectOption({ label: 'Woven bomb (3 × 3)' });
  await expect
    .poll(async () => (await state(page)).weavePhase, { timeout: ARM_TIMEOUT_MS })
    .toBe('armed');
  await page.getByRole('button', { name: 'Pause' }).click();
  await expect.poll(async () => (await state(page)).playing).toBe(false);
  // Back to the armed state the bomb saved, so every run pokes the same snapshot.
  await page.getByRole('button', { name: 'Reset simulation' }).click();
  await expect.poll(async () => (await state(page)).weavePhase).toBe('armed');
}

/** The largest movement of any segment of each stick since `before`, cm. */
function stickMoves(
  before: { name: string; x: number; y: number; z: number }[],
  after: typeof before,
) {
  const moves = new Map<string, number>();
  before.forEach((b, i) => {
    const a = after[i]!;
    const stick = b.name.split('/')[0]!;
    const d = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    moves.set(stick, Math.max(moves.get(stick) ?? 0, d));
  });
  return [...moves.values()];
}

test('a poke at a joint sets the woven bomb off, in slow motion', async ({ page }) => {
  test.setTimeout(ARM_TIMEOUT_MS + 2 * RELEASE_TIMEOUT_MS);
  await loadArmedBomb(page);
  const before = await state(page);
  expect(before.elastic).toBeGreaterThan(1000); // ≈ 118 mJ = 1180 sim units

  // Poke the centre crossing (row-2 over column-2) straight down, then step a few frames. The
  // Reset (back to the same armed snapshot) and the poke run in one task, so no display frame
  // samples the quiet bomb in between. The poke must notice that state itself, or the explosion
  // goes uncounted (#108: on CI's low frame rate a click-then-poke hit this now and then).
  const reset = page.getByRole('button', { name: 'Reset simulation' });
  await expect(reset).toBeEnabled();
  expect(
    await reset.evaluate((button) => {
      (button as HTMLButtonElement).click();
      return window.__stickPhysics!.triggers!.poke('row-2', 4);
    }),
  ).toBe(true);
  for (let i = 0; i < 5; i++) await page.getByRole('button', { name: 'Step' }).click();
  await expect.poll(async () => (await state(page)).time).toBeGreaterThan(before.time);
  expect((await state(page)).kinetic).toBeGreaterThan(0);

  // Play: every stick lets go and moves, and the explosion switches to slow motion.
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect
    .poll(
      async () => {
        const s = await state(page);
        return (
          s.elastic < RELEASED_SHARE * before.elastic &&
          Math.min(...stickMoves(before.positions, s.positions)) > MIN_MOVE_CM
        );
      },
      { timeout: RELEASE_TIMEOUT_MS },
    )
    .toBe(true);
  const after = await state(page);
  expect(after.explosions).toBe(1);
  expect(after.timeScale).toBeCloseTo(0.1, 6);
  await expect(page.getByRole('slider', { name: 'Time scale' })).toHaveValue('0.1');
});

test('the poke tool pokes the stick clicked in the view', async ({ page }) => {
  test.setTimeout(ARM_TIMEOUT_MS + RELEASE_TIMEOUT_MS);
  await loadArmedBomb(page);
  await page.getByRole('checkbox', { name: 'Poke tool' }).check();
  // Aim at the middle of row-2's free end (segment 8: nothing crosses over it).
  const target = await page.evaluate(() => {
    const h = window.__stickPhysics!;
    return h.camera!.project(h.triggers!.segmentPosition('row-2', 8)!);
  });
  const before = await state(page);
  await page.mouse.click(target.x, target.y);
  await expect.poll(async () => (await state(page)).lastPoke?.stick).toBe('row-2');
  // Paused, the push shows as motion straight away (Jolt sets the velocity at once).
  expect((await state(page)).kinetic).toBeGreaterThan(before.kinetic);
  expect((await state(page)).time).toBe(before.time);
});

test('the friction slider changes every stick live and reports the holding threshold', async ({
  page,
}) => {
  test.setTimeout(ARM_TIMEOUT_MS + RELEASE_TIMEOUT_MS);
  await loadArmedBomb(page);
  const triggers = () =>
    page.evaluate(() => {
      const t = window.__stickPhysics!.triggers!;
      return {
        holdingFriction: t.holdingFriction,
        globalFriction: t.globalFriction,
        sticks: t.sticks,
      };
    });
  // The panel reads the predicted threshold from the contact forces (≈ 0.15 headless).
  await page.getByRole('button', { name: 'Step' }).click();
  await expect
    .poll(async () => (await triggers()).holdingFriction ?? 0, { timeout: RELEASE_TIMEOUT_MS })
    .toBeGreaterThan(0.05);
  await expect(page.getByText(/Starts to slip below about μ 0\.1\d/)).toBeVisible();

  const slider = page.getByRole('slider', { name: 'Stick friction μ' });
  await slider.fill('0.05');
  await expect.poll(async () => (await triggers()).globalFriction).toBeCloseTo(0.05, 6);
  for (const s of (await triggers()).sticks) expect(s.friction).toBeCloseTo(0.05, 6);

  await page.getByRole('button', { name: "Restore every stick's own friction" }).click();
  await expect.poll(async () => (await triggers()).globalFriction).toBeUndefined();
  for (const s of (await triggers()).sticks) expect(s.friction).toBeCloseTo(0.4, 6);

  // Well below the threshold (0.3× headless lets go fully), playing: the bomb explodes.
  const before = await state(page);
  await slider.fill('0.04');
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect
    .poll(async () => (await state(page)).elastic, { timeout: RELEASE_TIMEOUT_MS })
    .toBeLessThan(RELEASED_SHARE * before.elastic);
});
