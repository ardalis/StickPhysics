import { expect, test, type Page } from '@playwright/test';
import { waitForSim, waitForSynced } from './support/sim';

// The block tower game (#176). Assertions read simulation state through `window.__stickPhysics`
// and the visible status line, never canvas pixels (see the `physics-testing` skill).

// 54 blocks run at about half real time headless on a fast core; CI may be several times slower.
const PULL_TIMEOUT_MS = 60_000;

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

const bodyNames = (page: Page) =>
  page.evaluate(() => window.__stickPhysics!.sim!.bodies.map((b) => b.name));

test('the block tower stands 54 blocks high and counts a block poked off the top', async ({
  page,
}) => {
  test.setTimeout(PULL_TIMEOUT_MS + 30_000);
  await page
    .getByRole('combobox', { name: 'Scene' })
    .selectOption({ label: 'Block tower game (54 blocks)' });
  await expect.poll(async () => (await bodyNames(page)).length).toBe(54);

  const names = await bodyNames(page);
  expect(names[0]).toBe('level-1/block-1/segment-0');
  expect(names.at(-1)).toBe('level-18/block-3/segment-0');

  const status = page.locator('#game-status');
  await expect(status).toHaveText('0 blocks pulled. The tower is standing.');

  // The top level lies along z: poke its middle block off along +z (the hook pokes the block's
  // centre with the slider's impulse), poke after poke as a player would, until it is out.
  await expect
    .poll(
      async () => {
        await page.evaluate(() =>
          window.__stickPhysics!.triggers!.poke('level-18/block-2', 0, { x: 0, y: 0, z: 1 }),
        );
        await waitForSynced(page);
        return status.textContent();
      },
      { timeout: PULL_TIMEOUT_MS, intervals: [1_000] },
    )
    .toBe('1 block pulled. The tower is standing.');

  // Reset simulation rebuilds the tower and starts the count again.
  await page.getByRole('button', { name: 'Reset simulation' }).click();
  await expect(status).toHaveText('0 blocks pulled. The tower is standing.');
});

test('the block tower can be played with the keyboard alone (#178)', async ({ page }) => {
  test.setTimeout(PULL_TIMEOUT_MS + 70_000);
  const pullBlock = page.getByRole('group', { name: 'Pull a block' });
  // Only the block tower has blocks to pull.
  await expect(pullBlock).toBeHidden();

  const sceneSelect = page.getByRole('combobox', { name: 'Scene' });
  await sceneSelect.focus();
  await page.keyboard.press('End'); // the block tower is the last scene
  await expect(sceneSelect).toHaveValue('block-tower');
  await expect.poll(async () => (await bodyNames(page)).length).toBe(54);
  await expect(pullBlock).toBeVisible();

  const level = pullBlock.getByRole('combobox', { name: 'Level' });
  const block = pullBlock.getByRole('combobox', { name: 'Block' });
  // Choose the top level's middle block with arrow keys: from the bottom level back up.
  await level.focus();
  await page.keyboard.press('End');
  await expect(level).toHaveValue('1');
  await page.keyboard.press('Home');
  await expect(level).toHaveValue('18');
  await page.keyboard.press('Tab');
  await expect(block).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await expect(block).toHaveValue('2');
  // Level 18 lies along z, which the starting view sees running toward you and to the left.
  await expect(block.locator('option:checked')).toHaveText('2 (middle)');

  const toward = pullBlock.getByRole('button', { name: 'Push toward you and left' });
  await page.keyboard.press('Tab'); // Push away from you
  await page.keyboard.press('Tab');
  await expect(toward).toBeFocused();

  const status = page.locator('#game-status');
  await expect(status).toHaveText('0 blocks pulled. The tower is standing.');
  await expect
    .poll(
      async () => {
        await page.keyboard.press('Enter');
        await waitForSynced(page);
        return status.textContent();
      },
      { timeout: PULL_TIMEOUT_MS, intervals: [1_000] },
    )
    .toBe('1 block pulled. The tower is standing.');
  // The poke went to the chosen block, pushed toward the starting view (+z on the top level).
  const lastPoke = await page.evaluate(() => window.__stickPhysics!.triggers!.lastPoke);
  expect(lastPoke?.stick).toBe('level-18/block-2');
  const z = await page.evaluate(
    () => window.__stickPhysics!.triggers!.segmentPosition('level-18/block-2', 0)!.z,
  );
  expect(z).toBeGreaterThan(0);

  // A replay shows recorded poses: nothing to push there.
  const replay = page.getByRole('button', { name: 'Replay last 10 s' });
  await expect(replay).toHaveAttribute('aria-disabled', 'false', { timeout: 40_000 });
  await replay.click();
  await expect(toward).toBeDisabled();
  await page.getByRole('button', { name: 'Exit replay' }).click();
  await expect(toward).toBeEnabled();

  // Back in another scene the controls go away again, and focus goes back to the Scene select.
  await toward.focus();
  await sceneSelect.selectOption({ index: 0 });
  await expect(pullBlock).toBeHidden();
  await expect(sceneSelect).toBeFocused();
});

test('a Poke-tool click on a tower block slides it along its length (#191)', async ({ page }) => {
  test.setTimeout(PULL_TIMEOUT_MS);
  await page
    .getByRole('combobox', { name: 'Scene' })
    .selectOption({ label: 'Block tower game (54 blocks)' });
  await expect.poll(async () => (await bodyNames(page)).length).toBe(54);
  await page.getByRole('checkbox', { name: 'Poke tool' }).check();

  // Level 9 lies along x; its middle block's +x end faces the starting view. Click that end, as a
  // player would: the view ray points down into the tower and across the block (#191).
  const block = 'level-9/block-2';
  const position = () =>
    page.evaluate(
      (name) => window.__stickPhysics!.sim!.bodies.find((b) => b.name === name)!.position,
      `${block}/segment-0`,
    );
  const start = await position();
  const screen = await page.evaluate(
    (p) => window.__stickPhysics!.camera!.project({ x: p.x + 3.6, y: p.y, z: p.z }),
    start,
  );
  await page.mouse.click(screen.x, screen.y);
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.triggers!.lastPoke?.stick))
    .toBe(block);

  // One default poke slides it several millimetres along −x (away from the view), on its level.
  await expect
    .poll(async () => start.x - (await position()).x, { timeout: 15_000 })
    .toBeGreaterThan(0.5);
  const end = await position();
  expect(Math.abs(end.z - start.z)).toBeLessThan(0.2);
  expect(Math.abs(end.y - start.y)).toBeLessThan(0.1);
});
