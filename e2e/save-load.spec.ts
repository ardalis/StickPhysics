import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { waitForSim } from './support/sim';

// Save, load and share (#16). Assertions read the loaded configuration through
// `window.__stickPhysics` and visible UI, never canvas pixels.

/** What a configuration restores, as the running app reports it. */
const configuration = (page: Page) =>
  page.evaluate(() => {
    const hook = window.__stickPhysics!;
    return {
      preset: hook.sim!.preset,
      surface: hook.sim!.surface,
      gravitySI: hook.sim!.gravitySI,
      stick: hook.sim!.stick.name,
      sticks: hook.builder!.sticks.map((s) => ({ id: s.id, size: s.size, held: s.held })),
    };
  });

const EXPECTED = {
  preset: 'builder',
  surface: 'carpet',
  gravitySI: 5,
  stick: 'Jumbo',
  sticks: [
    { id: 'stick-1', size: 'Jumbo', held: true },
    { id: 'stick-2', size: 'Jumbo', held: false },
  ],
};

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** Builds the configuration in {@link EXPECTED} through the UI. */
async function buildScene(page: Page): Promise<void> {
  await page.goto('./');
  await waitForSim(page);
  await page.getByRole('button', { name: 'Pause' }).click();
  await page.getByRole('combobox', { name: 'Scene' }).selectOption({ label: 'Stick bomb builder' });
  await page.getByRole('combobox', { name: 'Preset' }).selectOption('jumbo');
  await page.getByRole('combobox', { name: 'Surface' }).selectOption('carpet');
  const gravity = page.getByRole('spinbutton', { name: 'Gravity (m/s²)' });
  await gravity.fill('5');
  await gravity.press('Enter');
  const add = page.getByRole('button', { name: 'Add stick' });
  await add.click();
  await add.click();
  await page.getByRole('checkbox', { name: 'Hold in place' }).uncheck();
  await expect.poll(() => configuration(page)).toEqual(EXPECTED);
}

test('export a file, then import it into a fresh page', async ({ page }, testInfo) => {
  // Builds a scene, reloads and rebuilds it twice more: slower than one scene.
  test.slow();
  await buildScene(page);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export file' }).click();
  const file = testInfo.outputPath('scene.json');
  await (await download).saveAs(file);
  expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({
    format: 'stick-physics-scene',
    version: 4,
  });

  await page.reload();
  await waitForSim(page);
  expect((await configuration(page)).preset).toBe('drop');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import file' }).click();
  await (await chooser).setFiles(file);
  await expect(page.getByRole('status').filter({ hasText: 'Loaded scene.json.' })).toBeVisible();
  await expect.poll(() => configuration(page)).toEqual(EXPECTED);
  await expect(page.getByRole('combobox', { name: 'Surface' })).toHaveValue('carpet');
  // 5 m/s² is neither Earth nor Moon (#190).
  await expect(page.getByRole('combobox', { name: 'Gravity', exact: true })).toHaveValue('custom');
  // A preset stick loads as that preset, not as a custom stick with its values.
  await expect(page.getByRole('combobox', { name: 'Preset' })).toHaveValue('jumbo');

  // A broken file changes nothing and says why.
  const again = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import file' }).click();
  await (
    await again
  ).setFiles({
    name: 'bad.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"format":"stick-physics-scene","version":1,"preset":"moon"}'),
  });
  await expect(page.locator('#scene-file-error')).toContainText('bad.json could not be loaded.');
  expect(await configuration(page)).toEqual(EXPECTED);

  // Loading is one builder undo step: Undo returns to the fresh page's empty builder.
  await page.getByRole('button', { name: 'Undo' }).click();
  // (The sim hook's stick reads the first stick, so read the builder's directly.)
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.builder!.sticks.length))
    .toBe(0);
});

test('open a share link', async ({ page, context }) => {
  await buildScene(page);
  await page.getByRole('button', { name: 'Copy share link' }).click();
  const link = await page.getByRole('textbox', { name: 'Share link' }).inputValue();
  expect(link).toMatch(/#scene=[\w-]+$/);

  const other = await context.newPage();
  other.on('pageerror', (error) => errors.push(error.message));
  await other.goto(link);
  await waitForSim(other);
  await expect(
    other.getByRole('status').filter({ hasText: 'Loaded the shared scene.' }),
  ).toBeVisible();
  await expect.poll(() => configuration(other)).toEqual(EXPECTED);
  // The hash is dropped once loaded, so the address does not claim later edits.
  expect(new URL(other.url()).hash).toBe('');
});

test('a damaged share link shows an error and the default scene', async ({ page }) => {
  await page.goto('./#scene=not-a-real-scene');
  await waitForSim(page);
  await expect(page.locator('#scene-file-error')).toContainText(
    'The shared scene could not be loaded.',
  );
  expect((await configuration(page)).preset).toBe('drop');
});
