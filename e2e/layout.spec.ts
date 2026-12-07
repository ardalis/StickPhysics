import { expect, test, type Page } from '@playwright/test';
import { waitForSim } from './support/sim';

// Wide-screen panel layout (#115): the scene settings panel (top left) stops above the simulation
// controls (bottom left) however tall those are, and scrolls instead of hiding its last controls
// behind them. Phones show one panel at a time in a drawer (e2e/mobile.spec.ts).

/** The gap style.css keeps between the two panels, px (0.5rem). */
const PANEL_GAP_PX = 8;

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

const settings = (page: Page) => page.getByRole('region', { name: 'Scene settings' });
const sim = (page: Page) => page.getByRole('region', { name: 'Simulation controls' });

/** How far the settings panel's bottom edge is above the simulation panel's top edge, px. */
async function gapAbove(page: Page): Promise<number> {
  const top = await settings(page).boundingBox();
  const bottom = await sim(page).boundingBox();
  if (!top || !bottom) throw new Error('a panel is not rendered');
  return bottom.y - (top.y + top.height);
}

for (const size of [
  { width: 1280, height: 720 },
  { width: 1024, height: 600 },
]) {
  test(`at ${size.width}×${size.height} the settings panel stops above the simulation controls`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await page.goto('./');
    await waitForSim(page);

    await expect.poll(() => gapAbove(page)).toBeGreaterThanOrEqual(PANEL_GAP_PX - 1);
    // The window is short enough that the settings panel scrolls; otherwise this checks nothing.
    expect(await settings(page).evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

    // Its lower controls, down to the last one, are reached by scrolling it and are then
    // clickable (a trial click fails if anything covers them) and above the simulation panel.
    const simTop = (await sim(page).boundingBox())!.y;
    for (const control of [
      page.getByRole('spinbutton', { name: /Gravity/ }),
      page.getByRole('button', { name: 'Reset view' }),
      page.getByRole('button', { name: 'Copy share link' }),
    ]) {
      await control.scrollIntoViewIfNeeded();
      await control.click({ trial: true });
      const box = (await control.boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(simTop);
    }
  });
}

/** The settings panel's floor on a short window (#137), px: an 8rem box. */
const SETTINGS_FLOOR_PX = 128;

// Very short desktop windows (#137): the simulation controls scroll instead of covering the
// settings panel, which keeps at least its floor (or half the height, once even that does not
// fit). Every control of both panels is still reached by scrolling its panel.
for (const size of [
  { width: 1024, height: 320, settingsAtLeast: SETTINGS_FLOOR_PX },
  // Half the height less a 1rem margin and half the 0.5rem gap.
  { width: 1024, height: 240, settingsAtLeast: 240 / 2 - 20 },
]) {
  test(`at ${size.width}×${size.height} both panels keep room and every control is reachable (#137)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: size.width, height: size.height });
    await page.goto('./');
    await waitForSim(page);

    await expect.poll(() => gapAbove(page)).toBeGreaterThanOrEqual(PANEL_GAP_PX - 1);
    expect((await settings(page).boundingBox())!.height).toBeGreaterThanOrEqual(
      size.settingsAtLeast - 1,
    );
    // Both panels are capped and scroll, and the simulation panel stays inside the window.
    for (const panel of [settings(page), sim(page)]) {
      expect(await panel.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    }
    const simBox = (await sim(page).boundingBox())!;
    expect(simBox.y + simBox.height).toBeLessThanOrEqual(size.height);

    // Every control of the simulation panel, then the settings panel's last ones, is reached by
    // scrolling its own panel, and is then on top at its centre (nothing covers it) and inside its
    // panel's box. A hit test, not a trial click: Step is aria-disabled while playing.
    const simControls = sim(page).locator('button:visible, input:visible, select:visible');
    const count = await simControls.count();
    expect(count).toBeGreaterThan(3);
    for (let i = 0; i < count; i++) {
      const control = simControls.nth(i);
      await control.scrollIntoViewIfNeeded();
      expect(
        await control.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return hit !== null && (el === hit || el.contains(hit));
        }),
      ).toBe(true);
      const box = (await control.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(simBox.y - 1);
      expect(box.y + box.height).toBeLessThanOrEqual(simBox.y + simBox.height + 1);
    }
    for (const control of [
      page.getByRole('spinbutton', { name: /Gravity/ }),
      page.getByRole('button', { name: 'Copy share link' }),
    ]) {
      await control.scrollIntoViewIfNeeded();
      await control.click({ trial: true });
      const box = (await control.boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(simBox.y);
    }
  });
}

test('the settings panel shrinks when the replay controls make the simulation panel taller', async ({
  page,
}) => {
  // Recording must fill before replay is offered; CI can be slow to get there.
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('./');
  await waitForSim(page);
  const before = (await sim(page).boundingBox())!.height;

  const replay = page.getByRole('button', { name: 'Replay last 10 s' });
  await expect(replay).toHaveAttribute('aria-disabled', 'false', { timeout: 40_000 });
  await replay.click();
  await expect.poll(() => page.evaluate(() => window.__stickPhysics!.replay!.active)).toBe(true);

  await expect.poll(async () => (await sim(page).boundingBox())!.height).toBeGreaterThan(before);
  await expect.poll(() => gapAbove(page)).toBeGreaterThanOrEqual(PANEL_GAP_PX - 1);
});

// Very short desktop windows (#152): the stick panel (top right) stops above the Help button
// (bottom right) with the 0.5rem gap, and scrolls instead of running under it.
// 280, not 320 (#185): at 320 the panel overflows by only a few px, and Linux fonts make it fit.
for (const height of [280, 240]) {
  test(`at 1024×${height} the stick panel stops above the Help button (#152)`, async ({ page }) => {
    await page.setViewportSize({ width: 1024, height });
    await page.goto('./');
    await waitForSim(page);

    const panel = page.getByRole('region', { name: 'Stick' });
    const help = page.getByRole('button', { name: 'Help', exact: true });
    await expect(panel).toBeVisible();
    await expect(help).toBeVisible();
    // Both heights are short enough that the cap applies; otherwise this checks nothing.
    expect(await panel.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

    const panelBox = (await panel.boundingBox())!;
    const helpBox = (await help.boundingBox())!;
    expect(helpBox.y - (panelBox.y + panelBox.height)).toBeGreaterThanOrEqual(PANEL_GAP_PX - 1);
    // Nothing covers the Help button.
    expect(
      await help.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + 2);
        return hit !== null && (el === hit || el.contains(hit));
      }),
    ).toBe(true);
  });
}

/**
 * The least height the stick panel keeps beside the debug overlay (#154), px: an 8rem box, or half
 * the column between the 1rem top margin and the Help button (1rem + 44px + 0.5rem) less half the
 * 0.5rem gap once the floor would take more than half (windows under about 328 px).
 */
function stickPanelAtLeast(height: number): number {
  return Math.min(128, (height - 16 - (16 + 44 + 8) - PANEL_GAP_PX) / 2);
}

// Desktop windows with the debug overlay shown (#154): the stick panel (top right) stops the
// 0.5rem gap above the overlay (bottom right), which stops above the Help button. The overlay
// is measured, not estimated, and on short windows it scrolls instead of covering the stick panel
// or running off the top, leaving the stick panel its floor (or half the column).
for (const size of [
  { width: 1280, height: 720 },
  { width: 1024, height: 480 },
  { width: 1024, height: 320 },
  { width: 1024, height: 240 },
]) {
  test(`at ${size.width}×${size.height} with the debug overlay shown, the stick panel stops above it (#154)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: size.width, height: size.height });
    await page.goto('./');
    await waitForSim(page);

    const panel = page.getByRole('region', { name: 'Stick' });
    const overlay = page.getByRole('region', { name: 'Debug overlay' });
    const help = page.getByRole('button', { name: 'Help', exact: true });
    const toggle = page.getByRole('checkbox', { name: 'Show debug overlay' });
    await toggle.scrollIntoViewIfNeeded();
    await toggle.check();
    await expect(overlay).toBeVisible();
    await expect(panel).toBeVisible();

    const gapBelowPanel = async () => {
      const panelBox = (await panel.boundingBox())!;
      const overlayBox = (await overlay.boundingBox())!;
      return overlayBox.y - (panelBox.y + panelBox.height);
    };
    await expect.poll(gapBelowPanel).toBeGreaterThanOrEqual(PANEL_GAP_PX - 1);

    const overlayBox = (await overlay.boundingBox())!;
    const helpBox = (await help.boundingBox())!;
    expect(overlayBox.y).toBeGreaterThanOrEqual(0);
    expect(helpBox.y - (overlayBox.y + overlayBox.height)).toBeGreaterThanOrEqual(PANEL_GAP_PX - 1);
    expect((await panel.boundingBox())!.height).toBeGreaterThanOrEqual(
      stickPanelAtLeast(size.height) - 1,
    );
    // On the short windows the overlay is capped and scrolls; otherwise the cap goes untested.
    if (size.height <= 320) {
      expect(await overlay.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    }
    // The stick panel's first control is on top (nothing covers it) once scrolled to.
    const first = panel.locator('input:visible, button:visible, select:visible').first();
    await first.scrollIntoViewIfNeeded();
    expect(
      await first.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return hit !== null && (el === hit || el.contains(hit));
      }),
    ).toBe(true);

    // Hiding the overlay gives the stick panel back the room down to the Help button: where it
    // was capped beside the overlay, it grows, and still stops above Help.
    const capped = await panel.evaluate((el) => el.scrollHeight > el.clientHeight);
    const cappedHeight = (await panel.boundingBox())!.height;
    await toggle.scrollIntoViewIfNeeded();
    await toggle.uncheck();
    await expect(overlay).toBeHidden();
    if (capped) {
      await expect
        .poll(async () => (await panel.boundingBox())!.height)
        .toBeGreaterThan(cappedHeight + 1);
    }
    const panelBox = (await panel.boundingBox())!;
    expect(helpBox.y - (panelBox.y + panelBox.height)).toBeGreaterThanOrEqual(PANEL_GAP_PX - 1);
  });
}
