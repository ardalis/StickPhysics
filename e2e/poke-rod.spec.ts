import { expect, test, type Page } from '@playwright/test';
import { waitForSim } from './support/sim';

// The poke tool's rod (#125): it follows the mouse over the sticks, strikes on click, and the poke
// goes to the worker when it lands. Read through `window.__stickPhysics` (sim units: cm), never
// canvas pixels. Touch is covered in mobile.spec.ts.

/** The woven bomb loads armed from its shipped state; slow on CI all the same. */
const ARM_TIMEOUT_MS = 90_000;
/** The rod strikes in well under a second; CI may be slow. */
const STRIKE_TIMEOUT_MS = 10_000;
/** The rod's thrust from release to contact, ms (`STRIKE_TIMING.thrustMs`). */
const THRUST_MS = 70;

// The strike animates unless the visitor asks for reduced motion (tested below): pin the
// preference, since headless browsers do not all report the same default.
test.use({ reducedMotion: 'no-preference' });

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

const rod = (page: Page) =>
  page.evaluate(() => {
    const h = window.__stickPhysics!;
    return { ...h.render!.pokeRod, lastPoke: h.triggers!.lastPoke, frozen: h.sim!.frozen };
  });

/** Loads the woven bomb, armed and frozen (ADR 007), and turns the poke tool on. */
async function frozenBombWithPokeTool(page: Page) {
  await page.getByRole('combobox', { name: 'Scene' }).selectOption({ label: 'Woven bomb (3 × 3)' });
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const s = window.__stickPhysics!.sim!;
          return s.weavePhase === 'armed' && s.frozen;
        }),
      { timeout: ARM_TIMEOUT_MS },
    )
    .toBe(true);
  await page.getByRole('checkbox', { name: 'Poke tool' }).check();
}

/** Where a stick's segment is (sim cm) and shows on the page (px). */
const aimAt = (page: Page, stick: string, segment: number) =>
  page.evaluate(
    ([name, index]) => {
      const h = window.__stickPhysics!;
      const point = h.triggers!.segmentPosition(name, index)!;
      return { point, screen: h.camera!.project(point) };
    },
    [stick, segment] as const,
  );

/**
 * Checks the rod and the last poke every few ms in the page until stopped, and reports whether a
 * poke ever arrived before the rod had landed.
 */
async function watchStrike(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as {
      __strikeWatch?: { early: boolean; id: number };
    };
    const watch = { early: false, id: 0 };
    watch.id = window.setInterval(() => {
      const h = window.__stickPhysics!;
      const r = h.render!.pokeRod;
      if (h.triggers!.lastPoke && r.contacts === 0) watch.early = true;
    }, 4);
    w.__strikeWatch = watch;
  });
  return () =>
    page.evaluate(() => {
      const w = window as unknown as {
        __strikeWatch: { early: boolean; id: number };
      };
      window.clearInterval(w.__strikeWatch.id);
      return { early: w.__strikeWatch.early };
    });
}

test('the rod follows the mouse onto a stick, strikes on click, and pokes as it lands', async ({
  page,
}) => {
  test.setTimeout(ARM_TIMEOUT_MS + 2 * STRIKE_TIMEOUT_MS);
  await frozenBombWithPokeTool(page);
  expect((await rod(page)).phase).toBe('hidden');

  // Row-2's free end (segment 8: nothing crosses over it).
  const target = await aimAt(page, 'row-2', 8);
  await page.mouse.move(target.screen.x - 30, target.screen.y - 30);
  await page.mouse.move(target.screen.x, target.screen.y, { steps: 4 });
  await expect.poll(async () => (await rod(page)).phase).toBe('aiming');
  // The tip hovers just off the stick, where the click will land (1.2 cm off, the stick 1 cm wide).
  await expect
    .poll(async () => {
      const tip = (await rod(page)).tip;
      if (!tip) return Number.POSITIVE_INFINITY;
      const p = target.point;
      return Math.hypot(tip.x - p.x, tip.y - p.y, tip.z - p.z);
    })
    .toBeLessThan(2.5);

  // Render on demand (#44): a rod parked over a frozen bomb draws nothing more.
  const frames = () => page.evaluate(() => window.__stickPhysics!.render!.frames);
  await expect
    .poll(
      async () => {
        const before = await frames();
        await page.waitForTimeout(400);
        return (await frames()) - before;
      },
      { timeout: STRIKE_TIMEOUT_MS },
    )
    .toBe(0);
  expect((await rod(page)).frozen).toBe(true);

  // Click: the rod strikes, and the poke only goes once it has landed.
  const stop = await watchStrike(page);
  await page.mouse.click(target.screen.x, target.screen.y);
  await expect.poll(async () => (await rod(page)).lastPoke?.stick).toBe('row-2');
  await expect
    .poll(async () => (await rod(page)).phase, { timeout: STRIKE_TIMEOUT_MS })
    .not.toMatch(/striking|pushing|retracting/);
  const watched = await stop();
  expect(watched.early).toBe(false);
  // The poke went when the rod landed, a thrust after the click (timers in the page starve while
  // software WebGL draws, so the phases are not sampled; the strike times itself).
  expect((await rod(page)).lastThrustMs).toBeGreaterThanOrEqual(THRUST_MS);
  const after = await rod(page);
  expect(after.strikes).toBe(1);
  expect(after.contacts).toBe(1);
  // The poke thawed the bomb (ADR 007), exactly as a poke without the rod does.
  expect(after.frozen).toBe(false);
});

test('the rod goes when the mouse leaves the sticks or the tool goes off', async ({ page }) => {
  test.setTimeout(ARM_TIMEOUT_MS + STRIKE_TIMEOUT_MS);
  await frozenBombWithPokeTool(page);
  const target = await aimAt(page, 'row-2', 8);
  await page.mouse.move(target.screen.x, target.screen.y, { steps: 2 });
  await expect.poll(async () => (await rod(page)).phase).toBe('aiming');

  // Off the bomb, on the ground: the rod fades.
  await page.mouse.move(target.screen.x, target.screen.y + 200, { steps: 2 });
  await expect.poll(async () => (await rod(page)).phase).toBe('hidden');
  expect((await rod(page)).tip).toBeUndefined();

  await page.mouse.move(target.screen.x, target.screen.y, { steps: 2 });
  await expect.poll(async () => (await rod(page)).phase).toBe('aiming');
  await page.getByRole('checkbox', { name: 'Poke tool' }).uncheck();
  await expect.poll(async () => (await rod(page)).phase).toBe('hidden');
  // Nothing was poked on the way.
  expect((await rod(page)).lastPoke).toBeUndefined();
  expect((await rod(page)).strikes).toBe(0);
});

test('a drag aims the rod the way it will push, and the release pokes', async ({ page }) => {
  test.setTimeout(ARM_TIMEOUT_MS + STRIKE_TIMEOUT_MS);
  await frozenBombWithPokeTool(page);
  const target = await aimAt(page, 'row-2', 8);
  await page.mouse.move(target.screen.x, target.screen.y, { steps: 2 });
  await page.mouse.down();
  // Pressed, and drawn (the tip is known once a frame has placed it).
  await expect
    .poll(async () => {
      const r = await rod(page);
      return r.phase === 'pressed' && !!r.tip;
    })
    .toBe(true);
  const pressedTip = (await rod(page)).tip!;
  // Drag to the right: the push points right, so the rod comes from the left.
  await page.mouse.move(target.screen.x + 80, target.screen.y, { steps: 4 });
  await expect
    .poll(async () => {
      const tip = (await rod(page)).tip!;
      return Math.hypot(tip.x - pressedTip.x, tip.y - pressedTip.y, tip.z - pressedTip.z);
    })
    .toBeGreaterThan(0.5);
  await page.mouse.up();
  await expect.poll(async () => (await rod(page)).lastPoke?.stick).toBe('row-2');
  expect((await rod(page)).contacts).toBe(1);
});

test('"Poke selected stick" strikes with the rod too, even with the tool off', async ({ page }) => {
  test.setTimeout(ARM_TIMEOUT_MS + STRIKE_TIMEOUT_MS);
  await frozenBombWithPokeTool(page);
  await page.getByRole('checkbox', { name: 'Poke tool' }).uncheck();
  await page.getByRole('combobox', { name: 'Friction of' }).selectOption('row-2');
  const stop = await watchStrike(page);
  await page.getByRole('button', { name: 'Poke selected stick' }).click();
  await expect.poll(async () => (await rod(page)).lastPoke?.stick).toBe('row-2');
  await expect
    .poll(async () => (await rod(page)).phase, { timeout: STRIKE_TIMEOUT_MS })
    .toBe('hidden');
  const watched = await stop();
  expect(watched.early).toBe(false);
  expect((await rod(page)).lastThrustMs).toBeGreaterThanOrEqual(THRUST_MS);
  expect((await rod(page)).contacts).toBe(1);
});

test.describe('with reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });

  test('the rod does not travel: the poke goes on release and the rod fades', async ({ page }) => {
    test.setTimeout(ARM_TIMEOUT_MS + STRIKE_TIMEOUT_MS);
    await frozenBombWithPokeTool(page);
    const target = await aimAt(page, 'row-2', 8);
    await page.mouse.move(target.screen.x, target.screen.y, { steps: 2 });
    await expect.poll(async () => (await rod(page)).phase).toBe('aiming');
    const stop = await watchStrike(page);
    await page.mouse.click(target.screen.x, target.screen.y);
    await expect.poll(async () => (await rod(page)).lastPoke?.stick).toBe('row-2');
    await expect
      .poll(async () => (await rod(page)).phase, { timeout: STRIKE_TIMEOUT_MS })
      .not.toMatch(/pushing|retracting/);
    const watched = await stop();
    expect(watched.early).toBe(false);
    expect((await rod(page)).lastThrustMs).toBe(0);
    expect((await rod(page)).contacts).toBe(1);
  });
});

test('after a strike the page stops drawing again (render on demand)', async ({ page }) => {
  test.setTimeout(ARM_TIMEOUT_MS + 2 * STRIKE_TIMEOUT_MS);
  await frozenBombWithPokeTool(page);
  // Paused, the poke only sets velocities: nothing steps, so only the rod moves on screen.
  await page.getByRole('button', { name: 'Pause' }).click();
  const target = await aimAt(page, 'row-2', 8);
  await page.mouse.move(target.screen.x, target.screen.y, { steps: 2 });
  await page.mouse.click(target.screen.x, target.screen.y);
  await expect.poll(async () => (await rod(page)).lastPoke?.stick).toBe('row-2');
  // The rod lands, pulls back and returns to aim where the mouse still is.
  await expect
    .poll(async () => (await rod(page)).phase, { timeout: STRIKE_TIMEOUT_MS })
    .toBe('aiming');
  const frames = () => page.evaluate(() => window.__stickPhysics!.render!.frames);
  await expect
    .poll(
      async () => {
        const before = await frames();
        await page.waitForTimeout(400);
        return (await frames()) - before;
      },
      { timeout: STRIKE_TIMEOUT_MS },
    )
    .toBe(0);
});
