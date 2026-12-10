import { expect, test, type Page } from '@playwright/test';
import { EMPTY_SCENE, addStick } from '../src/sim/scene-description';
import { serializeSceneFile } from '../src/sim/scene-file';
import { STICK_PRESETS } from '../src/sim/stick-definition';
import { MOON_GRAVITY_SI } from '../src/sim/units';
import { waitForSim } from './support/sim';

// Loads the physics worker refuses to build after they passed the page's checks (#128): whatever
// asked for the load takes it back and says why in its own panel, and the running scene runs on.
// Real refusals where there is one (a woven bomb of sticks too wide to weave, since #119);
// otherwise forced through the test hook (`debug.failPhysics('load')` refuses the next load).

/** The woven bomb loads armed from a shipped state; CI may be slow all the same. */
const ARM_TIMEOUT_MS = 90_000;

/** 114 × 30 × 2 mm: too wide to weave into the woven bomb (planned at 33.7°, over 30°). */
const WIDE_STICK = {
  ...STICK_PRESETS.standard,
  name: 'Custom',
  widthMm: 30,
  endRadiusMm: 15,
};

/** The errors a refusal logs on purpose (the original message goes to the console). */
const EXPECTED_ERRORS = [
  /StickPhysics: the .*scene could not be built/,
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
});

test.afterEach(() => {
  expect(errors.filter((e) => !EXPECTED_ERRORS.some((pattern) => pattern.test(e)))).toEqual([]);
});

const sim = (page: Page) =>
  page.evaluate(() => {
    const h = window.__stickPhysics!;
    return {
      preset: h.sim!.preset,
      stickWidthMm: h.sim!.stick.widthMm,
      gravitySI: h.sim!.gravitySI,
      surface: h.sim!.surface,
      builderSticks: h.builder!.sticks.map((s) => s.id),
      pressX: h.sim!.pressPoints.map((p) => p.x),
    };
  });

const refuseNextLoad = (page: Page) =>
  page.evaluate(() => window.__stickPhysics!.debug!.failPhysics('load'));

const scene = (page: Page) => page.getByRole('combobox', { name: 'Scene' });

test('Apply of a stick the woven bomb cannot weave is refused, and the old stick comes back', async ({
  page,
}) => {
  test.setTimeout(ARM_TIMEOUT_MS + 30_000);
  await scene(page).selectOption({ label: 'Woven bomb (3 × 3)' });
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.sim!.weavePhase), {
      timeout: ARM_TIMEOUT_MS,
    })
    .toBe('armed');

  await page.getByText('Edit values').press('Enter');
  await page.getByRole('spinbutton', { name: 'Width (mm)' }).fill(String(WIDE_STICK.widthMm));
  await page.getByRole('button', { name: 'Apply' }).click();

  await expect(page.locator('#stick-status')).toHaveText(
    /^The stick was not applied: .+\. The standard stick is back\.$/,
  );
  await expect(page.getByRole('combobox', { name: 'Preset' })).toHaveValue('standard');
  await expect(page.getByRole('spinbutton', { name: 'Width (mm)' })).toHaveValue('10');
  // The woven bomb runs on, with the stick it had.
  const s = await sim(page);
  expect(s.preset).toBe('basket-weave');
  expect(s.stickWidthMm).toBe(10);
  await expect(scene(page)).toHaveValue('basket-weave');
});

test('an imported file the worker cannot build changes nothing, and says so', async ({ page }) => {
  const before = await sim(page);
  expect(before.preset).toBe('drop');
  const file = serializeSceneFile({
    preset: 'basket-weave',
    stick: WIDE_STICK,
    settings: { surface: 'carpet', gravitySI: MOON_GRAVITY_SI },
    description: addStick(EMPTY_SCENE, STICK_PRESETS.jumbo).scene,
    pressLayout: undefined,
  });
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import file' }).click();
  await (
    await chooser
  ).setFiles({ name: 'too-wide.json', mimeType: 'application/json', buffer: Buffer.from(file) });

  await expect(page.locator('#scene-file-error')).toContainText(
    'The loaded scene could not be built; nothing was changed.',
  );
  // Every panel is back on the running scene, and the builder lists no sticks it did not have.
  await expect(scene(page)).toHaveValue('drop');
  await expect(page.getByRole('combobox', { name: 'Preset' })).toHaveValue('standard');
  await expect(page.getByRole('combobox', { name: 'Surface' })).toHaveValue('table');
  await expect(page.getByRole('spinbutton', { name: 'Gravity (m/s²)' })).toHaveValue('9.81');
  await expect(page.getByRole('combobox', { name: 'Gravity', exact: true })).toHaveValue('earth');
  expect(await sim(page)).toEqual(before);
});

test('a scene choice the worker refuses goes back to the scene that runs', async ({ page }) => {
  await refuseNextLoad(page);
  await scene(page).selectOption({ label: 'Three-point bend' });
  await expect(page.locator('#status')).toHaveText(
    /^The Three-point bend scene could not be built \(.+\)\. Drop a stick is still running\.$/,
  );
  await expect(scene(page)).toHaveValue('drop');
  expect((await sim(page)).preset).toBe('drop');
  // The next choice builds as usual.
  await scene(page).selectOption({ label: 'Three-point bend' });
  await expect.poll(async () => (await sim(page)).preset).toBe('three-point-bend');
});

test('a press layout edit the worker refuses keeps the layout that built', async ({ page }) => {
  await scene(page).selectOption({ label: 'Three-point bend' });
  await expect.poll(async () => (await sim(page)).preset).toBe('three-point-bend');
  const built = (await sim(page)).pressX;

  await refuseNextLoad(page);
  await page.getByRole('spinbutton', { name: 'Centre press along the stick' }).fill('15');
  await expect(page.locator('#press-layout-error')).toContainText(
    'Not applied: StickPhysics test failure',
  );
  expect((await sim(page)).pressX).toEqual(built);
  // The layout that built is still the user's: the next build (a stick preset) does not move
  // the centre press to the refused 15 mm.
  await page.getByRole('combobox', { name: 'Preset' }).selectOption('jumbo');
  await expect.poll(async () => (await sim(page)).stickWidthMm).toBe(STICK_PRESETS.jumbo.widthMm);
  const centre = (await sim(page)).pressX[2]!;
  expect(Math.abs(centre - 1.5)).toBeGreaterThan(0.1);
});

test('when two loads in a row are refused, the panels go back to what built', async ({ page }) => {
  await refuseNextLoad(page);
  await refuseNextLoad(page);
  // Two stick presets chosen in one go: the second replaces the first, and both are refused.
  await page.evaluate(() => {
    const select = document.querySelector<HTMLSelectElement>('#stick-preset')!;
    for (const id of ['jumbo', 'mini']) {
      select.value = id;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  await expect(page.locator('#stick-status')).toHaveText(
    /^The stick was not applied: StickPhysics test failure[^.]*\. The standard stick is back\.$/,
  );
  // Not jumbo (what the panel showed when "mini" was sent): the standard stick that built.
  await expect(page.getByRole('combobox', { name: 'Preset' })).toHaveValue('standard');
  expect((await sim(page)).stickWidthMm).toBe(STICK_PRESETS.standard.widthMm);
});

test.describe('the builder', () => {
  test.beforeEach(async ({ page }) => {
    await scene(page).selectOption({ label: 'Stick bomb builder' });
    await expect(page.getByRole('heading', { name: 'Build' })).toBeVisible();
  });

  test('a refused edit is still taken back', async ({ page }) => {
    const add = page.getByRole('button', { name: 'Add stick' });
    await add.click();
    await expect.poll(async () => (await sim(page)).builderSticks).toEqual(['stick-1']);
    await refuseNextLoad(page);
    await add.click();
    await expect(page.getByText(/^Not applied: StickPhysics test failure/)).toBeVisible();
    expect((await sim(page)).builderSticks).toEqual(['stick-1']);
  });

  test('choosing the builder again, refused, takes back no earlier edit', async ({ page }) => {
    await page.getByRole('button', { name: 'Add stick' }).click();
    await expect.poll(async () => (await sim(page)).builderSticks).toEqual(['stick-1']);
    await scene(page).selectOption({ label: 'Drop a stick' });
    await expect.poll(async () => (await sim(page)).preset).toBe('drop');

    await refuseNextLoad(page);
    await scene(page).selectOption({ label: 'Stick bomb builder' });
    await expect(page.locator('#status')).toHaveText(/Stick bomb builder scene could not be built/);
    await expect(scene(page)).toHaveValue('drop');
    // The stick added before is still the builder's.
    expect((await sim(page)).builderSticks).toEqual(['stick-1']);
  });
});
