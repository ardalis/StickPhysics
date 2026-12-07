import { expect, test, type Page } from '@playwright/test';
import { waitForSim, waitForSynced } from './support/sim';

// Phone layout and touch (#111). Runs only in the `mobile-*` projects (playwright.config.ts),
// which emulate phones with touch; the desktop project ignores this file. Kept small on purpose:
// the layout, the drawer, the quick bar and one tap of each kind.

/** The three-point bend's stick is held in a few seconds; CI may be much slower. */
const HELD_TIMEOUT_MS = 45_000;
/** Released, the stick is off its supports within a few seconds. */
const RELEASE_TIMEOUT_MS = 30_000;
/** The held stick's centre is 10 cm up; off a support it drops to the ground. */
const FALL_CM = 5;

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

const canvas = (page: Page) =>
  page.getByRole('application', { name: '3D stick bomb simulation view' });
const panelsButton = (page: Page) => page.getByRole('button', { name: 'Panels' });
const closeButton = (page: Page) => page.getByRole('button', { name: 'Close controls' });

/** Opens the drawer on a tab; leaves it open. */
async function openPanel(page: Page, tab: 'Scene' | 'Stick' | 'Playback') {
  if ((await panelsButton(page).getAttribute('aria-expanded')) !== 'true') {
    await panelsButton(page).tap();
  }
  await page.getByRole('button', { name: tab, exact: true }).tap();
}

/** The share of the viewport that the elements matching `selector` cover (by their boxes). */
async function coveredShare(page: Page, selector: string): Promise<number> {
  return page.evaluate((sel) => {
    const area = window.innerWidth * window.innerHeight;
    let covered = 0;
    for (const element of document.querySelectorAll(sel)) {
      const r = element.getBoundingClientRect();
      const w = Math.max(0, Math.min(r.right, window.innerWidth) - Math.max(r.left, 0));
      const h = Math.max(0, Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0));
      covered += w * h;
    }
    return covered / area;
  }, selector);
}

test('@mobile loads with the panels closed and the view filling the screen', async ({ page }) => {
  await expect(canvas(page)).toBeVisible();
  await expect(panelsButton(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('region', { name: 'Scene settings' })).toBeHidden();
  await expect(page.getByRole('region', { name: 'Simulation controls' })).toBeHidden();
  await expect(page.getByRole('region', { name: 'Stick', exact: true })).toBeHidden();

  // The canvas fills the viewport; only the quick bar sits over it.
  const view = await canvas(page).boundingBox();
  const viewport = page.viewportSize()!;
  expect(view!.width * view!.height).toBeGreaterThanOrEqual(
    0.99 * viewport.width * viewport.height,
  );
  expect(await coveredShare(page, '.panel:not(.debug-overlay)')).toBe(0);
  expect(await coveredShare(page, '#quick-bar')).toBeLessThan(0.2);

  // No sideways scrolling.
  const overflow = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    width: window.innerWidth,
  }));
  expect(overflow.scroll).toBeLessThanOrEqual(overflow.width);
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute(
    'content',
    /width=device-width, initial-scale=1/,
  );
});

test('@mobile the drawer opens, switches panels and closes with a 44 px control', async ({
  page,
}) => {
  await openPanel(page, 'Scene');
  await expect(page.getByRole('region', { name: 'Scene settings' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Simulation controls' })).toBeHidden();
  await expect(panelsButton(page)).toHaveAttribute('aria-expanded', 'true');

  // The close control is in view, touch sized, and not covered by the panel it closes.
  const close = closeButton(page);
  await expect(close).toBeInViewport();
  const box = (await close.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeGreaterThanOrEqual(44);
  // Scroll the panel to its end: the close control stays put.
  await page.locator('#settings-panel').evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(close).toBeInViewport();

  // Fields are 16 px or larger, so focusing one does not zoom the page.
  const gravityFont = await page
    .getByRole('spinbutton', { name: 'Gravity (m/s²)' })
    .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(gravityFont).toBeGreaterThanOrEqual(16);

  await openPanel(page, 'Playback');
  await expect(page.getByRole('region', { name: 'Simulation controls' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Scene settings' })).toBeHidden();
  await openPanel(page, 'Stick');
  await expect(page.getByRole('region', { name: 'Stick', exact: true })).toBeVisible();
  // The panel lines up under the drawer's header.
  const header = (await page.locator('#panel-drawer').boundingBox())!;
  const panel = (await page.locator('#stick-panel').boundingBox())!;
  expect(panel.x).toBeCloseTo(header.x, 0);
  expect(panel.width).toBeCloseTo(header.width, 0);
  expect(panel.y).toBeCloseTo(header.y + header.height, 0);

  await close.tap();
  await expect(panelsButton(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('region', { name: 'Stick', exact: true })).toBeHidden();
  expect(await coveredShare(page, '.panel:not(.debug-overlay)')).toBe(0);

  // And back again from the quick bar.
  await panelsButton(page).tap();
  await expect(page.getByRole('region', { name: 'Stick', exact: true })).toBeVisible();
  await panelsButton(page).tap();
  await expect(page.getByRole('region', { name: 'Stick', exact: true })).toBeHidden();
});

test('@mobile the quick bar plays, pauses and slows the simulation', async ({ page }) => {
  const play = page.locator('#quick-play');
  await expect(play).toBeEnabled();
  await expect(play).toHaveText('Pause');
  await play.tap();
  await expect(play).toHaveText('Play');
  await expect.poll(() => page.evaluate(() => window.__stickPhysics!.sim!.playing)).toBe(false);
  await play.tap();
  await expect.poll(() => page.evaluate(() => window.__stickPhysics!.sim!.playing)).toBe(true);

  const slow = page.getByRole('button', { name: 'Slow' });
  await slow.tap();
  await expect(slow).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => page.evaluate(() => window.__stickPhysics!.sim!.timeScale)).toBe(0.25);
  await slow.tap();
  await expect(slow).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(() => page.evaluate(() => window.__stickPhysics!.sim!.timeScale)).toBe(1);
});

test('@mobile the block tower status shows on the quick bar with the drawer closed (#180)', async ({
  page,
}) => {
  const quickGameStatus = page.locator('#quick-game-status');
  await expect(quickGameStatus).toBeHidden();

  await openPanel(page, 'Scene');
  const sceneSelect = page.getByRole('combobox', { name: 'Scene' });
  await sceneSelect.selectOption({ label: 'Block tower game (54 blocks)' });
  await closeButton(page).tap();
  await expect(panelsButton(page)).toHaveAttribute('aria-expanded', 'false');

  // In view, above the quick buttons, with the drawer shut.
  await expect(quickGameStatus).toHaveText('0 blocks pulled. The tower is standing.');
  await expect(quickGameStatus).toBeInViewport();
  // Shown, not announced twice: #game-status (or, while the drawer hides it, the quick bar's
  // relay) is the one status region that speaks.
  await expect(quickGameStatus).toHaveAttribute('aria-hidden', 'true');

  // Outside the game there is nothing to show.
  await openPanel(page, 'Scene');
  await sceneSelect.selectOption({ label: 'Three-point bend' });
  await closeButton(page).tap();
  await expect(quickGameStatus).toBeHidden();
});

test('@mobile tapping Release lets the bent stick go', async ({ page }) => {
  test.setTimeout(HELD_TIMEOUT_MS + RELEASE_TIMEOUT_MS + 30_000);
  await openPanel(page, 'Scene');
  await page.getByRole('combobox', { name: 'Scene' }).selectOption({ label: 'Three-point bend' });
  await closeButton(page).tap();

  const pressPoints = () =>
    page.evaluate(() => {
      const s = window.__stickPhysics!.sim!;
      const ys = s.bodies.map((b) => b.position.y);
      return {
        held:
          s.preset === 'three-point-bend' &&
          s.pressRampComplete &&
          s.pressPoints.length === 3 &&
          s.pressPoints.every((p) => !p.removed && p.touching),
        removed: s.pressPoints.map((p) => p.removed),
        centreY: ys.reduce((a, b) => a + b, 0) / ys.length,
      };
    });
  await expect
    .poll(async () => (await pressPoints()).held, { timeout: HELD_TIMEOUT_MS })
    .toBe(true);
  const heldY = (await pressPoints()).centreY;

  const release = page.getByRole('button', { name: 'Release Left support' });
  await expect(release).toBeVisible();
  await release.tap();
  await expect.poll(async () => (await pressPoints()).removed).toEqual([true, false, false]);
  // Off its left support, the bent stick springs free and falls (its centre is held 10 cm up).
  await expect
    .poll(async () => (await pressPoints()).centreY, { timeout: RELEASE_TIMEOUT_MS })
    .toBeLessThan(heldY - FALL_CM);
  // The next press point is next in line.
  await expect(page.getByRole('button', { name: 'Release Right support' })).toBeVisible();
});

test('@mobile with Poke on, a tap on a stick pokes it', async ({ page }) => {
  const poke = page.getByRole('button', { name: 'Poke', exact: true });
  await expect(poke).toBeEnabled();
  await poke.tap();
  await expect(poke).toHaveAttribute('aria-pressed', 'true');
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.triggers!.pokeToolOn))
    .toBe(true);

  // Aim at the middle of the scene's first stick.
  const target = await page.evaluate(() => {
    const h = window.__stickPhysics!;
    const names = [...new Set(h.sim!.bodies.map((b) => b.name.split('/')[0]!))];
    for (const name of names) {
      const position = h.triggers!.segmentPosition(name, 4);
      if (position) return { name, ...h.camera!.project(position) };
    }
    return undefined;
  });
  expect(target).toBeDefined();
  const viewport = page.viewportSize()!;
  expect(target!.x).toBeGreaterThan(0);
  expect(target!.x).toBeLessThan(viewport.width);
  // On the view, above the quick bar (a tap there would press a button instead).
  const barTop = (await page.locator('#quick-bar').boundingBox())!.y;
  expect(target!.y).toBeGreaterThan(0);
  expect(target!.y).toBeLessThan(barTop);
  await page.touchscreen.tap(target!.x, target!.y);
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.triggers!.lastPoke?.stick))
    .toBe(target!.name);
  // A finger has no hover: the rod (#125) showed on the press and struck as it lifted.
  const rod = await page.evaluate(() => window.__stickPhysics!.render!.pokeRod);
  expect(rod.strikes).toBe(1);
  expect(rod.contacts).toBe(1);
});

test('@mobile the poke rod shows on a press, aims along the drag, and pokes on release', async ({
  page,
}) => {
  const target = await pokeOnAndAim(page);
  const rod = () => page.evaluate(() => window.__stickPhysics!.render!.pokeRod);
  // Nothing hovers on a phone: no rod until a finger is down.
  expect((await rod()).phase).toBe('hidden');
  const touch = await multiTouch(page);
  await touch('touchStart', [{ x: target.x, y: target.y, id: 1 }]);
  // Pressed, and drawn (the tip is known once a frame has placed it).
  await expect
    .poll(async () => {
      const r = await rod();
      return r.phase === 'pressed' && !!r.tip;
    })
    .toBe(true);
  const pressedTip = (await rod()).tip!;
  await touch('touchMove', [{ x: target.x + 60, y: target.y, id: 1 }]);
  await expect
    .poll(async () => {
      const tip = (await rod()).tip!;
      return Math.hypot(tip.x - pressedTip.x, tip.y - pressedTip.y, tip.z - pressedTip.z);
    })
    .toBeGreaterThan(0.5);
  await touch('touchEnd', []);
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.triggers!.lastPoke?.stick))
    .toBe(target.name);
  expect((await rod()).contacts).toBe(1);
});

test('@mobile Escape closes the drawer and Lower μ halves the friction', async ({ page }) => {
  await openPanel(page, 'Scene');
  await page.getByRole('combobox', { name: 'Scene' }).focus();
  await page.keyboard.press('Escape');
  await expect(panelsButton(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(panelsButton(page)).toBeFocused();

  const friction = page.getByRole('button', { name: 'Lower μ' });
  await expect(friction).toBeEnabled();
  await friction.tap();
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.triggers!.globalFriction))
    .toBeCloseTo(0.2, 6);
});

test('@mobile a pinch that starts on a stick never pokes it, and a later tap still does', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Poke', exact: true }).tap();
  const target = await page.evaluate(() => {
    const h = window.__stickPhysics!;
    const name = h.sim!.bodies[0]!.name.split('/')[0]!;
    return { name, ...h.camera!.project(h.triggers!.segmentPosition(name, 4)!) };
  });
  // Two fingers, the first on the stick: Playwright's touchscreen only taps, so drive CDP.
  const touch = await multiTouch(page);
  const first = { x: target.x, y: target.y, id: 1 };
  const second = { x: target.x + 60, y: target.y - 60, id: 2 };
  await touch('touchStart', [first]);
  // The first finger shows the rod (#125); the second takes it away without a strike.
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.render!.pokeRod.phase))
    .toBe('pressed');
  await touch('touchStart', [first, second]);
  // No move: a moving pinch zooms the camera (with damping), which would move the stick on
  // screen. Still and short, the first finger's press and release would poke without the guard.
  await touch('touchEnd', [first]);
  await touch('touchEnd', []);
  await expectNoPoke(page);
  const rod = await page.evaluate(() => window.__stickPhysics!.render!.pokeRod);
  expect(rod.strikes).toBe(0);

  // Every finger was forgotten: a one-finger tap pokes as usual (aimed again, in case it moved).
  const again = await page.evaluate((name) => {
    const h = window.__stickPhysics!;
    return h.camera!.project(h.triggers!.segmentPosition(name, 4)!);
  }, target.name);
  await page.touchscreen.tap(again.x, again.y);
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.triggers!.lastPoke?.stick))
    .toBe(target.name);
});

/**
 * Checks that no poke happened, once none can still be on its way (#134). `lastPoke` is set only
 * when the physics worker replies. Since #125 a pointer's poke is sent when the rod's strike
 * reaches the stick, a display frame or more after the release, not on the release itself. So wait
 * first for the rod to be hidden: every strike sends its poke (or is called off) before it ends
 * there. Then wait for the worker to have answered every command sent so far. A fixed wait could
 * end before a slow worker replied and miss a poke.
 */
async function expectNoPoke(page: Page) {
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.render!.pokeRod.phase), {
      message: 'the poke rod went away (no strike still to land)',
    })
    .toBe('hidden');
  await waitForSynced(page);
  expect(await page.evaluate(() => window.__stickPhysics!.triggers!.lastPoke)).toBeUndefined();
}

/** The camera's distance from its orbit target and its unit view direction. */
async function cameraView(page: Page) {
  return page.evaluate(() => {
    const c = window.__stickPhysics!.camera!;
    const p = c.position;
    const t = c.target;
    const d = { x: p.x - t.x, y: p.y - t.y, z: p.z - t.z };
    const distance = Math.hypot(d.x, d.y, d.z);
    return { distance, x: d.x / distance, y: d.y / distance, z: d.z / distance };
  });
}

type Point = { x: number; y: number; id: number };

/**
 * Sends raw touch events (every finger down after the event) over CDP: Playwright's touchscreen
 * only taps.
 */
async function multiTouch(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  return (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: Point[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
}

/**
 * Turns the Poke tool on and returns the screen point of the middle of the first stick, once it
 * rests: under CI load the demo stick may still be settling onto the ground after the page loads,
 * and a finger aimed at a moving stick lands where it was.
 */
async function pokeOnAndAim(page: Page) {
  await page.getByRole('button', { name: 'Poke', exact: true }).tap();
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.triggers!.pokeToolOn))
    .toBe(true);
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.sim!.kineticEnergy), {
      timeout: 30_000,
    })
    .toBeLessThan(1e-3);
  return page.evaluate(() => {
    const h = window.__stickPhysics!;
    const name = h.sim!.bodies[0]!.name.split('/')[0]!;
    return { name, ...h.camera!.project(h.triggers!.segmentPosition(name, 4)!) };
  });
}

/** Waits until the camera's damping has settled (two reads a short while apart agree). */
async function settledCameraView(page: Page) {
  let previous = await cameraView(page);
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(100);
    const now = await cameraView(page);
    const dot = now.x * previous.x + now.y * previous.y + now.z * previous.z;
    if (Math.abs(now.distance - previous.distance) < 1e-6 && dot > 1 - 1e-9) return now;
    previous = now;
  }
  throw new Error('The camera did not settle within 4 s.');
}

test('@mobile with Poke on, a pinch that starts on a stick zooms without rotating (#116)', async ({
  page,
}) => {
  // Settle first, then aim: the stick may move while the camera settles.
  const before = await settledCameraView(page);
  const target = await pokeOnAndAim(page);
  const touch = await multiTouch(page);
  // The first finger on the stick, the second beside it; then both spread apart (zoom in).
  const start: [Point, Point] = [
    { x: target.x, y: target.y, id: 1 },
    { x: target.x + 40, y: target.y, id: 2 },
  ];
  await touch('touchStart', [start[0]]);
  await touch('touchStart', start);
  for (let step = 1; step <= 10; step++) {
    const spread = step * 8;
    await touch('touchMove', [
      { ...start[0], x: start[0].x - spread },
      { ...start[1], x: start[1].x + spread },
    ]);
  }
  await touch('touchEnd', [{ ...start[0], x: start[0].x - 80 }]);
  await touch('touchEnd', []);
  const after = await settledCameraView(page);

  // Zoomed in: spreading the fingers from 40 to 200 px apart shrinks the orbit a lot.
  expect(after.distance).toBeLessThan(0.8 * before.distance);
  // Not rotated: the view direction is unchanged (a pan moves the target, not the direction).
  const dot = after.x * before.x + after.y * before.y + after.z * before.z;
  expect(dot).toBeGreaterThan(0.9999);
  // And the pinch never poked.
  await expectNoPoke(page);
});

test('@mobile with Poke on, a one-finger drag from a stick aims a poke and keeps the camera still', async ({
  page,
}) => {
  // Settle first, then aim: the stick may move while the camera settles.
  const before = await settledCameraView(page);
  const target = await pokeOnAndAim(page);
  const touch = await multiTouch(page);
  await touch('touchStart', [{ x: target.x, y: target.y, id: 1 }]);
  for (let step = 1; step <= 5; step++) {
    await touch('touchMove', [{ x: target.x + step * 10, y: target.y, id: 1 }]);
  }
  await touch('touchEnd', []);
  // The poke goes through the physics worker; give a loaded CI machine time.
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.triggers!.lastPoke?.stick), {
      timeout: 15_000,
    })
    .toBe(target.name);
  const after = await settledCameraView(page);
  expect(after.distance).toBeCloseTo(before.distance, 6);
  const dot = after.x * before.x + after.y * before.y + after.z * before.z;
  expect(dot).toBeGreaterThan(0.999999);
});

/**
 * Parks the mouse at `at` (before a finger lands: a mouse move during a touch press would also
 * steer the poke rod) and focuses the view, so the keys reach the camera.
 */
async function readyOtherInputs(page: Page, at: { x: number; y: number }) {
  await page.mouse.move(at.x, at.y);
  await page.getByRole('application', { name: '3D stick bomb simulation view' }).focus();
}

/**
 * On a touchscreen with a mouse and keyboard, everything else that moves the camera: the wheel, a
 * right-button drag, the arrow keys (pan; Shift rotates) and the +/− zoom keys (#150). The mouse
 * must already be parked over the view (`readyOtherInputs`).
 */
async function tryToMoveCamera(page: Page, at: { x: number; y: number }) {
  await page.mouse.wheel(0, -400);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(at.x + 60, at.y + 40, { steps: 4 });
  await page.mouse.up({ button: 'right' });
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('+');
}

/** The orbit target, render m. */
const cameraTarget = (page: Page) => page.evaluate(() => window.__stickPhysics!.camera!.target);

test('@mobile with Poke on, a finger held on a stick keeps a mouse and keys from moving the camera (#150)', async ({
  page,
}) => {
  const before = await settledCameraView(page);
  const targetBefore = await cameraTarget(page);
  const target = await pokeOnAndAim(page);
  // Off the sticks, above the one the finger presses.
  const mouseAt = { x: target.x, y: target.y - 120 };
  await readyOtherInputs(page, mouseAt);
  const touch = await multiTouch(page);
  await touch('touchStart', [{ x: target.x, y: target.y, id: 1 }]);
  await tryToMoveCamera(page, mouseAt);
  await touch('touchEnd', []);
  // The press was a poke, so it really held the camera all along.
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.triggers!.lastPoke?.stick), {
      timeout: 15_000,
    })
    .toBe(target.name);

  const after = await settledCameraView(page);
  expect(after.distance).toBeCloseTo(before.distance, 6);
  const dot = after.x * before.x + after.y * before.y + after.z * before.z;
  expect(dot).toBeGreaterThan(0.999999);
  const targetAfter = await cameraTarget(page);
  expect(
    Math.hypot(
      targetAfter.x - targetBefore.x,
      targetAfter.y - targetBefore.y,
      targetAfter.z - targetBefore.z,
    ),
  ).toBeLessThan(1e-6);

  await expectInputsReachCamera(page, mouseAt, before, targetAfter);
});

/**
 * With no press holding the camera, the inputs `tryToMoveCamera` sends do move it: they reach the
 * view, so a still camera during a press was the hold's doing. Zoom (wheel, +) shrinks the orbit;
 * pan (right-drag, arrows) moves its target.
 */
async function expectInputsReachCamera(
  page: Page,
  mouseAt: { x: number; y: number },
  before: { distance: number },
  targetBefore: { x: number; y: number; z: number },
) {
  await tryToMoveCamera(page, mouseAt);
  const moved = await settledCameraView(page);
  expect(moved.distance).toBeLessThan(0.9 * before.distance);
  const target = await cameraTarget(page);
  expect(
    Math.hypot(target.x - targetBefore.x, target.y - targetBefore.y, target.z - targetBefore.z),
  ).toBeGreaterThan(1e-4);
}

test('@mobile a finger dragging a gizmo handle keeps a mouse and keys from moving the camera (#150)', async ({
  page,
}) => {
  await openPanel(page, 'Scene');
  await page.getByRole('combobox', { name: 'Scene' }).selectOption({ label: 'Stick bomb builder' });
  await page.getByRole('button', { name: 'Add stick' }).tap();
  const builder = () => page.evaluate(() => window.__stickPhysics!.builder!);
  await expect.poll(async () => (await builder()).selectedId).toBe('stick-1');
  await closeButton(page).tap();
  const before = await settledCameraView(page);
  const targetBefore = await cameraTarget(page);
  const start = (await builder()).sticks[0]!.pose;

  // The finger grabs the stick at its centre (the move handle) and drags it past the tap slop.
  const centre = await page.evaluate(
    (pose) => window.__stickPhysics!.camera!.project({ x: pose.x, y: pose.height, z: pose.z }),
    start,
  );
  const mouseAt = { x: centre.x, y: centre.y - 150 };
  await readyOtherInputs(page, mouseAt);
  const touch = await multiTouch(page);
  const first = { x: centre.x, y: centre.y, id: 1 };
  await touch('touchStart', [first]);
  for (let step = 1; step <= 4; step++) {
    await touch('touchMove', [{ ...first, x: first.x + step * 5 }]);
  }
  await tryToMoveCamera(page, mouseAt);
  await touch('touchEnd', []);

  // The drag moved the stick, so the gizmo really had the finger.
  await expect
    .poll(async () => {
      const moved = (await builder()).sticks[0]!.pose;
      return Math.hypot(moved.x - start.x, moved.z - start.z);
    })
    .toBeGreaterThan(0.1);
  const after = await settledCameraView(page);
  expect(after.distance).toBeCloseTo(before.distance, 6);
  const dot = after.x * before.x + after.y * before.y + after.z * before.z;
  expect(dot).toBeGreaterThan(0.999999);
  const targetAfter = await cameraTarget(page);
  expect(
    Math.hypot(
      targetAfter.x - targetBefore.x,
      targetAfter.y - targetBefore.y,
      targetAfter.z - targetBefore.z,
    ),
  ).toBeLessThan(1e-6);
  await expectInputsReachCamera(page, mouseAt, before, targetAfter);
});

test('@mobile a tap just outside a press point still releases it (#117)', async ({ page }) => {
  test.setTimeout(HELD_TIMEOUT_MS + 30_000);
  await openPanel(page, 'Scene');
  await page.getByRole('combobox', { name: 'Scene' }).selectOption({ label: 'Three-point bend' });
  await closeButton(page).tap();
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const s = window.__stickPhysics!.sim!;
          return s.preset === 'three-point-bend' && s.pressRampComplete;
        }),
      { timeout: HELD_TIMEOUT_MS },
    )
    .toBe(true);

  // Below the left support on screen, clear of its 1 cm pick capsule (its axis runs across the
  // stick, along z) by 10 px: a mouse there misses it; a finger is within the 22 px touch radius.
  await settledCameraView(page);
  const tap = await page.evaluate(() => {
    const h = window.__stickPhysics!;
    const p = h.sim!.pressPoints[0]!.position;
    const c = h.camera!.project(p);
    const down = (d: { x?: number; y?: number; z?: number }) =>
      Math.abs(
        h.camera!.project({ x: p.x + (d.x ?? 0), y: p.y + (d.y ?? 0), z: p.z + (d.z ?? 0) }).y -
          c.y,
      );
    // Pick radius 1 cm, press point half length 0.8 cm (sim units are cm). A sphere's screen
    // reach is the length of its projected radius, over all three axes.
    const reach = Math.hypot(down({ x: 1 }), down({ y: 1 }), down({ z: 1 })) + down({ z: 0.8 });
    return { x: c.x, y: c.y + reach + 10 };
  });
  const removed = () =>
    page.evaluate(() => window.__stickPhysics!.sim!.pressPoints.map((p) => p.removed));
  // A mouse click there misses: the test really aims outside the exact pick.
  await page.mouse.click(tap.x, tap.y);
  await page.waitForTimeout(500);
  expect(await removed()).toEqual([false, false, false]);
  await page.touchscreen.tap(tap.x, tap.y);
  await expect
    .poll(() => page.evaluate(() => window.__stickPhysics!.sim!.pressPoints.map((p) => p.removed)))
    .toEqual([true, false, false]);
});

test('@mobile a touch drag that starts just outside the turn ring turns the stick (#117)', async ({
  page,
}) => {
  await openPanel(page, 'Scene');
  await page.getByRole('combobox', { name: 'Scene' }).selectOption({ label: 'Stick bomb builder' });
  await page.getByRole('button', { name: 'Add stick' }).tap();
  const builder = () => page.evaluate(() => window.__stickPhysics!.builder!);
  await expect.poll(async () => (await builder()).selectedId).toBe('stick-1');
  await closeButton(page).tap();
  const before = await settledCameraView(page);
  const start = (await builder()).sticks[0]!.pose;

  // The turn ring (radius 1.15 × the 5.7 cm half length, pick tube 0.09 ×) at its +z point, the
  // front of the ring seen from the camera (at +x, +z) and clear of the tilt arc (in the z = 0
  // plane): below it on screen is outside the ring. Start 10 px clear of the pick tube, a miss for
  // a mouse and within a finger's 22 px, and drag sideways along the ring.
  const from = await page.evaluate((pose) => {
    const h = window.__stickPhysics!;
    const r = 1.15 * 5.7;
    const tube = 0.09 * 5.7;
    const p = { x: pose.x, y: pose.height, z: pose.z + r };
    const c = h.camera!.project(p);
    const below = (q: { x: number; y: number; z: number }) =>
      Math.abs(h.camera!.project(q).y - c.y);
    // The tube's cross-section there is a circle in the y-z plane: its reach is a vector length.
    const down = Math.hypot(below({ ...p, y: p.y - tube }), below({ ...p, z: p.z + tube }));
    return { x: c.x, y: c.y + down + 10 };
  }, start);
  const touch = await multiTouch(page);
  await touch('touchStart', [{ ...from, id: 1 }]);
  for (let step = 1; step <= 8; step++) {
    await touch('touchMove', [{ x: from.x + step * 8, y: from.y, id: 1 }]);
  }
  await touch('touchEnd', []);

  await expect
    .poll(async () => Math.abs((await builder()).sticks[0]!.pose.yaw - start.yaw))
    .toBeGreaterThan(0.05);
  const after = await settledCameraView(page);
  const dot = after.x * before.x + after.y * before.y + after.z * before.z;
  expect(dot).toBeGreaterThan(0.999999);
});

test('@mobile a second finger during a gizmo drag pinches the camera instead of rotating it (#127)', async ({
  page,
}) => {
  await openPanel(page, 'Scene');
  await page.getByRole('combobox', { name: 'Scene' }).selectOption({ label: 'Stick bomb builder' });
  await page.getByRole('button', { name: 'Add stick' }).tap();
  const builder = () => page.evaluate(() => window.__stickPhysics!.builder!);
  await expect.poll(async () => (await builder()).selectedId).toBe('stick-1');
  await closeButton(page).tap();
  const before = await settledCameraView(page);
  const start = (await builder()).sticks[0]!.pose;

  // The first finger grabs the stick at its centre (the move handle) and drags it past the tap
  // slop. Then a second finger lands beside it and both spread apart (zoom in).
  const centre = await page.evaluate(
    (pose) => window.__stickPhysics!.camera!.project({ x: pose.x, y: pose.height, z: pose.z }),
    start,
  );
  const touch = await multiTouch(page);
  const first = { x: centre.x, y: centre.y, id: 1 };
  await touch('touchStart', [first]);
  for (let step = 1; step <= 4; step++) {
    await touch('touchMove', [{ ...first, x: first.x + step * 5 }]);
  }
  const grabbed = { ...first, x: first.x + 20 };
  const second = { x: grabbed.x + 40, y: grabbed.y, id: 2 };
  await touch('touchStart', [grabbed, second]);
  for (let step = 1; step <= 10; step++) {
    const spread = step * 8;
    await touch('touchMove', [
      { ...grabbed, x: grabbed.x - spread },
      { ...second, x: second.x + spread },
    ]);
  }
  await touch('touchEnd', [{ ...grabbed, x: grabbed.x - 80 }]);
  await touch('touchEnd', []);
  const after = await settledCameraView(page);

  // Zoomed in: spreading the fingers from 40 to 200 px apart shrinks the orbit a lot.
  expect(after.distance).toBeLessThan(0.8 * before.distance);
  // Not rotated (before #127 OrbitControls saw only the second finger and rotated with it).
  const dot = after.x * before.x + after.y * before.y + after.z * before.z;
  expect(dot).toBeGreaterThan(0.9999);
  // The drag before the pinch was kept (the guard commits it), so the gizmo really had the finger.
  await expect
    .poll(async () => {
      const moved = (await builder()).sticks[0]!.pose;
      return Math.hypot(moved.x - start.x, moved.z - start.z);
    })
    .toBeGreaterThan(0.1);
});

test('@mobile the debug overlay has its own 44 px Close (#117)', async ({ page }) => {
  await openPanel(page, 'Playback');
  const toggle = page.getByRole('checkbox', { name: 'Show debug overlay' });
  await toggle.check();
  await closeButton(page).tap();
  const overlay = page.getByRole('region', { name: 'Debug overlay' });
  await expect(overlay).toBeVisible();

  const close = overlay.getByRole('button', { name: 'Close debug overlay' });
  await expect(close).toBeInViewport();
  const box = (await close.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeGreaterThanOrEqual(44);
  const help = page.getByRole('button', { name: 'Help', exact: true });
  expect(overlaps(box, (await help.boundingBox())!)).toBe(false);
  expect(overlaps(box, (await page.locator('#quick-bar').boundingBox())!)).toBe(false);

  await close.tap();
  await expect(overlay).toBeHidden();
  await expect(canvas(page)).toBeFocused();
  await openPanel(page, 'Playback');
  await expect(toggle).not.toBeChecked();
});

/** Whether two boxes overlap. */
function overlaps(
  a: { x: number; y: number; width: number; height: number },
  b: typeof a,
): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

test('@mobile the Help button stays clear of the quick bar and the open drawer', async ({
  page,
}) => {
  const help = page.getByRole('button', { name: 'Help', exact: true });
  await expect(help).toBeInViewport();
  const helpBox = (await help.boundingBox())!;
  expect(helpBox.width).toBeGreaterThanOrEqual(44);
  expect(overlaps(helpBox, (await page.locator('#quick-bar').boundingBox())!)).toBe(false);
  await openPanel(page, 'Scene');
  expect(overlaps(helpBox, (await page.locator('#panel-drawer').boundingBox())!)).toBe(false);
  expect(overlaps(helpBox, (await page.locator('#settings-panel').boundingBox())!)).toBe(false);
  // It still opens the help over the open drawer, and closing the help leaves the drawer open.
  await help.tap();
  const dialog = page.getByRole('dialog', { name: 'Welcome to StickPhysics' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Close help' }).tap();
  await expect(dialog).toBeHidden();
  await expect(panelsButton(page)).toHaveAttribute('aria-expanded', 'true');
});

test.describe('first visit', () => {
  // playwright.config.ts presets the "welcome seen" flag; start as a first-time visitor here.
  test.use({ storageState: { cookies: [], origins: [] } });

  test('@mobile the welcome fits the phone, and Build your own opens the builder', async ({
    page,
  }) => {
    const dialog = page.getByRole('dialog', { name: 'Welcome to StickPhysics' });
    await expect(dialog).toBeVisible();
    const box = (await dialog.boundingBox())!;
    const viewport = page.viewportSize()!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);

    await dialog.getByRole('button', { name: 'Build your own', exact: true }).tap();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Build' })).toBeVisible();
    await expect(panelsButton(page)).toHaveAttribute('aria-expanded', 'true');
  });
});
