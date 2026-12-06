import { readFile } from 'node:fs/promises';
import { expect, test, type Download, type Page } from '@playwright/test';
import { PHOTO_BOOTH_LIMIT, WEB_LONG_EDGE } from '../src/app/photo-booth';
import { waitForSim } from './support/sim';

// Clean image capture and the Photo Booth (#169). Each test starts with an empty Photo Booth: every
// test gets a new browser context, so a new IndexedDB.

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

const cameraButton = (page: Page) =>
  page.locator('#capture-tools').getByRole('button', { name: 'Take snapshot' });
const boothButton = (page: Page) =>
  page.locator('#capture-tools').getByRole('button', { name: /^Photo Booth/ });
const booth = (page: Page) => page.getByRole('dialog', { name: 'Photo Booth' });
const thumbnails = (page: Page) => booth(page).locator('.photo-booth-item');

async function snap(page: Page, expected: number): Promise<void> {
  await cameraButton(page).click();
  await expect(boothButton(page)).toHaveAccessibleName(
    `Photo Booth, ${expected} snapshot${expected === 1 ? '' : 's'}`,
  );
}

async function bytesOf(download: Download): Promise<Buffer> {
  return readFile(await download.path());
}

/** Width and height from a PNG's IHDR chunk, and its colour type (6: RGBA). */
function pngInfo(png: Buffer) {
  expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20), colorType: png[25] };
}

test('the camera saves a transparent snapshot of the sticks that survives a reload', async ({
  page,
}) => {
  await expect(boothButton(page)).toHaveAccessibleName('Photo Booth, empty');
  await snap(page, 1);
  await expect(page.locator('#capture-toast')).toContainText('Snapshot saved to the Photo Booth');

  // The stored master: a transparent PNG cropped to the sticks, with the stick opaque somewhere.
  const master = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('stickphysics');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const all = await new Promise<{ image: Blob; width: number; height: number }[]>(
      (resolve, reject) => {
        const req = db.transaction('snapshots').objectStore('snapshots').getAll();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      },
    );
    db.close();
    const { image, width, height } = all[0]!;
    const bitmap = await createImageBitmap(image);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    const data = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
    let opaque = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i]! > 200) opaque++;
    return {
      type: image.type,
      width,
      height,
      bitmapWidth: bitmap.width,
      cornerAlpha: data[3],
      opaqueShare: opaque / (data.length / 4),
    };
  });
  expect(master.type).toBe('image/png');
  expect(Math.max(master.width, master.height)).toBe(3000);
  expect(master.bitmapWidth).toBe(master.width);
  expect(master.cornerAlpha).toBe(0); // no ground, no background
  expect(master.opaqueShare).toBeGreaterThan(0.01); // the stick fills part of the crop

  await page.reload();
  await waitForSim(page);
  await expect(boothButton(page)).toHaveAccessibleName('Photo Booth, 1 snapshot');
  await boothButton(page).click();
  await expect(booth(page)).toBeVisible();
  await expect(thumbnails(page)).toHaveCount(1);
});

test('downloads one image in the chosen size and format, and several as a zip', async ({
  page,
}) => {
  await snap(page, 1);
  await snap(page, 2);
  await boothButton(page).click();
  const dialog = booth(page);
  await expect(thumbnails(page)).toHaveCount(2);
  const download = dialog.getByRole('button', { name: /^Download/ });
  await expect(download).toBeDisabled();

  // One, as a web-size PNG (the default).
  await dialog.getByRole('checkbox').first().check();
  await expect(download).toHaveText('Download image');
  let downloaded = page.waitForEvent('download');
  await download.click();
  let file = await downloaded;
  expect(file.suggestedFilename()).toMatch(/^stick-bomb-\d{4}-\d\d-\d\d-\d{6}-web\.png$/);
  const png = pngInfo(await bytesOf(file));
  expect(Math.max(png.width, png.height)).toBe(WEB_LONG_EDGE);
  expect(png.colorType).toBe(6);

  // The choice is remembered: JPEG at print size, after a reload.
  await dialog.getByLabel('Format').selectOption('jpeg');
  await dialog.getByLabel('Size').selectOption('print');
  await page.reload();
  await waitForSim(page);
  await boothButton(page).click();
  await expect(dialog.getByLabel('Format')).toHaveValue('jpeg');
  await expect(dialog.getByLabel('Size')).toHaveValue('print');

  // Both, as a zip of two JPEGs.
  await dialog.getByRole('button', { name: 'Select all' }).click();
  await expect(download).toHaveText('Download 2 images (zip)');
  downloaded = page.waitForEvent('download');
  await download.click();
  file = await downloaded;
  expect(file.suggestedFilename()).toMatch(/^stick-bombs-.*\.zip$/);
  const zip = await bytesOf(file);
  expect(zip.readUInt32LE(0)).toBe(0x04034b50);
  const end = zip.length - 22;
  expect(zip.readUInt32LE(end)).toBe(0x06054b50);
  expect(zip.readUInt16LE(end + 10)).toBe(2);
  // The first entry is a JPEG.
  const nameLength = zip.readUInt16LE(26);
  expect(zip.subarray(30, 30 + nameLength).toString()).toMatch(/-print\.jpg$/);
  expect([...zip.subarray(30 + nameLength, 33 + nameLength)]).toEqual([0xff, 0xd8, 0xff]);
  await expect(dialog.getByRole('status')).toContainText('Downloaded 2 images');
});

test('deletes one snapshot, clears them all, and keeps only the newest ten', async ({ page }) => {
  test.slow(); // eleven 3000 px captures on software WebGL
  for (let i = 1; i <= PHOTO_BOOTH_LIMIT + 1; i++) {
    await snap(page, Math.min(i, PHOTO_BOOTH_LIMIT));
  }
  await boothButton(page).click();
  await expect(thumbnails(page)).toHaveCount(PHOTO_BOOTH_LIMIT);

  const first = thumbnails(page).first();
  const id = await first.getAttribute('data-id');
  await first.getByRole('button', { name: /^Delete snapshot 1,/ }).click();
  await expect(thumbnails(page)).toHaveCount(PHOTO_BOOTH_LIMIT - 1);
  await expect(booth(page).locator(`[data-id="${id}"]`)).toHaveCount(0);
  await expect(
    booth(page)
      .getByRole('button', { name: /^Delete snapshot/ })
      .first(),
  ).toBeFocused();

  page.once('dialog', (confirm) => void confirm.accept());
  await booth(page).getByRole('button', { name: 'Clear Photo Booth' }).click();
  await expect(thumbnails(page)).toHaveCount(0);
  await expect(booth(page).getByText('No snapshots yet.')).toBeVisible();
  await expect(boothButton(page)).toHaveAccessibleName('Photo Booth, empty');

  // Escape closes it and focus goes back to the Photo Booth button.
  await page.keyboard.press('Escape');
  await expect(booth(page)).toBeHidden();
  await expect(boothButton(page)).toBeFocused();
});

test('the Photo Booth takes snapshots too, and its keys do not reach the shortcuts', async ({
  page,
}) => {
  await boothButton(page).click();
  const dialog = booth(page);
  await expect(dialog.getByText('No snapshots yet.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Take snapshot' }).click();
  await expect(thumbnails(page)).toHaveCount(1);
  await expect(dialog.getByRole('status')).toContainText('Snapshot saved');

  const playing = () => page.evaluate(() => window.__stickPhysics!.sim!.playing);
  const wasPlaying = await playing();
  await page.keyboard.press('k');
  expect(await playing()).toBe(wasPlaying);
});
