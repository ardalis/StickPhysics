import {
  IMAGE_FORMATS,
  IMAGE_QUALITIES,
  PHOTO_BOOTH_LIMIT,
  downscaleSize,
  loadPreferences,
  savePreferences,
  snapshotFileName,
  snapshotId,
  uniqueNames,
  zipFileName,
  type ImageFormat,
  type ImageQuality,
  type PhotoBoothPreferences,
  type Snapshot,
  type SnapshotStore,
} from '../app/photo-booth';
import { setJpegDpi, setPngDpi } from '../app/image-density';
import { SnapshotStoreClosedError } from '../app/photo-booth-db';
import { createZip } from '../app/zip';
import type { SceneCapture } from '../render/scene';
import { canvasToBlob, releaseCanvas, scaleImage } from '../render/image-canvas';
import { pageStorage } from './first-visit';

/**
 * Clean image capture (#169): a camera button beside Help takes a snapshot of the sticks on a
 * transparent background, and a Photo Booth button opens the last ten, kept in this browser. In
 * the Photo Booth (a modal `<dialog>`, built like the Help dialog) snapshots can be selected,
 * downloaded in a web or print size as PNG, WebP or JPEG (several at once as a zip), deleted one
 * at a time, or all cleared. The size and format chosen are remembered.
 *
 * This module builds its own markup (see `.capture-*` and `.photo-booth-*` in `style.css`).
 */
export interface PhotoBoothOptions {
  /** Captures the sticks as they are drawn now; undefined if there is nothing to capture. */
  capture(): Promise<SceneCapture | undefined>;
  /** Where snapshots are kept (resolved once; IndexedDB or this page's memory). */
  readonly store: Promise<SnapshotStore>;
}

export interface PhotoBoothHandle {
  open(): void;
  close(): void;
  readonly isOpen: boolean;
  /** Takes a snapshot, as the camera button does. */
  takeSnapshot(): Promise<void>;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
/** Outline icons, 24 × 24, drawn with `currentColor`. */
const CAMERA_ICON =
  'M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z' +
  'M12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z';
const GALLERY_ICON =
  'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z' +
  'M3 16l5-5 4 4 3-3 6 6M15 10.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z';
/** How long a message beside the buttons stays, ms. */
const TOAST_MS = 3500;

const timeFormat = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

export function bindPhotoBooth(options: PhotoBoothOptions): PhotoBoothHandle {
  const app = document.querySelector<HTMLElement>('#app');
  if (!app) throw new Error('StickPhysics: #app not found');

  const storage = pageStorage();
  let preferences = loadPreferences(storage);
  let store: SnapshotStore | undefined;
  let snapshots: Snapshot[] = [];
  const selected = new Set<string>();
  /** Object URLs of the thumbnails on show, by snapshot id; revoked when they go. */
  const thumbnailUrls = new Map<string, string>();
  /** A capture, download, delete or clear is running; other actions wait for it. */
  let busy = false;

  // The two buttons beside Help, and the message line next to them.
  const cameraButton = iconButton('capture-button', 'Take snapshot', CAMERA_ICON);
  const boothButton = iconButton('photo-booth-button', 'Photo Booth', GALLERY_ICON);
  boothButton.setAttribute('aria-haspopup', 'dialog');
  const count = element('span', { className: 'photo-booth-count' });
  count.setAttribute('aria-hidden', 'true');
  boothButton.append(count);
  const tools = element('div', { id: 'capture-tools', className: 'capture-tools' }, [
    cameraButton,
    boothButton,
  ]);
  tools.setAttribute('role', 'group');
  tools.setAttribute('aria-label', 'Snapshots');
  // Always in the page, so screen readers announce what is put in it; invisible while empty.
  const toast = element('p', { id: 'capture-toast', className: 'capture-toast' });
  toast.setAttribute('role', 'status');
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  const showToast = (message: string) => {
    toast.textContent = message;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast.textContent = ''), TOAST_MS);
  };

  const ui = buildDialog();
  const { dialog } = ui;
  app.append(tools, toast, dialog);

  const setStatus = (message: string) => {
    ui.status.textContent = message;
  };

  const refresh = () => {
    const n = snapshots.length;
    count.textContent = n > 0 ? String(n) : '';
    boothButton.setAttribute(
      'aria-label',
      n === 0 ? 'Photo Booth, empty' : `Photo Booth, ${n} snapshot${n === 1 ? '' : 's'}`,
    );
    for (const id of [...selected]) if (!snapshots.some((s) => s.id === id)) selected.delete(id);
    renderGrid();
    const chosen = selected.size;
    ui.empty.hidden = n > 0;
    ui.selectAll.hidden = n === 0;
    ui.selectAll.textContent = n > 0 && chosen === n ? 'Select none' : 'Select all';
    ui.download.disabled = chosen === 0;
    ui.download.textContent =
      chosen > 1 ? `Download ${chosen} images (zip)` : chosen === 1 ? 'Download image' : 'Download';
    ui.clear.disabled = n === 0;
    ui.persistence.hidden = store?.persistent !== false;
    dialog.setAttribute('aria-busy', String(busy));
  };

  /** Rebuilds the grid, reusing each snapshot's item (and its focus) where it already shows. */
  const renderGrid = () => {
    const existing = new Map(
      [...ui.grid.children].map((li) => [(li as HTMLElement).dataset.id ?? '', li as HTMLElement]),
    );
    const items = snapshots.map((s, i) => {
      const item = existing.get(s.id) ?? buildItem(s);
      existing.delete(s.id);
      const checkbox = item.querySelector<HTMLInputElement>('input[type="checkbox"]');
      if (checkbox) checkbox.checked = selected.has(s.id);
      // Numbered, so two snapshots taken in the same second still have different names.
      const when = timeFormat.format(s.takenAt);
      item.querySelector('.photo-booth-index')!.textContent = `${i + 1}.`;
      checkbox?.setAttribute('aria-label', `Select snapshot ${i + 1}, taken ${when}`);
      item
        .querySelector('.photo-booth-delete')!
        .setAttribute('aria-label', `Delete snapshot ${i + 1}, taken ${when}`);
      return item;
    });
    for (const [id, stale] of existing) {
      stale.remove();
      const url = thumbnailUrls.get(id);
      if (url) URL.revokeObjectURL(url);
      thumbnailUrls.delete(id);
    }
    // Moves only what is out of place: moving a node drops its focus.
    items.forEach((item, i) => {
      const at = ui.grid.children[i] ?? null;
      if (at !== item) ui.grid.insertBefore(item, at);
    });
  };

  const buildItem = (s: Snapshot): HTMLElement => {
    const when = timeFormat.format(s.takenAt);
    const url = URL.createObjectURL(s.thumbnail);
    thumbnailUrls.set(s.id, url);
    const img = element('img', { className: 'photo-booth-thumb' });
    img.src = url;
    img.alt = '';
    const checkbox = element('input', { type: 'checkbox' });
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) selected.add(s.id);
      else selected.delete(s.id);
      refresh();
    });
    const label = element('label', { className: 'photo-booth-pick' }, [
      img,
      element('span', { className: 'photo-booth-caption' }, [
        checkbox,
        element('span', { className: 'photo-booth-index' }),
        element('span', { textContent: when }),
      ]),
    ]);
    const size = element('span', {
      className: 'photo-booth-size',
      textContent: `${s.width} × ${s.height}`,
    });
    const remove = element('button', {
      type: 'button',
      className: 'photo-booth-delete',
      textContent: 'Delete',
    });
    remove.addEventListener('click', () => {
      void run(async () => {
        const index = snapshots.findIndex((x) => x.id === s.id);
        await store!.delete(s.id);
        snapshots = snapshots.filter((x) => x.id !== s.id);
        changed = true;
        selected.delete(s.id);
        refresh();
        setStatus(`Deleted the snapshot taken ${when}.`);
        // Focus the next item's Delete (or the previous one's, or Take snapshot).
        const buttons = ui.grid.querySelectorAll<HTMLButtonElement>('.photo-booth-delete');
        (buttons[Math.min(index, buttons.length - 1)] ?? ui.take).focus();
      });
    });
    const item = element('li', { className: 'photo-booth-item' }, [
      label,
      element('div', { className: 'photo-booth-item-footer' }, [size, remove]),
    ]);
    item.dataset.id = s.id;
    return item;
  };

  /** Set by any action that changed `snapshots`; the startup load then leaves them alone. */
  let changed = false;

  /** Runs one action at a time; errors are logged and reported in `report`. */
  const run = async (task: () => Promise<void>, report: (message: string) => void = setStatus) => {
    if (busy) {
      report('Still working on the last action. Try again in a moment.');
      return;
    }
    busy = true;
    refresh();
    try {
      store ??= await options.store;
      await task();
    } catch (error) {
      console.error('StickPhysics: Photo Booth action failed', error);
      report(
        error instanceof DOMException && error.name === 'QuotaExceededError'
          ? 'There is not enough storage space. Delete some snapshots, or clear the Photo Booth.'
          : error instanceof SnapshotStoreClosedError
            ? 'StickPhysics was updated in another tab. Reload this page to use the Photo Booth.'
            : 'Something went wrong. Try again.',
      );
    } finally {
      busy = false;
      refresh();
    }
  };

  const takeSnapshot = () =>
    run(
      async () => {
        const shot = await options.capture();
        const say = dialog.open ? setStatus : showToast;
        if (!shot) {
          say('Nothing to capture yet: there are no sticks in the view.');
          return;
        }
        const takenAt = Date.now();
        const id = snapshotId(takenAt);
        snapshots = await store!.add({
          id,
          takenAt,
          width: shot.width,
          height: shot.height,
          image: shot.image,
          thumbnail: shot.thumbnail,
        });
        changed = true;
        refresh();
        if (!snapshots.some((x) => x.id === id)) {
          // Older than all ten kept (the clock went back): it was dropped at once.
          say('The snapshot was not kept: the ten in the Photo Booth are all newer.');
          return;
        }
        say(
          `Snapshot saved to the Photo Booth (${snapshots.length} of ${PHOTO_BOOTH_LIMIT}).` +
            (snapshots.length === PHOTO_BOOTH_LIMIT
              ? ' The oldest goes when you take another.'
              : ''),
        );
      },
      (message) => (dialog.open ? setStatus : showToast)(message),
    );

  const download = () =>
    run(async () => {
      const chosen = snapshots.filter((s) => selected.has(s.id));
      if (chosen.length === 0) return;
      const { format, quality } = preferences;
      setStatus(chosen.length > 1 ? `Preparing ${chosen.length} images…` : 'Preparing the image…');
      const files: { name: string; blob: Blob }[] = [];
      let fellBack = false;
      for (const s of chosen) {
        const file = await exportImage(s, quality, format);
        fellBack ||= file.format !== format;
        files.push({ name: snapshotFileName(s.takenAt, quality, file.format), blob: file.blob });
      }
      if (files.length === 1) {
        saveFile(files[0]!.blob, files[0]!.name);
        setStatus(`Downloaded ${files[0]!.name}.`);
      } else {
        const names = uniqueNames(files.map((f) => f.name));
        const zip = createZip(
          await Promise.all(
            files.map(async (f, i) => ({
              name: names[i]!,
              data: new Uint8Array(await f.blob.arrayBuffer()),
            })),
          ),
        );
        const name = zipFileName(Date.now());
        saveFile(new Blob([zip as BlobPart], { type: 'application/zip' }), name);
        setStatus(`Downloaded ${files.length} images in ${name}.`);
      }
      if (fellBack) {
        ui.status.textContent +=
          ' This browser cannot save WebP images, so they were saved as PNG instead.';
      }
    });

  ui.take.addEventListener('click', () => void takeSnapshot());
  cameraButton.addEventListener('click', () => void takeSnapshot());
  boothButton.addEventListener('click', () => handle.open());
  ui.selectAll.addEventListener('click', () => {
    const all = selected.size < snapshots.length;
    selected.clear();
    if (all) for (const s of snapshots) selected.add(s.id);
    refresh();
  });
  ui.download.addEventListener('click', () => void download());
  ui.clear.addEventListener('click', () => {
    if (snapshots.length === 0 || busy) return;
    const n = snapshots.length;
    if (!confirm(`Delete all ${n} snapshot${n === 1 ? '' : 's'} in the Photo Booth?`)) return;
    void run(async () => {
      await store!.clear();
      snapshots = [];
      changed = true;
      selected.clear();
      refresh();
      setStatus('Cleared the Photo Booth.');
      ui.take.focus();
    });
  });
  const onChoice = () => {
    preferences = {
      format: ui.format.value as ImageFormat,
      quality: ui.quality.value as ImageQuality,
    };
    savePreferences(storage, preferences);
  };
  ui.format.addEventListener('change', onChoice);
  ui.quality.addEventListener('change', onChoice);

  /** Where focus goes back to when the dialog closes. */
  let returnFocus: HTMLElement | undefined;
  dialog.addEventListener('close', () => {
    const target = returnFocus?.isConnected ? returnFocus : boothButton;
    returnFocus = undefined;
    target.focus();
  });
  // A click whose press and release both land on the backdrop closes it (as in Help).
  let pressedOutside = false;
  dialog.addEventListener('pointerdown', (event) => {
    pressedOutside = event.target === dialog;
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog && pressedOutside) handle.close();
    pressedOutside = false;
  });
  dialog.addEventListener('keydown', (event) => {
    // The page's shortcuts must not act behind the dialog; Escape still cancels it (a default).
    event.stopPropagation();
    if (event.key === 'Tab') keepFocusInside(dialog, event);
  });

  const handle: PhotoBoothHandle = {
    open() {
      if (dialog.open) return;
      const active = document.activeElement;
      returnFocus =
        active instanceof HTMLElement && active !== document.body ? active : boothButton;
      setStatus('');
      showPreferences(preferences);
      dialog.showModal();
    },
    close() {
      if (dialog.open) dialog.close();
    },
    get isOpen() {
      return dialog.open;
    },
    takeSnapshot,
  };

  const showPreferences = (p: PhotoBoothPreferences) => {
    ui.format.value = p.format;
    ui.quality.value = p.quality;
  };

  // Load what is kept from earlier visits.
  void options.store
    .then(async (s) => {
      store = s;
      const kept = await s.list();
      if (changed) return; // an action already showed a newer list
      snapshots = kept;
      refresh();
    })
    .catch((error: unknown) => console.error('StickPhysics: Photo Booth failed to load', error));
  refresh();
  return handle;
}

/** `s` at `quality` in `format`; a browser that cannot encode the format gives PNG. */
async function exportImage(
  s: Snapshot,
  quality: ImageQuality,
  format: ImageFormat,
): Promise<{ blob: Blob; format: ImageFormat }> {
  const { width, height } = downscaleSize(s.width, s.height, IMAGE_QUALITIES[quality].longEdge);
  const info = IMAGE_FORMATS[format];
  let blob: Blob;
  if (format === 'png' && width === s.width && height === s.height) {
    blob = s.image;
  } else {
    const bitmap = await createImageBitmap(s.image);
    let canvas: HTMLCanvasElement;
    try {
      canvas = scaleImage(bitmap, width, height, info.transparent ? undefined : '#ffffff');
    } finally {
      bitmap.close();
    }
    try {
      blob = await canvasToBlob(canvas, info.mime, info.encoderQuality);
    } finally {
      releaseCanvas(canvas);
    }
  }
  const actual: ImageFormat = blob.type === info.mime ? format : 'png';
  if (quality !== 'print' || actual === 'webp') return { blob, format: actual };
  // Print: say 300 dpi, so documents place the image at its print size.
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const patched = actual === 'png' ? setPngDpi(bytes) : setJpegDpi(bytes);
  return { blob: new Blob([patched as BlobPart], { type: blob.type }), format: actual };
}

function saveFile(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  // The download has started from the link; give it a moment before releasing the data.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function buildDialog() {
  const dialog = element('dialog', { id: 'photo-booth', className: 'photo-booth-dialog' });
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'photo-booth-title');
  dialog.setAttribute('aria-describedby', 'photo-booth-intro');

  const close = element('button', { className: 'help-close', type: 'button', textContent: '×' });
  close.setAttribute('aria-label', 'Close Photo Booth');
  close.title = 'Close';
  close.addEventListener('click', () => dialog.close());

  const take = element('button', { type: 'button', textContent: 'Take snapshot' });
  const selectAll = element('button', { type: 'button', textContent: 'Select all' });
  const grid = element('ul', { id: 'photo-booth-grid', className: 'photo-booth-grid' });
  grid.setAttribute('aria-label', 'Snapshots, newest first');
  const empty = element('p', {
    className: 'hint photo-booth-empty',
    textContent: 'No snapshots yet. Take one with the camera button beside Help.',
  });

  const quality = select('photo-booth-quality', IMAGE_QUALITIES);
  const format = select('photo-booth-format', IMAGE_FORMATS);
  const download = element('button', {
    type: 'button',
    className: 'photo-booth-download',
    textContent: 'Download',
  });
  const clear = element('button', {
    type: 'button',
    className: 'photo-booth-clear',
    textContent: 'Clear Photo Booth',
  });
  const status = element('p', { id: 'photo-booth-status', className: 'hint' });
  status.setAttribute('role', 'status');
  const persistence = element('p', {
    className: 'hint',
    textContent:
      'This browser does not let the page keep snapshots, so they last until you leave the page.',
  });

  const body = element('div', { className: 'help-body photo-booth-body' }, [
    element('div', { className: 'help-header' }, [
      element('h2', { id: 'photo-booth-title', textContent: 'Photo Booth' }),
      close,
    ]),
    element('p', {
      id: 'photo-booth-intro',
      textContent:
        `Your last ${PHOTO_BOOTH_LIMIT} snapshots of the sticks, on a transparent background, ` +
        'kept in this browser. Select some to download them.',
    }),
    persistence,
    element('div', { className: 'button-row' }, [take, selectAll]),
    grid,
    empty,
    element('fieldset', { className: 'photo-booth-export' }, [
      element('legend', { textContent: 'Download' }),
      labelled('Size', quality),
      labelled('Format', format),
      element('div', { className: 'button-row' }, [download]),
    ]),
    status,
    element('div', { className: 'button-row photo-booth-footer' }, [clear]),
  ]);
  dialog.append(body);
  return {
    dialog,
    take,
    selectAll,
    grid,
    empty,
    quality,
    format,
    download,
    clear,
    status,
    persistence,
  };
}

function select(id: string, choices: Readonly<Record<string, { label: string }>>) {
  const el = element('select', { id });
  for (const [value, { label }] of Object.entries(choices)) {
    const option = element('option', { textContent: label });
    option.value = value;
    el.append(option);
  }
  return el;
}

function labelled(text: string, control: HTMLElement): HTMLLabelElement {
  return element('label', { className: 'photo-booth-choice' }, [
    document.createTextNode(text),
    control,
  ]);
}

function iconButton(className: string, label: string, path: string): HTMLButtonElement {
  const button = element('button', { type: 'button', className: `capture-tool ${className}` });
  button.setAttribute('aria-label', label);
  button.title = label;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const shape = document.createElementNS(SVG_NS, 'path');
  shape.setAttribute('d', path);
  svg.append(shape);
  button.append(svg);
  return button;
}

function keepFocusInside(dialog: HTMLDialogElement, event: KeyboardEvent): void {
  const focusable = [
    ...dialog.querySelectorAll<HTMLElement>('button, input, select, a[href], [tabindex]'),
  ].filter(
    (el) =>
      el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled && el.getClientRects().length > 0,
  );
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (!first || !last) return;
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Pick<HTMLElement, 'id' | 'className' | 'textContent'>> & { type?: string },
  children: readonly Node[] = [],
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props.id) el.id = props.id;
  if (props.className) el.className = props.className;
  if (props.textContent) el.textContent = props.textContent;
  if (props.type) el.setAttribute('type', props.type);
  el.append(...children);
  return el;
}
