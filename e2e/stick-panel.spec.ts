import { expect, test, type Page } from '@playwright/test';

// Stick panel (#24). Assertions read the applied stick through `window.__stickPhysics` or the
// visible UI, never canvas pixels (see the `physics-testing` skill). Each test pauses the
// simulation first: a rebuild keeps play/pause, so the heavy stick physics does not slow the
// clicks down. Segment counts come from the hook, never hard-coded (#21 may change them).

const applied = (page: Page) =>
  page.evaluate(() => {
    const s = window.__stickPhysics!.sim!;
    const segment = s.bodies[0]!;
    return {
      stick: s.stick,
      frameCount: s.frameCount,
      playing: s.playing,
      bodyCount: s.bodies.length,
      /** Overall length from the built segments, cm. */
      builtLength: 2 * segment.halfExtents.x * s.bodies.length,
      builtWidth: 2 * segment.halfExtents.z,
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
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics?.physics), { timeout: 15_000 })
    .toBe('ready');
  await page.getByRole('button', { name: 'Pause' }).click();
  await expect(page.getByRole('button', { name: 'Play' })).toBeVisible();
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

test('selecting each preset rebuilds the stick with it', async ({ page }) => {
  const preset = page.getByRole('combobox', { name: 'Preset' });
  await expect(preset).toBeEnabled();
  await expect(preset).toHaveValue('standard');
  const panel = page.getByRole('region', { name: 'Stick' });
  // A saved state cannot fit a rebuilt stick: applying one drops it, and Reset goes to its start.
  await page.getByRole('button', { name: 'Save state' }).click();
  await expect(page.locator('#reset-target')).toHaveText(/^Reset returns to the state saved/);

  for (const [id, name, dims] of [
    ['jumbo', 'Jumbo', '150 × 18 × 1.8 mm'],
    ['mini', 'Mini', '65 × 6 × 1.5 mm'],
    ['standard', 'Standard', '114 × 10 × 2 mm'],
  ] as const) {
    await preset.selectOption(id);
    await expect.poll(async () => (await applied(page)).stick.name).toBe(name);
    const state = await applied(page);
    expect(state.bodyCount).toBe(state.stick.segmentCount);
    expect(state.builtLength).toBeCloseTo(state.stick.lengthMm / 10, 4); // mm → cm
    expect(state.builtWidth).toBeCloseTo(state.stick.widthMm / 10, 4);
    expect(state.frameCount).toBe(0); // a fresh scene
    expect(state.playing).toBe(false); // play/pause carries over
    expect(await page.evaluate(() => window.__stickPhysics!.sim!.savedTime)).toBeUndefined();
    await expect(page.locator('#reset-target')).toHaveText('Reset returns to the start.');
    await expect(panel.locator('#stick-dimensions')).toHaveText(dims);
    // The fields (inside the closed "Edit values" disclosure) now hold the preset's values.
    await expect(page.locator('#stick-lengthMm')).toHaveValue(String(state.stick.lengthMm));
  }
});

test('the scene preset and the stick choice each survive the rebuild of the other', async ({
  page,
}) => {
  const hook = () =>
    page.evaluate(() => {
      const s = window.__stickPhysics!.sim!;
      return { preset: s.preset, stick: s.stick.name, pressPoints: s.pressPoints.length };
    });
  await page.getByRole('combobox', { name: 'Preset' }).selectOption('mini');
  await expect.poll(async () => (await hook()).stick).toBe('Mini');
  await page.getByRole('combobox', { name: 'Scene' }).selectOption('three-point-bend');
  await expect.poll(hook).toEqual({ preset: 'three-point-bend', stick: 'Mini', pressPoints: 3 });
  await page.getByRole('combobox', { name: 'Preset' }).selectOption('jumbo');
  await expect.poll(hook).toEqual({ preset: 'three-point-bend', stick: 'Jumbo', pressPoints: 3 });
});

test('an edited value applies as a custom stick; an invalid one shows an error', async ({
  page,
}) => {
  await page.getByText('Edit values').press('Enter'); // the disclosure opens from the keyboard
  const length = page.getByRole('spinbutton', { name: 'Length (mm)' });
  await length.fill('130');
  await expect(page.getByText('Changes not applied yet.')).toBeVisible();
  await length.press('Enter'); // keyboard submit, same as Apply

  await expect.poll(async () => (await applied(page)).stick.lengthMm).toBe(130);
  const custom = await applied(page);
  expect(custom.stick).toMatchObject({ name: 'Custom', widthMm: 10, thicknessMm: 2 });
  expect(custom.builtLength).toBeCloseTo(13, 4);
  await expect(page.getByRole('combobox', { name: 'Preset' })).toHaveValue('custom');
  await expect(
    page.getByRole('status').filter({ hasText: /^Applied the custom stick/ }),
  ).toBeVisible();

  // Past the 5 mm limit: rejected with a message next to the field, and not applied.
  const thickness = page.getByRole('spinbutton', { name: 'Thickness (mm)' });
  await thickness.fill('12');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(thickness).toHaveAttribute('aria-invalid', 'true');
  await expect(thickness).toHaveAccessibleDescription('Thickness must be between 0.5 and 5 mm.');
  await expect(thickness).toBeFocused();
  expect((await applied(page)).stick.thicknessMm).toBe(2);

  // Fixing it clears the error as it is typed; Revert restores the applied values.
  await thickness.fill('1.5');
  await expect(thickness).toHaveAttribute('aria-invalid', 'false');
  await page.getByRole('button', { name: 'Revert' }).click();
  await expect(thickness).toHaveValue('2');
  expect((await applied(page)).stick.thicknessMm).toBe(2);
});

test('the fields carry the limits, and a stick too stiff to simulate is refused (#41)', async ({
  page,
}) => {
  await page.getByText('Edit values').click();
  const length = page.getByRole('spinbutton', { name: 'Length (mm)' });
  const thickness = page.getByRole('spinbutton', { name: 'Thickness (mm)' });
  await expect(length).toHaveAttribute('min', '40');
  await expect(length).toHaveAttribute('max', '300');
  await expect(thickness).toHaveAttribute('min', '0.5');
  await expect(thickness).toHaveAttribute('max', '5');
  await expect(page.getByRole('spinbutton', { name: 'Restitution' })).toHaveAttribute('max', '0.9');
  // The end radius's max follows the width (r ≤ w/2).
  const endRadius = page.getByRole('spinbutton', { name: 'End radius (mm)' });
  await expect(endRadius).toHaveAttribute('max', '5');
  await page.getByRole('spinbutton', { name: 'Width (mm)' }).fill('12');
  await expect(endRadius).toHaveAttribute('max', '6');

  // The issue's example: far out of range, refused with the limits stated.
  await length.fill('1e9');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(length).toHaveAccessibleDescription('Length must be between 40 and 300 mm.');
  await expect(
    page.getByRole('status').filter({ hasText: /^Fix the highlighted value/ }),
  ).toBeVisible();

  // Every field in range, but a 40 mm birch stick 4 mm thick is too stiff for the 3840 Hz step.
  await length.fill('40');
  await thickness.fill('4');
  await page.getByRole('button', { name: 'Apply' }).click();
  const tooStiff =
    /^Thickness must be at most 3\.1 mm for this length, Young's modulus and density/;
  await expect(length).toHaveAccessibleDescription(tooStiff);
  await expect(thickness).toHaveAccessibleDescription(tooStiff);
  expect((await applied(page)).stick.name).toBe('Standard');

  // At the limit it offers, the stick applies.
  await thickness.fill('3.1');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect.poll(async () => (await applied(page)).stick.thicknessMm).toBe(3.1);
  const state = await applied(page);
  expect(state.stick).toMatchObject({ name: 'Custom', lengthMm: 40 });
  expect(state.bodyCount).toBe(state.stick.segmentCount);
});
