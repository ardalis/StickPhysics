import { expect, test, type Page } from '@playwright/test';
import { DEFAULT_SURFACE } from '../src/sim/ground';
import { serializeSceneFile } from '../src/sim/scene-file';
import { STICK_PRESETS } from '../src/sim/stick-definition';
import { T_BAND_STICK, crowdedWeave, tBandWeave } from '../src/sim/testing/crowded-weave';
import { STANDARD_GRAVITY_SI } from '../src/sim/units';
import { basketWeaveDescription } from '../src/sim/woven-scenes';
import { waitForSim } from './support/sim';

// The stick bomb builder (#12). Assertions read the builder's scene description and the
// simulation through `window.__stickPhysics` (sim units: cm, rad), never canvas pixels. The
// editing test pauses the simulation: rebuilding is enough, nothing needs to step.

// Settle runs until the sticks rest (about 0.6 s of sim time here, #67); two sticks run near real
// time on a fast core, CI may be slower.
const SETTLE_TIMEOUT_MS = 45_000;

const builder = (page: Page) => page.evaluate(() => window.__stickPhysics!.builder!);
const stickIds = async (page: Page) => (await builder(page)).sticks.map((s) => s.id);
/** Mean height of a stick's segments in the running world, cm. */
const stickCentreY = (page: Page, id: string) =>
  page.evaluate((prefix) => {
    const ys = window
      .__stickPhysics!.sim!.bodies.filter((b) => b.name.startsWith(prefix))
      .map((b) => b.position.y);
    return ys.reduce((a, b) => a + b, 0) / ys.length;
  }, `${id}/`);

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto('./');
  await waitForSim(page);
  const scene = page.getByRole('combobox', { name: 'Scene' });
  await expect(scene).toBeEnabled();
  await scene.selectOption({ label: 'Stick bomb builder' });
  await expect(page.getByRole('heading', { name: 'Build' })).toBeVisible();
  await expect(page.getByText('No sticks yet. Add one to start building.')).toBeVisible();
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

test('the test hook reads an empty builder without throwing (#65)', async ({ page }) => {
  const stick = await page.evaluate(() => window.__stickPhysics!.sim!.stick);
  expect(stick.name).toBe('Standard');
  expect(stick.segmentCount).toBeGreaterThan(0);
});

test('add, place, duplicate, delete, undo and redo sticks', async ({ page }) => {
  await page.getByRole('button', { name: 'Pause' }).click();
  const add = page.getByRole('button', { name: 'Add stick' });
  await add.click();
  // "Add stick" adds the Stick panel's stick (#24).
  await page.getByRole('combobox', { name: 'Preset' }).selectOption('jumbo');
  await expect(page.getByText('Jumbo, from the Stick panel')).toBeVisible();
  await add.click();
  await expect.poll(() => stickIds(page)).toEqual(['stick-1', 'stick-2']);
  expect((await builder(page)).selectedId).toBe('stick-2');
  await expect(page.getByRole('group', { name: 'Stick 2' })).toBeVisible();

  // Turn it across stick 1 and lift it 2 cm: typed values, then an arrow-key nudge.
  await page.getByRole('spinbutton', { name: 'Turn (degrees)' }).fill('90');
  await page.getByRole('spinbutton', { name: 'Z (mm)' }).fill('0');
  const lift = page.getByRole('spinbutton', { name: 'Lift (mm)' });
  await lift.fill('20');
  await lift.press('ArrowUp'); // + 0.5 mm
  await lift.press('Shift+ArrowUp'); // snaps to the next 5 mm
  await expect(lift).toHaveValue('25');
  const placed = (await builder(page)).sticks[1]!;
  expect(placed.size).toBe('Jumbo');
  expect(placed.pose.yaw).toBeCloseTo(Math.PI / 2, 6);
  expect(placed.pose.z).toBe(0);
  // Lift 25 mm above the 0.09 cm half thickness of a level jumbo stick.
  expect(placed.pose.height).toBeCloseTo(2.5 + 0.09, 6);

  // The world follows the description (field edits rebuild within 0.1 s): stick 2's segments
  // sit 2.59 cm up, held still.
  await expect.poll(() => stickCentreY(page, 'stick-2')).toBeCloseTo(2.59, 3);

  await page.getByRole('button', { name: 'Duplicate Stick 2' }).click();
  await expect.poll(() => stickIds(page)).toEqual(['stick-1', 'stick-2', 'stick-3']);
  await page.getByRole('radio', { name: /Stick 1/ }).check();
  await expect(page.getByRole('group', { name: 'Stick 1' })).toBeVisible();
  await page.getByRole('button', { name: 'Delete Stick 1' }).click();
  await expect.poll(() => stickIds(page)).toEqual(['stick-2', 'stick-3']);

  // Undo with the button, redo with the keyboard (focus outside the text fields).
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => stickIds(page)).toEqual(['stick-1', 'stick-2', 'stick-3']);
  await page.getByRole('application', { name: '3D stick bomb simulation view' }).focus();
  await page.keyboard.press('Control+Shift+Z');
  await expect.poll(() => stickIds(page)).toEqual(['stick-2', 'stick-3']);
  // Delete removes the selected stick.
  await page.keyboard.press('Delete');
  await expect.poll(() => stickIds(page)).toHaveLength(1);
  // The physics worker rebuilds the scene one message later (#106).
  await expect.poll(() => page.evaluate(() => window.__stickPhysics!.sim!.bodies.length)).toBe(9);
});

test('Settle releases the sticks, then saves the settled state for Reset', async ({ page }) => {
  test.setTimeout(SETTLE_TIMEOUT_MS + 30_000);
  const add = page.getByRole('button', { name: 'Add stick' });
  await add.click();
  await add.click();
  await page.getByRole('spinbutton', { name: 'Turn (degrees)' }).fill('90');
  await page.getByRole('spinbutton', { name: 'Z (mm)' }).fill('0');
  await page.getByRole('spinbutton', { name: 'Lift (mm)' }).fill('10');
  await page.getByRole('button', { name: 'Pause' }).click();

  await page.getByRole('button', { name: 'Settle' }).click();
  // Settle plays a paused simulation, and shows how long it has been running.
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  await expect(page.getByText(/^Settling… \d+\.\d s$/)).toBeVisible();
  await expect
    .poll(async () => (await builder(page)).phase, { timeout: SETTLE_TIMEOUT_MS })
    .toBe('settled');
  await expect(
    page.getByRole('status').filter({ hasText: /^Settled after \d+\.\d s\./ }),
  ).toBeVisible();
  await expect(page.getByText(/^Settling…/)).toBeHidden();
  // It ended at rest, after the minimum and well before the 20 s cap.
  const seconds = (await builder(page)).settleSeconds;
  expect(seconds).toBeGreaterThanOrEqual(0.5);
  expect(seconds).toBeLessThan(10);
  const savedTime = await page.evaluate(() => window.__stickPhysics!.sim!.savedTime);
  expect(savedTime).toBeGreaterThan(0);
  // Stick 2 fell onto stick 1: its centre is one thickness (0.2 cm) above stick 1's.
  const settledY = await stickCentreY(page, 'stick-2');
  expect(settledY).toBeLessThan(0.5);

  // Reset simulation returns to the settled state, not to the held build.
  await page.getByRole('button', { name: 'Pause' }).click();
  await page.getByRole('button', { name: 'Reset simulation' }).click();
  expect((await builder(page)).phase).toBe('settled');
  expect(await stickCentreY(page, 'stick-2')).toBeCloseTo(settledY, 3);

  // Back to building rebuilds the description: held where it was placed, 1 cm up.
  await page.getByRole('button', { name: 'Back to building' }).click();
  await expect.poll(async () => (await builder(page)).phase).toBe('building');
  await expect(page.getByRole('button', { name: 'Settle' })).toBeVisible();
});

test('bend a stick with bend points (#47)', async ({ page }) => {
  await page.getByRole('button', { name: 'Pause' }).click();
  await page.getByRole('button', { name: 'Add stick' }).click();
  await expect.poll(() => stickIds(page)).toEqual(['stick-1']);
  const bend = page.getByRole('group', { name: 'Bend' });
  const addPoint = bend.getByRole('button', { name: 'Add bend point' });
  // Centre, then the two ends: a straight line through them until an offset changes.
  for (let i = 0; i < 3; i++) await addPoint.click();
  await expect(page.getByRole('status').filter({ hasText: 'Added bend point 3' })).toBeVisible();
  await expect(bend.getByRole('spinbutton', { name: 'Bend point 2 along (mm)' })).toHaveValue(
    '-57',
  );
  const lift = await page.getByRole('spinbutton', { name: 'Lift (mm)' }).inputValue();

  // Raise the middle 4 mm: typed, then nudged 0.1 mm up and back.
  const offset = bend.getByRole('spinbutton', { name: 'Bend point 1 offset (mm)' });
  await offset.fill('4');
  await offset.press('ArrowUp');
  await offset.press('ArrowDown');
  await expect(offset).toHaveValue('4');
  await expect
    .poll(async () => (await builder(page)).sticks[0]!.pose.bend?.[0]?.offset ?? 0)
    .toBeCloseTo(0.4, 9);
  const points = (await builder(page)).sticks[0]!.pose.bend!;
  expect(points.map((p) => p.at)).toEqual([0, -5.7, 5.7]);
  expect(points.slice(1).map((p) => p.offset)).toEqual([0, 0]);
  // Bending keeps the lift (the stick still rests on the ground).
  await expect(page.getByRole('spinbutton', { name: 'Lift (mm)' })).toHaveValue(lift);

  // The world is rebuilt bent: the middle segment sits about 4 mm above the end ones.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const ys = window
          .__stickPhysics!.sim!.bodies.filter((b) => b.name.startsWith('stick-1/'))
          .map((b) => b.position.y);
        return ys[4]! - ys[0]!;
      }),
    )
    .toBeGreaterThan(0.3);

  // A bend that would snap the stick is refused, and says why.
  await offset.fill('12');
  await expect(page.locator('#builder-status')).toContainText('a real stick would snap');
  await offset.fill('4');

  // Removing a point leaves two: a straight stick again.
  await bend.getByRole('button', { name: 'Remove bend point 1' }).click();
  await expect.poll(async () => (await builder(page)).sticks[0]!.pose.bend).toHaveLength(2);
  await expect(bend.getByRole('spinbutton', { name: 'Bend point 3 along (mm)' })).toBeHidden();
});

test('add a stick to a woven basket, flip crossings, Settle (#78)', async ({ page }) => {
  await page.getByRole('button', { name: 'Pause' }).click();
  const basket = serializeSceneFile({
    preset: 'builder',
    stick: STICK_PRESETS.standard,
    settings: { surface: DEFAULT_SURFACE, gravitySI: STANDARD_GRAVITY_SI },
    description: basketWeaveDescription(STICK_PRESETS.standard),
  });
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import file' }).click();
  await (
    await chooser
  ).setFiles({ name: 'basket.json', mimeType: 'application/json', buffer: Buffer.from(basket) });
  await expect.poll(async () => (await builder(page)).crossings.length).toBe(9);
  const crossings = page.getByRole('group', { name: 'Crossings' });
  await expect(crossings.getByRole('checkbox', { name: /Weave crossing sticks/ })).toBeChecked();
  // The weave sets lift and tilt.
  await expect(page.getByRole('spinbutton', { name: 'Lift (mm)' })).toHaveAttribute('readonly');

  // Add stick lists the new stick's crossings instead of failing.
  await page.getByRole('button', { name: 'Add stick' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Added Stick 7.' })).toContainText(
    '3 new crossings',
  );
  expect((await builder(page)).crossings).toHaveLength(12);
  await expect.poll(() => stickIds(page)).toHaveLength(7);
  const over = async (a: string, b: string) =>
    (await builder(page)).crossings.find((c) => c.a === a && c.b === b)?.over;
  // The default alternates along column stick-4: over the new row, as it is under row 3.
  expect(await over('stick-4', 'stick-7')).toBe('stick-4');

  // Flip it from the list (keyboard accessible) ...
  await crossings.getByRole('button', { name: 'Flip: put Stick 7 over Stick 4' }).click();
  await expect(page.locator('#builder-status')).toContainText('Stick 7 now goes over Stick 4.');
  expect(await over('stick-4', 'stick-7')).toBe('stick-7');
  // ... and the centre crossing by clicking it in the top view.
  const centre = await over('stick-2', 'stick-5');
  await page.locator('#builder-plan [data-crossing="stick-2 stick-5"] circle').click();
  await expect.poll(() => over('stick-2', 'stick-5')).not.toBe(centre);

  // The world is rebuilt as the edited weave, and Settle starts loading it.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.__stickPhysics!.sim!.bodies.filter((b) => b.name.startsWith('stick-7/')).length,
      ),
    )
    .toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Settle' }).click();
  await expect(page.locator('#builder-status')).toContainText('Settling: the weave is loaded');
  expect((await builder(page)).phase).toBe('settling');
});

test('warn about overlapping sticks, raise one, and Settle anyway (#49)', async ({ page }) => {
  await page.getByRole('button', { name: 'Pause' }).click();
  const add = page.getByRole('button', { name: 'Add stick' });
  await add.click();
  await add.click();
  // Turned across stick 1 at the same lift: one inside the other by a thickness (2 mm).
  await page.getByRole('spinbutton', { name: 'Turn (degrees)' }).fill('90');
  await page.getByRole('spinbutton', { name: 'Z (mm)' }).fill('0');
  const overlaps = page.getByRole('group', { name: 'Overlapping sticks' });
  await expect(overlaps).toContainText('Stick 1 and Stick 2 overlap by 2.0 mm');
  expect((await builder(page)).overlaps).toMatchObject([
    { a: 'stick-1', b: 'stick-2', raise: 'stick-2' },
  ]);
  await expect(page.locator('#builder-plan .plan-stick.overlapping')).toHaveCount(2);

  // Settle warns first, and does not settle.
  const settle = page.locator('#builder-settle');
  await settle.click();
  await expect(page.locator('#builder-status')).toContainText(
    'Stick 1 and Stick 2 start inside each other',
  );
  await expect(settle).toHaveText('Settle anyway');
  expect((await builder(page)).phase).toBe('building');

  // Raise lifts stick 2 to rest on stick 1: the warning goes, and Settle is plain Settle again.
  await overlaps.getByRole('button', { name: 'Raise Stick 2' }).click();
  await expect(overlaps).toBeHidden();
  expect((await builder(page)).overlaps).toEqual([]);
  const raised = (await builder(page)).sticks[1]!.pose.height;
  expect(raised).toBeGreaterThan(0.3);
  expect(raised).toBeLessThan(0.32);
  await expect(settle).toHaveText('Settle');

  // Undo brings the overlap back; Settle anyway (the second press) settles.
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(overlaps).toBeVisible();
  await settle.click();
  await expect(settle).toHaveText('Settle anyway');
  await settle.click();
  await expect.poll(async () => (await builder(page)).phase).not.toBe('building');
});

test('drag a held stick in the view: it snaps to the 10 mm grid, as one undo step (#46)', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Pause' }).click();
  await page.getByRole('button', { name: 'Add stick' }).click();
  await expect.poll(() => stickIds(page)).toEqual(['stick-1']);
  const start = (await builder(page)).sticks[0]!.pose;
  const cameraBefore = await page.evaluate(() => window.__stickPhysics!.camera!.position);

  // Grab the stick part-way along its length (the lift arrow stands over its centre) and drag it
  // 32 mm along x and 21 mm along z, in the plane it lies in: it lands on the 10 mm grid.
  const along = 3; // cm from the centre, inside the 5.7 cm half length
  const [from, to] = await page.evaluate(
    ({ p, along }) => {
      const c = window.__stickPhysics!.camera!;
      return [
        c.project({ x: p.x + along, y: p.height, z: p.z }),
        c.project({ x: p.x + along + 3.2, y: p.height, z: p.z + 2.1 }),
      ];
    },
    { p: start, along },
  );
  await page.mouse.move(from!.x, from!.y);
  await page.mouse.down();
  await page.mouse.move(to!.x, to!.y, { steps: 8 });
  await page.mouse.up();

  const snap = (cm: number) => Math.round(cm); // 10 mm = 1 cm grid
  await expect
    .poll(async () => (await builder(page)).sticks[0]!.pose.x)
    .toBeCloseTo(snap(start.x + 3.2), 6);
  const moved = (await builder(page)).sticks[0]!.pose;
  expect(moved.z).toBeCloseTo(snap(start.z + 2.1), 6);
  expect(moved.height).toBeCloseTo(start.height, 9);
  expect(moved.yaw).toBe(start.yaw);
  await expect(page.locator('#builder-status')).toHaveText(/^Moved Stick 1 to X 30 mm, Z /);
  // The drag moved the stick, not the camera.
  expect(await page.evaluate(() => window.__stickPhysics!.camera!.position)).toEqual(cameraBefore);
  // The release rebuilt the world: the stick's segments are centred where it was dragged.
  const centreX = () =>
    page.evaluate(() => {
      const xs = window
        .__stickPhysics!.sim!.bodies.filter((b) => b.name.startsWith('stick-1/'))
        .map((b) => b.position.x);
      return xs.reduce((a, b) => a + b, 0) / xs.length;
    });
  await expect.poll(centreX).toBeCloseTo(moved.x, 3);

  // One undo takes the whole drag back.
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await builder(page)).sticks[0]!.pose).toEqual(start);
  expect((await builder(page)).canUndo).toBe(true); // the Add stick step is still there

  // Escape during a drag takes it back: the description is as it was, and still one undo step.
  await page.mouse.move(from!.x, from!.y);
  await page.mouse.down();
  await page.mouse.move(to!.x, to!.y, { steps: 8 });
  await expect.poll(async () => (await builder(page)).sticks[0]!.pose.x).not.toBe(start.x);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('#builder-status')).toHaveText('Drag cancelled.');
  expect((await builder(page)).sticks[0]!.pose).toEqual(start);
});

test('turning a woven stick into a crossing no bend can weave is refused, not a crash (#119)', async ({
  page,
}) => {
  // Five woven sticks: stick 5 crosses sticks 1–4. Turning stick 4 to 25° makes it cross stick 3
  // at a shallow angle right beside where both cross stick 5, in a cycle. Before #119 the weave
  // planner diverged, the worker built the sticks at an infinite height, and the first step
  // stopped the simulation for good ("Sorry, the simulation stopped after an error").
  const file = serializeSceneFile({
    preset: 'builder',
    stick: STICK_PRESETS.standard,
    settings: { surface: DEFAULT_SURFACE, gravitySI: STANDARD_GRAVITY_SI },
    description: crowdedWeave(),
  });
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import file' }).click();
  await (
    await chooser
  ).setFiles({ name: 'crowded.json', mimeType: 'application/json', buffer: Buffer.from(file) });
  await expect.poll(async () => (await builder(page)).crossings.length).toBe(4);
  await page.getByRole('radio', { name: /^Stick 4\b/ }).check();
  const turn = page.getByRole('spinbutton', { name: 'Turn (degrees)' });
  await turn.fill('25');

  // The worker refuses to build it; the builder takes the turn back and says why.
  await expect(page.locator('#builder-status')).toContainText(
    'Not applied: Stick 4 would have to bend too steeply',
  );
  await expect.poll(async () => (await builder(page)).sticks[3]!.pose.yaw).toBe(0);
  // The field keeps what was typed while it has focus; leaving it shows the applied turn again.
  await turn.press('Tab');
  await expect(turn).toHaveValue('0');
  expect((await builder(page)).crossings).toHaveLength(4);
  // The simulation is still alive: no error message, and it keeps playing.
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(await page.evaluate(() => window.__stickPhysics!.physics)).toBe('ready');
  const frames = () => page.evaluate(() => window.__stickPhysics!.sim!.frameCount);
  const before = await frames();
  await expect.poll(frames).toBeGreaterThan(before);
  const heights = await page.evaluate(() =>
    window.__stickPhysics!.sim!.bodies.map((b) => b.position.y),
  );
  expect(heights.every(Number.isFinite)).toBe(true);

  // The worker logs the refused build; nothing else went wrong.
  expect(errors.filter((e) => e.includes('the scene could not be built'))).not.toHaveLength(0);
  errors = errors.filter((e) => !e.includes('the scene could not be built'));
});

/** Loads `description` into the builder through Import file, as a saved builder scene. */
async function importBuilderScene(page: Page, description: ReturnType<typeof tBandWeave>) {
  const file = serializeSceneFile({
    preset: 'builder',
    stick: STICK_PRESETS.standard,
    settings: { surface: DEFAULT_SURFACE, gravitySI: STANDARD_GRAVITY_SI },
    description,
  });
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import file' }).click();
  await (
    await chooser
  ).setFiles({ name: 'scene.json', mimeType: 'application/json', buffer: Buffer.from(file) });
  await expect
    .poll(async () => (await builder(page)).crossings.length)
    .toBe(description.crossings!.length);
}

/** The x of the column's pose in the description, and of its segments in the running world, cm. */
const columnX = async (page: Page) => (await builder(page)).sticks[4]!.pose.x;
const builtColumnX = () => stickCentreX(T_BAND_STICK);
const stickCentreX = (id: string) => (page: Page) =>
  page.evaluate((prefix) => {
    const xs = window
      .__stickPhysics!.sim!.bodies.filter((b) => b.name.startsWith(prefix))
      .map((b) => b.position.x);
    return xs.reduce((a, b) => a + b, 0) / xs.length;
  }, `${id}/`);

// The T band (#166): moving the column of `tBandWeave()` past the rows' ends crosses about
// x = 5.7–6.1 cm, where its side lies on stick 1's end without crossing it, which the weave
// planner refuses. Before #166 a rebuild in the band took back the whole edit.
test.describe('moving a woven stick past another stick’s end (#166)', () => {
  test.beforeEach(async ({ page }) => {
    await page.getByRole('button', { name: 'Pause' }).click();
    await importBuilderScene(page, tBandWeave());
    await page.getByRole('radio', { name: /^Stick 5\b/ }).check();
  });

  test('arrow-key nudges cross the band without being taken back', async ({ page }) => {
    const x = page.getByRole('spinbutton', { name: 'X (mm)' });
    await x.fill('55');
    // One millimetre at a time, slower than the field rebuilds (0.1 s), so some land in the band.
    for (let mm = 56; mm <= 65; mm++) {
      await x.press('ArrowUp');
      expect(await columnX(page)).toBeCloseTo(mm / 10, 9);
      // Before the band the field run is rebuilt as it goes; in it, it waits.
      if (mm === 56) await expect.poll(() => builtColumnX()(page)).toBeCloseTo(5.6, 3);
      else await page.waitForTimeout(150);
    }
    await x.press('Enter');
    await expect.poll(() => builtColumnX()(page)).toBeCloseTo(6.5, 3);
    expect(await columnX(page)).toBeCloseTo(6.5, 9);
    await expect(page.locator('#builder-status')).not.toContainText('Not applied');
    // It still crosses stick 4; the rows' crossings are gone.
    expect((await builder(page)).crossings).toHaveLength(1);
  });

  test('a run of nudges that ends in the band goes back to its last clear step', async ({
    page,
  }) => {
    const x = page.getByRole('spinbutton', { name: 'X (mm)' });
    await x.fill('55');
    for (let i = 0; i < 5; i++) {
      await x.press('ArrowUp');
      await page.waitForTimeout(150);
    }
    expect(await columnX(page)).toBeCloseTo(6, 9);
    await x.press('Tab');
    await expect(page.locator('#builder-status')).toContainText(
      'Not applied: Stick 5 would lie on Stick 1 without crossing',
    );
    // Back before the band, not to where the run began (4 cm).
    const back = await columnX(page);
    expect(back).toBeGreaterThanOrEqual(5.5);
    expect(back).toBeLessThan(5.7);
    await expect(x).toHaveValue(String(Math.round(back * 10)));
    await expect.poll(() => builtColumnX()(page)).toBeCloseTo(back, 3);
    // Still one undo step: the run, now ending at its clear step.
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => columnX(page)).toBe(4);
  });

  test('arrow keys alone: a coarse nudge into the band goes back to the one before', async ({
    page,
  }) => {
    const x = page.getByRole('spinbutton', { name: 'X (mm)' });
    await x.focus();
    await x.press('Shift+ArrowUp'); // 50 mm
    await expect.poll(() => builtColumnX()(page)).toBeCloseTo(5, 3);
    await x.press('Shift+ArrowUp'); // 60 mm, in the band
    expect(await columnX(page)).toBeCloseTo(6, 9);
    await x.press('Tab');
    await expect(page.locator('#builder-status')).toContainText(
      'Not applied: Stick 5 would lie on Stick 1 without crossing',
    );
    await expect.poll(() => columnX(page)).toBeCloseTo(5, 9);
    await expect(x).toHaveValue('50');
    await expect.poll(() => builtColumnX()(page)).toBeCloseTo(5, 3);
  });

  test('a drag released in the band goes on to the next clear grid point', async ({ page }) => {
    // Grab the column beyond the rows (they lie at z 0–6 cm; it runs from z ≈ −1.7 to 9.7 cm)
    // and drag it 2 cm along x: the 10 mm grid puts it at 6 cm, in the band.
    const start = (await builder(page)).sticks[4]!.pose;
    const y = await page.evaluate(() => {
      const ys = window
        .__stickPhysics!.sim!.bodies.filter((b) => b.name.startsWith('stick-5/'))
        .map((b) => b.position.y);
      return ys.reduce((a, b) => a + b, 0) / ys.length;
    });
    const [from, to] = await page.evaluate(
      ({ p, y }) => {
        const c = window.__stickPhysics!.camera!;
        return [c.project({ x: p.x, y, z: p.z + 3.6 }), c.project({ x: p.x + 2, y, z: p.z + 3.6 })];
      },
      { p: start, y },
    );
    await page.mouse.move(from!.x, from!.y);
    await page.mouse.down();
    await page.mouse.move(to!.x, to!.y, { steps: 8 });
    await page.mouse.up();

    await expect(page.locator('#builder-status')).toContainText(
      'nearest spot where it does not lie on Stick 1 without crossing it',
    );
    await expect.poll(() => columnX(page)).toBeCloseTo(7, 9);
    await expect.poll(() => builtColumnX()(page)).toBeCloseTo(7, 3);
    expect((await builder(page)).sticks[4]!.pose.z).toBeCloseTo(start.z, 9);
  });
});
