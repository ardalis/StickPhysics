import { expect, test, type Page } from '@playwright/test';
import { waitForSim } from './support/sim';

// A settled scene is frozen (#131, ADR 007): the woven bomb loads already armed and perfectly
// still, and outside debug mode a bomb that has to settle first never moves on screen. Read
// through `window.__stickPhysics` (sim units: cm, s), never canvas pixels.

/** Arming from a shipped state is immediate; one that settles is ≈ 3 s of sim time, slow on CI. */
const ARM_TIMEOUT_MS = 90_000;
/** The release itself takes a few frames of sim time. */
const RELEASE_TIMEOUT_MS = 30_000;
/** Display frames watched for a frozen bomb to stay still. */
const STILL_FRAMES = 30;
/** A gravity, m/s², for which no woven bomb state ships: that bomb settles when loaded. */
const UNBAKED_GRAVITY = '9.5';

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

const bomb = (page: Page) =>
  page.evaluate(() => {
    const s = window.__stickPhysics!.sim!;
    return {
      preset: s.preset,
      weavePhase: s.weavePhase,
      frozen: s.frozen,
      preparing: s.preparing,
      frameCount: s.frameCount,
      elastic: s.sticks.reduce((sum, x) => sum + x.elasticEnergy, 0),
      positions: s.bodies.map((b) => [b.position.x, b.position.y, b.position.z]),
      status: document.querySelector('#trigger-status')?.textContent ?? '',
    };
  });

async function selectWovenBomb(page: Page) {
  await page.getByRole('combobox', { name: 'Scene' }).selectOption({ label: 'Woven bomb (3 × 3)' });
}

test('the woven bomb loads armed and frozen, stays still, and a poke sets it off', async ({
  page,
}) => {
  test.setTimeout(ARM_TIMEOUT_MS + RELEASE_TIMEOUT_MS);
  await selectWovenBomb(page);
  await expect
    .poll(async () => {
      const b = await bomb(page);
      return b.preset === 'basket-weave' && b.weavePhase === 'armed' && b.frozen;
    })
    .toBe(true);

  // Across display frames: the same frame count (no physics step) and bit-identical poses.
  const samples = await page.evaluate(
    (frames) =>
      new Promise<{ frameCount: number; positions: number[][] }[]>((resolve) => {
        const out: { frameCount: number; positions: number[][] }[] = [];
        const sample = () => {
          const s = window.__stickPhysics!.sim!;
          out.push({
            frameCount: s.frameCount,
            positions: s.bodies.map((b) => [b.position.x, b.position.y, b.position.z]),
          });
          if (out.length < frames) requestAnimationFrame(sample);
          else resolve(out);
        };
        requestAnimationFrame(sample);
      }),
    STILL_FRAMES,
  );
  for (const s of samples) {
    expect(s.frameCount).toBe(samples[0]!.frameCount);
    expect(s.positions).toEqual(samples[0]!.positions);
  }
  const armed = await bomb(page);
  expect(armed.elastic).toBeGreaterThan(1000); // ≈ 118 mJ = 1180 sim units

  // A poke thaws it and it goes off.
  expect(await page.evaluate(() => window.__stickPhysics!.triggers!.poke('row-2', 4))).toBe(true);
  await expect
    .poll(async () => (await bomb(page)).elastic, { timeout: RELEASE_TIMEOUT_MS })
    .toBeLessThan(0.05 * armed.elastic);
});

test('the Arrowhead loads armed and frozen from its shipped state, and a poke sets it off (#121)', async ({
  page,
}) => {
  test.setTimeout(ARM_TIMEOUT_MS + RELEASE_TIMEOUT_MS);
  await page
    .getByRole('combobox', { name: 'Scene' })
    .selectOption({ label: 'Arrowhead bomb (5 sticks)' });
  await expect
    .poll(
      async () => {
        const b = await bomb(page);
        return b.preset === 'arrowhead' && b.weavePhase === 'armed' && b.frozen;
      },
      { timeout: ARM_TIMEOUT_MS },
    )
    .toBe(true);
  const armed = await bomb(page);
  expect(armed.positions).toHaveLength(5 * 9); // five sticks of nine segments
  expect(armed.elastic).toBeGreaterThan(1500); // ≈ 222 mJ = 2220 sim units

  // The right stick at its middle (a 10 mN·s poke sets it off at every segment of it, headless:
  // `arrowhead-bomb.test.ts`).
  expect(await page.evaluate(() => window.__stickPhysics!.triggers!.poke('right', 4))).toBe(true);
  await expect
    .poll(async () => (await bomb(page)).elastic, { timeout: RELEASE_TIMEOUT_MS })
    .toBeLessThan(0.05 * armed.elastic);
});

test('the X-Wing loads armed and frozen from its shipped state, and a poke sets it off (#122)', async ({
  page,
}) => {
  test.setTimeout(ARM_TIMEOUT_MS + RELEASE_TIMEOUT_MS);
  await page
    .getByRole('combobox', { name: 'Scene' })
    .selectOption({ label: 'X-Wing bomb (5 sticks)' });
  await expect
    .poll(
      async () => {
        const b = await bomb(page);
        return b.preset === 'x-wing' && b.weavePhase === 'armed' && b.frozen;
      },
      { timeout: ARM_TIMEOUT_MS },
    )
    .toBe(true);
  const armed = await bomb(page);
  expect(armed.positions).toHaveLength(5 * 9); // five sticks of nine segments
  expect(armed.elastic).toBeGreaterThan(800); // ≈ 117 mJ = 1170 sim units

  // The centre crossing: the one place a 10 mN·s poke sets it off (`x-wing-bomb.test.ts`).
  expect(await page.evaluate(() => window.__stickPhysics!.triggers!.poke('centre', 4))).toBe(true);
  await expect
    .poll(async () => (await bomb(page)).elastic, { timeout: RELEASE_TIMEOUT_MS })
    .toBeLessThan(0.05 * armed.elastic);
});

test('the 4-stick bomb loads armed and frozen from its shipped state, and a poke sets it off (#120)', async ({
  page,
}) => {
  test.setTimeout(ARM_TIMEOUT_MS + RELEASE_TIMEOUT_MS);
  await page.getByRole('combobox', { name: 'Scene' }).selectOption({ label: '4-stick bomb' });
  await expect
    .poll(
      async () => {
        const b = await bomb(page);
        return b.preset === 'four-stick' && b.weavePhase === 'armed' && b.frozen;
      },
      { timeout: ARM_TIMEOUT_MS },
    )
    .toBe(true);
  const armed = await bomb(page);
  expect(armed.positions).toHaveLength(4 * 9); // four sticks of nine segments
  expect(armed.elastic).toBeGreaterThan(1000); // ≈ 149 mJ = 1490 sim units

  // The top bar's middle, where it lies over `rising`'s top end (`four-stick-bomb.test.ts`).
  expect(await page.evaluate(() => window.__stickPhysics!.triggers!.poke('top-bar', 4))).toBe(true);
  await expect
    .poll(async () => (await bomb(page)).elastic, { timeout: RELEASE_TIMEOUT_MS })
    .toBeLessThan(0.05 * armed.elastic);
});

test('outside debug mode a bomb that has to settle never moves on screen; debug mode shows it', async ({
  page,
}) => {
  test.setTimeout(2 * ARM_TIMEOUT_MS);
  await page.getByRole('spinbutton', { name: 'Gravity (m/s²)' }).fill(UNBAKED_GRAVITY);
  await page.getByRole('spinbutton', { name: 'Gravity (m/s²)' }).press('Enter');
  await selectWovenBomb(page);

  // While it prepares, the poses shown stay those it was built in.
  let first: number[][] | undefined;
  let sawPreparing = false;
  let sawStatus = false;
  await expect
    .poll(
      async () => {
        const b = await bomb(page);
        if (b.preset !== 'basket-weave') return 'not built';
        if (b.preparing) {
          sawPreparing = true;
          if (b.status === 'Preparing the bomb…') sawStatus = true;
          first ??= b.positions;
          expect(b.positions).toEqual(first);
        }
        return b.weavePhase === 'armed' && b.frozen ? 'armed' : b.weavePhase;
      },
      { timeout: ARM_TIMEOUT_MS, intervals: [50] },
    )
    .toBe('armed');
  expect(sawPreparing).toBe(true);
  expect(sawStatus).toBe(true);
  await expect(page.locator('#trigger-status')).toHaveText(/^The bomb is armed/);

  // Debug mode: Settle runs where it can be seen. Another gravity, so nothing is remembered.
  await page.getByRole('checkbox', { name: 'Show debug overlay' }).check();
  await page.getByRole('spinbutton', { name: 'Gravity (m/s²)' }).fill('9.6');
  await page.getByRole('spinbutton', { name: 'Gravity (m/s²)' }).press('Enter');
  await page.getByRole('combobox', { name: 'Scene' }).selectOption({ label: 'Drop a stick' });
  await expect.poll(async () => (await bomb(page)).preset).toBe('drop');
  await selectWovenBomb(page);
  let moved = false;
  let shown: number[][] | undefined;
  await expect
    .poll(
      async () => {
        const b = await bomb(page);
        if (b.preset !== 'basket-weave') return 'not built';
        expect(b.preparing).toBe(false);
        if (b.weavePhase === 'loading') {
          if (shown && JSON.stringify(shown) !== JSON.stringify(b.positions)) moved = true;
          shown = b.positions;
        }
        return moved || b.weavePhase !== 'loading';
      },
      { timeout: ARM_TIMEOUT_MS, intervals: [100] },
    )
    .toBe(true);
  expect(moved).toBe(true);
});
