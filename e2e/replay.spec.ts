import { expect, test, type Page } from '@playwright/test';
import { waitForSim, waitForSynced } from './support/sim';

// Replay (#29, story #4): explode the woven bomb, replay the last seconds, scrub, and go back to
// the live scene. The recorder and the replay session are proven headless
// (`src/sim/pose-recorder.test.ts`, `src/app/replay.test.ts`); this checks the app wiring through
// `window.__stickPhysics` (sim units: cm, s), never canvas pixels.

/** Loading the bomb is ≈ 1.9 s of sim time, a few seconds of wall time; CI may be much slower. */
const ARM_TIMEOUT_MS = 90_000;
const RELEASE_TIMEOUT_MS = 30_000;
/** The replayed bomb must be visibly elsewhere than the live one, cm. */
const MIN_REPLAY_OFFSET_CM = 0.3;

const state = (page: Page) =>
  page.evaluate(() => {
    const h = window.__stickPhysics!;
    const r = h.replay!;
    return {
      time: h.sim!.time,
      frameCount: h.sim!.frameCount,
      playing: h.sim!.playing,
      weavePhase: h.sim!.weavePhase,
      explosions: h.triggers!.explosions,
      replay: {
        active: r.active,
        playing: r.playing,
        time: r.time,
        startTime: r.startTime,
        endTime: r.endTime,
        samples: r.samples,
      },
    };
  });

/** How far stick 0's middle segment is drawn from where it is live, cm (undefined live). */
const replayOffset = (page: Page) =>
  page.evaluate(() => {
    const h = window.__stickPhysics!;
    const drawn = h.replay!.replayedPosition(0, 4);
    if (!drawn) return undefined;
    const name = h.sim!.sticks[0]!.name;
    const live = h.sim!.bodies.filter((b) => b.name.startsWith(`${name}/`))[4]!.position;
    return Math.hypot(drawn.x - live.x, drawn.y - live.y, drawn.z - live.z);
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

test('replay the explosion, scrub it, and return to the live scene', async ({ page }) => {
  test.setTimeout(ARM_TIMEOUT_MS + 3 * RELEASE_TIMEOUT_MS);
  await page.getByRole('combobox', { name: 'Scene' }).selectOption({ label: 'Woven bomb (3 × 3)' });
  await expect
    .poll(async () => (await state(page)).weavePhase, { timeout: ARM_TIMEOUT_MS })
    .toBe('armed');
  const replayButton = page.getByRole('button', { name: /^Replay last/ });
  await expect(replayButton).toHaveText('Replay last 10 s');

  // Explode it: poke the centre crossing and let it fly for a while (slow motion turns on).
  expect(await page.evaluate(() => window.__stickPhysics!.triggers!.poke('row-2', 4))).toBe(true);
  await expect
    .poll(async () => (await state(page)).explosions, { timeout: RELEASE_TIMEOUT_MS })
    .toBe(1);
  const exploded = await state(page);
  await expect
    .poll(async () => (await state(page)).time, { timeout: RELEASE_TIMEOUT_MS })
    .toBeGreaterThan(exploded.time + 0.1);
  expect((await state(page)).playing).toBe(true);

  // Replay: the live sim pauses and stays put, the badge shows replay mode, the view draws the
  // recording (the bomb before it flew apart, not where the sticks are now).
  await replayButton.click();
  const exitButton = page.getByRole('button', { name: 'Exit replay' });
  await expect(exitButton).toBeVisible();
  await expect(page.locator('#replay-badge')).toBeVisible();
  await expect(page.locator('#replay-badge')).toContainText('Replay');
  const entered = await state(page);
  expect(entered.replay.active).toBe(true);
  expect(entered.playing).toBe(false);
  expect(entered.replay.samples).toBeGreaterThan(10);
  expect(entered.replay.endTime! - entered.replay.startTime!).toBeGreaterThan(0.1);
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();

  // Scrub to the start: the replay pauses there and draws the stick away from its live pose.
  const scrubber = page.getByRole('slider', { name: 'Replay time' });
  await scrubber.focus();
  await page.keyboard.press('Home');
  await expect.poll(async () => (await state(page)).replay.time).toBe(entered.replay.startTime);
  expect((await state(page)).replay.playing).toBe(false);
  await expect(scrubber).toHaveAttribute('aria-valuetext', /^0\.000 s of /);
  expect(await replayOffset(page)).toBeGreaterThan(MIN_REPLAY_OFFSET_CM);
  // Arrow keys step one physics frame.
  await page.keyboard.press('ArrowRight');
  await expect
    .poll(async () => (await state(page)).replay.time! - entered.replay.startTime!)
    .toBeCloseTo(1 / 240, 6);
  // Play the replay on from there (at the time scale): its time moves, the live sim's does not.
  await page.getByRole('button', { name: 'Play replay' }).click();
  await expect
    .poll(async () => (await state(page)).replay.time!, { timeout: RELEASE_TIMEOUT_MS })
    .toBeGreaterThan(entered.replay.startTime! + 0.01);
  const during = await state(page);
  expect(during.frameCount).toBe(entered.frameCount);

  // Escape exits: live again, playing as before the replay, the badge gone.
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await state(page)).replay.active).toBe(false);
  await expect(page.locator('#replay-badge')).toBeHidden();
  await expect(page.getByRole('slider', { name: 'Replay time' })).toBeHidden();
  expect(await replayOffset(page)).toBeUndefined();
  await expect.poll(async () => (await state(page)).playing).toBe(true);
  await expect
    .poll(async () => (await state(page)).frameCount, { timeout: RELEASE_TIMEOUT_MS })
    .toBeGreaterThan(entered.frameCount);
});

test('Exit replay returns to a paused scene; Play during a replay ends it', async ({ page }) => {
  // The drop scene records from the start; a fraction of a second is enough to replay.
  await expect
    .poll(async () => (await state(page)).replay.samples, { timeout: RELEASE_TIMEOUT_MS })
    .toBeGreaterThan(30);
  await page.getByRole('button', { name: 'Pause' }).click();
  const replayButton = page.getByRole('button', { name: /^Replay last/ });
  await replayButton.click();
  await expect(page.getByRole('button', { name: 'Exit replay' })).toBeVisible();
  await page.getByRole('button', { name: 'Exit replay' }).click();
  await expect.poll(async () => (await state(page)).replay.active).toBe(false);
  expect((await state(page)).playing).toBe(false);

  await replayButton.click();
  await expect.poll(async () => (await state(page)).replay.active).toBe(true);
  // Play is the live simulation's: it takes over and the replay ends.
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect.poll(async () => (await state(page)).replay.active).toBe(false);
  await expect(page.locator('#replay-announcer')).toContainText('live simulation changed');
  expect((await state(page)).playing).toBe(true);
});

test('Poke selected stick is disabled during a replay and pokes nothing (#181)', async ({
  page,
}) => {
  // The drop scene records from the start; a fraction of a second is enough to replay.
  await expect
    .poll(async () => (await state(page)).replay.samples, { timeout: RELEASE_TIMEOUT_MS })
    .toBeGreaterThan(30);
  await page.getByRole('button', { name: 'Pause' }).click();
  const name = await page.evaluate(() => window.__stickPhysics!.sim!.sticks[0]!.name);
  await page.getByRole('combobox', { name: 'Friction of' }).selectOption(name);
  const pokeSelected = page.getByRole('button', { name: 'Poke selected stick' });
  await expect(pokeSelected).toBeEnabled();

  await page.getByRole('button', { name: /^Replay last/ }).click();
  await expect.poll(async () => (await state(page)).replay.active).toBe(true);
  await expect(pokeSelected).toBeDisabled();
  // No route through the panel pokes the live scene unseen: the test hook's poke is refused too.
  const status = page.locator('#trigger-status');
  const statusBefore = await status.textContent();
  const poked = await page.evaluate((n) => window.__stickPhysics!.triggers!.poke(n, 0), name);
  expect(poked).toBe(false);
  await expect(status).toHaveText(statusBefore ?? '');
  expect(await page.evaluate(() => window.__stickPhysics!.triggers!.lastPoke)).toBeUndefined();

  await page.getByRole('button', { name: 'Exit replay' }).click();
  await expect.poll(async () => (await state(page)).replay.active).toBe(false);
  await expect(pokeSelected).toBeEnabled();
});

test('a paused replay stays idle; Reset ends it and starts the recording over', async ({
  page,
}) => {
  // Long enough to still be playing when Pause replay is pressed: since #106 the replay runs in
  // the physics worker, and its controls show it one message after the click.
  await expect
    .poll(async () => (await state(page)).replay.samples, { timeout: RELEASE_TIMEOUT_MS })
    .toBeGreaterThan(240);
  const replayButton = page.getByRole('button', { name: /^Replay last/ });
  await replayButton.click();
  await page.getByRole('button', { name: 'Pause replay' }).click();
  await expect(page.getByRole('button', { name: 'Play replay' })).toBeVisible();
  // Render on demand (#44): nothing moves, so nothing redraws. The label is the page's prediction
  // (ADR 006): replay frames the worker sent before it applied the pause still arrive, each a new
  // shown time, and draw (#114). So count from once the worker has acknowledged the pause and one
  // display frame has passed: the app's frame callback runs before this one, so that frame has
  // drawn the frame the replay paused on. From there not a single draw is allowed.
  await waitForSynced(page);
  const frames = await page.evaluate(
    () =>
      new Promise<number | undefined>((resolve) =>
        requestAnimationFrame(() => resolve(window.__stickPhysics!.render?.frames)),
      ),
  );
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.__stickPhysics!.render?.frames)).toBe(frames);

  // R (Reset) with focus on the replay's own Play button, which then hides.
  await expect(page.getByRole('button', { name: 'Play replay' })).toBeFocused();
  await page.keyboard.press('r');
  await expect.poll(async () => (await state(page)).replay.active).toBe(false);
  await expect(page.locator('#replay-badge')).toBeHidden();
  // Focus lands on the replay button, not the page.
  await expect(replayButton).toBeFocused();
  expect((await state(page)).replay.samples).toBe(0);
});
