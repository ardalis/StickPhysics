import { expect, test, type Page } from '@playwright/test';
import { QUALITY_SETTINGS, classifyRenderer } from '../src/render/render-quality';
import { waitForSim } from './support/sim';

// Render on demand (#44): the scene draws only when something visible changed. These tests count
// drawn frames through `window.__stickPhysics.render.frames` (never canvas pixels): a paused page
// stops drawing, and every change made while paused is still drawn, so nothing goes stale. A
// playing page stops drawing too once nothing moves visibly (#58).

const frames = (page: Page) => page.evaluate(() => window.__stickPhysics!.render!.frames);

/** Long enough for dozens of display frames; an idle page draws none of them. */
const IDLE_WINDOW_MS = 600;

/**
 * The slow-motion test counts frames only while every body of the falling stick is above this
 * height, cm: well clear of the ground (the stick starts at about 9.5 cm), so it is still falling.
 */
const AIRBORNE_CM = 2;

/**
 * Waits until the page stops drawing (camera damping and the last sim frame take a moment).
 * OrbitControls damping decays per drawn frame, not per second: a pan needs roughly 70 frames to
 * fall under the redraw tolerance, which is about 1 s on a desktop but well over 10 s on CI's
 * software WebGL at a few frames per second. Hence the long timeout.
 */
async function expectIdle(page: Page): Promise<void> {
  await expect
    .poll(
      async () => {
        const before = await frames(page);
        await page.waitForTimeout(IDLE_WINDOW_MS);
        return (await frames(page)) - before;
      },
      { message: 'the page should stop drawing while nothing changes', timeout: 30_000 },
    )
    .toBe(0);
}

/** Runs `change` on an idle page and expects it to be drawn, then the page to go idle again. */
async function expectDrawn(page: Page, what: string, change: () => Promise<void>): Promise<void> {
  const before = await frames(page);
  await change();
  await expect
    .poll(() => frames(page), { message: `${what} should be drawn`, timeout: 5_000 })
    .toBeGreaterThan(before);
  await expectIdle(page);
}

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

test('a playing scene draws, a paused one goes idle, and the overlay says so', async ({ page }) => {
  // The demo starts playing; a falling stick draws every frame (at rest it would not, #58). At 1×
  // the fall lasts well under a second, which CI's software WebGL spends on as few as 4 slow draws
  // (#114); at 0.05× it lasts about 2.8 s of wall time, and slow motion draws every display frame.
  const slider = page.getByRole('slider', { name: 'Time scale' });
  await slider.fill('0.05');
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.sim!.timeScale))
    .toBeCloseTo(0.05, 9);
  // The overlay goes up before the fall, so its frame rate is read while the stick still falls:
  // after the landing it would rightly say "idle" (#114).
  await page.getByRole('checkbox', { name: 'Show debug overlay' }).check();
  const fps = page.getByRole('region', { name: 'Debug overlay' }).locator('[data-stat="fps"]');
  const start = await frames(page);
  await page.getByRole('button', { name: 'Reset simulation' }).click();
  await expect(fps).toHaveText(/^\d+$/);
  await expect.poll(() => frames(page)).toBeGreaterThan(start + 5);

  await page.getByRole('button', { name: 'Pause' }).click();
  await expectIdle(page);
  await expect(fps).toHaveText('idle');
});

test('slow motion draws every display frame, between physics frames (#30)', async ({ page }) => {
  const slider = page.getByRole('slider', { name: 'Time scale' });
  await slider.fill('0.05');
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.sim!.timeScale))
    .toBeCloseTo(0.05, 9);
  // Reset puts the stick back in the air, so it is falling (a stick at rest draws nothing, #58).
  // Then count draws and new physics frames over up to 30 display frames of the fall. At 0.05× a
  // 60 Hz display gets a new physics frame only every 5 display frames, and the interpolated pose
  // changes on all of them. The fall takes about 0.14 s of sim time, about 2.8 s of wall time at
  // 0.05×, so below about 11 fps (CI's software WebGL under load) 30 frames outlast it. The count
  // therefore stops while the stick is still well clear of the ground (#108). The click is in the
  // same task as the count, so no part of the fall is spent on a round trip to the test.
  const reset = page.getByRole('button', { name: 'Reset simulation' });
  await expect(reset).toBeEnabled();
  const counts = await reset.evaluate(
    (button, airborneCm) =>
      new Promise<{ display: number; drawn: number; simFrames: number }>((resolve) => {
        const hook = window.__stickPhysics!;
        (button as HTMLButtonElement).click();
        const lowest = () => Math.min(...hook.sim!.bodies.map((b) => b.position.y));
        let drawn0 = 0;
        let sim0 = 0;
        let display = 0;
        const done = () =>
          resolve({
            display,
            drawn: hook.render!.frames - drawn0,
            simFrames: hook.sim!.frameCount - sim0,
          });
        const tick = () => {
          // The app's frame callback ran first (it was registered first): a frame whose step
          // brought the stick near the ground is left out of `display` (it may be the landing).
          if (lowest() < airborneCm) return done();
          if (++display < 30) requestAnimationFrame(tick);
          else done();
        };
        // The physics worker restores the stick one message after the click (#106): count from
        // the first display frame that shows the restored state.
        const start = () => {
          if (!hook.sim!.synced) {
            requestAnimationFrame(start);
            return;
          }
          drawn0 = hook.render!.frames;
          sim0 = hook.sim!.frameCount;
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(start);
      }),
    AIRBORNE_CM,
  );
  test.info().annotations.push({ type: 'slow-motion frames', description: JSON.stringify(counts) });
  // Enough frames to mean something: the fall to AIRBORNE_CM takes about 0.12 s of sim time,
  // 2.5 s of wall time: 14 frames at 6–7 fps. The loop caps a display frame at 0.25 s of wall
  // time (`sim/loop.ts`), so even slower pages count about 10.
  expect(counts.display).toBeGreaterThanOrEqual(6);
  // Every counted frame drew. The click and the counters are in one task, and the app's frame
  // callback runs before `tick`, so `drawn` even includes the frame the count stopped on. Below
  // 12 fps (0.05× of 240 Hz) every display frame also gets a new physics frame, so the draws
  // between physics frames (#30) are only exercised on faster pages, such as a local run.
  expect(counts.drawn).toBeGreaterThanOrEqual(counts.display);

  // Paused in slow motion: nothing interpolates, so the page goes idle.
  await page.getByRole('button', { name: 'Pause' }).click();
  await expectIdle(page);
});

test('a playing scene at rest goes idle, and a release draws again (#58)', async ({ page }) => {
  // Waits for two scenes to settle; on CI's software WebGL the sim runs slower than real time.
  test.slow();
  const sim = () =>
    page.evaluate(() => {
      const s = window.__stickPhysics!.sim!;
      return { playing: s.playing, frameCount: s.frameCount };
    });
  await page.getByRole('combobox', { name: 'Scene' }).selectOption({ label: 'Three-point bend' });
  await expect(page.getByRole('heading', { name: 'Press points' })).toBeVisible();
  // The press points ramp in and the bend settles; then the page stops drawing while it plays.
  await expectIdle(page);
  const before = await sim();
  await page.waitForTimeout(IDLE_WINDOW_MS);
  const after = await sim();
  expect(after.playing).toBe(true);
  expect(after.frameCount).toBeGreaterThan(before.frameCount);
  expect(
    await page.evaluate(() => window.__stickPhysics!.sim!.pressPoints.every((p) => p.touching)),
  ).toBe(true);

  // Releasing the bend sets the stick moving, and the moving stick draws on every frame. (Not
  // waiting for it to come to rest again: on CI's software WebGL that takes far longer.)
  const idleFrames = await frames(page);
  await page.getByRole('button', { name: 'Remove Centre press' }).click();
  await expect
    .poll(() => frames(page), { message: 'the released stick should be drawn', timeout: 5_000 })
    .toBeGreaterThan(idleFrames + 5);
  expect((await sim()).playing).toBe(true);
});

test('changes made while paused are drawn', async ({ page }) => {
  // Ten changes, each waiting for the page to go idle again; see expectIdle.
  test.slow();
  await page.getByRole('button', { name: 'Pause' }).click();
  // Back to the stick in the air: a Step that moves nothing visibly would not draw (#58).
  await page.getByRole('button', { name: 'Reset simulation' }).click();
  await expectIdle(page);

  await expectDrawn(page, 'Step', () => page.getByRole('button', { name: 'Step' }).click());

  const surface = page.getByRole('combobox', { name: 'Surface' });
  const surfaces = await surface
    .locator('option')
    .evaluateAll((options) => options.map((o) => (o as HTMLOptionElement).value));
  const current = await surface.inputValue();
  const other = surfaces.find((s) => s !== current)!;
  await expectDrawn(page, 'a surface (ground colour) change', async () => {
    await surface.selectOption(other);
  });

  // Zoom in as far as the camera goes (+ applies at once), then pan with an arrow key: damping
  // eases the pan over many frames. Close in, one press moves less than the 1 mm that
  // OrbitControls needs before it reports a change, yet several pixels on screen.
  const canvas = page.getByRole('application', { name: '3D stick bomb simulation view' });
  await expectDrawn(page, 'zooming in', async () => {
    await canvas.focus();
    for (let i = 0; i < 25; i++) await page.keyboard.press('+');
  });
  const target = () => page.evaluate(() => window.__stickPhysics!.camera!.target);
  const before = await target();
  await expectDrawn(page, 'a small pan at close zoom', () => page.keyboard.press('ArrowUp'));
  expect(await target()).not.toEqual(before);
  await expectDrawn(page, 'Reset view', () =>
    page.getByRole('button', { name: 'Reset view' }).click(),
  );
  // Reset view at the starting pose still redraws (cheap, and never stale).
  await expectDrawn(page, 'Reset view again', () =>
    page.getByRole('button', { name: 'Reset view' }).click(),
  );

  // Reset simulation back to the frame already drawn.
  await expectDrawn(page, 'Reset simulation', () =>
    page.getByRole('button', { name: 'Reset simulation' }).click(),
  );
  // Again: the restored frame number is the one already drawn, so only the reset asks to draw.
  await expectDrawn(page, 'Reset simulation again', () =>
    page.getByRole('button', { name: 'Reset simulation' }).click(),
  );

  await expectDrawn(page, 'a viewport resize', () =>
    page.setViewportSize({ width: 1000, height: 700 }),
  );
});

test('removing a press point while paused is drawn', async ({ page }) => {
  await page.getByRole('combobox', { name: 'Scene' }).selectOption({ label: 'Three-point bend' });
  await expect(page.getByRole('heading', { name: 'Press points' })).toBeVisible();
  await page.getByRole('button', { name: 'Pause' }).click();
  await expectIdle(page);
  await expectDrawn(page, 'a press point removal', () =>
    page.getByRole('button', { name: 'Remove Centre press' }).click(),
  );
});

test('a tension colour change while paused is drawn (#13)', async ({ page }) => {
  // The three-point bend from its initial state: the press points ramp in, so each Step bends
  // the stick further and its tension colours change with it.
  await page.getByRole('combobox', { name: 'Scene' }).selectOption({ label: 'Three-point bend' });
  await expect(page.getByRole('heading', { name: 'Press points' })).toBeVisible();
  await page.getByRole('button', { name: 'Pause' }).click();
  await page.getByRole('button', { name: 'Reset simulation' }).click();
  await expectIdle(page);
  const stress = () => page.evaluate(() => window.__stickPhysics!.sim!.sticks[0]!.maxStressRatio);
  const before = await stress();
  await expectDrawn(page, 'the stick bending further', async () => {
    for (let i = 0; i < 10; i++) await page.getByRole('button', { name: 'Step' }).click();
  });
  expect(await stress()).toBeGreaterThan(before);
});

test('the moving highlight turning off while paused is drawn (#13)', async ({ page }) => {
  // With the overlay shown, a falling stick glows as moving. Hiding the overlay stops stability
  // tracking, which turns the glow off without a sim step.
  await page.getByRole('button', { name: 'Pause' }).click();
  await page.getByRole('checkbox', { name: 'Show debug overlay' }).check();
  await page.getByRole('button', { name: 'Reset simulation' }).click(); // the stick in the air
  for (let i = 0; i < 5; i++) await page.getByRole('button', { name: 'Step' }).click();
  const stability = () => page.evaluate(() => window.__stickPhysics!.sim!.stability);
  await expect.poll(async () => (await stability())?.settled).toBe(false);
  expect((await stability())!.maxSpeed).toBeGreaterThan(0);
  await expectIdle(page);

  await expectDrawn(page, 'hiding the overlay (the glow turns off)', () =>
    page.getByRole('checkbox', { name: 'Show debug overlay' }).uncheck(),
  );
  expect(await stability()).toBeUndefined();
});

test('a builder selection change while paused is drawn', async ({ page }) => {
  await page.getByRole('combobox', { name: 'Scene' }).selectOption({ label: 'Stick bomb builder' });
  await expect(page.getByRole('heading', { name: 'Build' })).toBeVisible();
  await page.getByRole('button', { name: 'Pause' }).click();
  const add = page.getByRole('button', { name: 'Add stick' });
  await add.click();
  await add.click();
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.builder!.selectedId))
    .toBe('stick-2');
  await expectIdle(page);

  await expectDrawn(page, 'selecting stick 1', () =>
    page.getByRole('radio', { name: /^Stick 1\b/ }).check(),
  );
  expect(await page.evaluate(() => window.__stickPhysics!.builder!.selectedId)).toBe('stick-1');

  // Undo rebuilds the scene's views (the same path as a field edit or redo).
  await expectDrawn(page, 'an undo', () => page.getByRole('button', { name: 'Undo' }).click());
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.builder!.sticks.length))
    .toBe(1);
});

test('software WebGL gets the low quality tier, and the scene applies it (#57)', async ({
  page,
}) => {
  const render = await page.evaluate(() => {
    const r = window.__stickPhysics!.render!;
    return {
      quality: r.quality,
      renderer: r.renderer,
      majorPerformanceCaveat: r.majorPerformanceCaveat,
      antialias: r.antialias,
      shadowMapSize: r.shadowMapSize,
    };
  });
  test.info().annotations.push({ type: 'renderer', description: JSON.stringify(render) });
  expect(render.renderer).toBeTruthy();
  // Same rule as the app (unit-tested in render-quality.test.ts), so a run on a real GPU (headed,
  // or with GPU flags) expects the full tier. CI's headless Chromium is always SwiftShader.
  const expected = classifyRenderer({
    rendererName: render.renderer,
    majorPerformanceCaveat: render.majorPerformanceCaveat,
  });
  if (process.env.CI) expect(expected).toBe('software');
  expect(render.quality).toBe(expected);
  // The settings reach the WebGL context and the shadow map.
  expect(render.antialias).toBe(QUALITY_SETTINGS[expected].antialias);
  expect(render.shadowMapSize).toBe(QUALITY_SETTINGS[expected].shadowMapSize);
});
