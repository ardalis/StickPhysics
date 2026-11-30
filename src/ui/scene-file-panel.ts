import { decodeShareHash, encodeShareHash } from '../app/share-link';
import {
  MAX_SCENE_FILE_CHARS,
  parseSceneFile,
  serializeSceneFile,
  type SceneConfiguration,
} from '../sim/scene-file';

/**
 * The "Save and share" section of the settings panel (#16): export the configuration as a JSON
 * file, import one, and copy a share link. Loading a shared link happens at startup and on
 * `hashchange` (`main.ts` calls {@link SceneFilePanelHandle.loadHash}).
 *
 * Files and links are untrusted: everything goes through `parseSceneFile` before
 * `options.apply`, which applies a configuration completely or not at all. Problems are shown as
 * a short list in an assertive live region; success goes to a polite status line. Disabled until physics loads.
 */
export interface SceneFilePanelOptions {
  /** The configuration on screen now. */
  current(): SceneConfiguration;
  /** Applies a validated configuration; returns an error message if it could not be built. */
  apply(configuration: SceneConfiguration): string | undefined;
}

export interface SceneFilePanelHandle {
  enable(): void;
  disable(): void;
  /** Loads the scene in a share hash (`location.hash`). */
  loadHash(hash: string): Promise<void>;
  /**
   * The simulation refused to build the configuration just loaded (#128), after it was reported
   * as loaded; `main.ts` has put everything back. Says so.
   */
  loadRefused(message: string): void;
}

export const EXPORT_FILE_NAME = 'stick-physics-scene.json';
/**
 * Largest file read, bytes. UTF-8 takes at most 3 bytes per UTF-16 character, so every file the
 * parser could accept fits; anything larger is refused before it is read.
 */
const MAX_FILE_BYTES = MAX_SCENE_FILE_CHARS * 3;

export function bindSceneFilePanel(options: SceneFilePanelOptions): SceneFilePanelHandle {
  const exportButton = requireElement('#scene-export', HTMLButtonElement);
  const importButton = requireElement('#scene-import', HTMLButtonElement);
  const fileInput = requireElement('#scene-import-file', HTMLInputElement);
  const shareButton = requireElement('#scene-share', HTMLButtonElement);
  const shareRow = requireElement('#scene-share-row', HTMLElement);
  const shareUrl = requireElement('#scene-share-url', HTMLInputElement);
  const status = requireElement('#scene-file-status', HTMLParagraphElement);
  const errorBox = requireElement('#scene-file-error', HTMLElement);
  const buttons = [exportButton, importButton, shareButton];

  let enabled = false;
  /**
   * An import, share or link load is in progress. The buttons ignore clicks meanwhile
   * (`aria-disabled`, so the focused one keeps focus) and share links wait their turn.
   */
  let busy = false;
  let queue: Promise<void> = Promise.resolve();

  const report = (message: string) => {
    errorBox.replaceChildren();
    status.textContent = message;
  };

  const reportErrors = (summary: string, problems: readonly string[]) => {
    status.textContent = '';
    const heading = document.createElement('p');
    heading.textContent = summary;
    const list = document.createElement('ul');
    for (const problem of problems) {
      const item = document.createElement('li');
      item.textContent = problem; // untrusted text: never innerHTML
      list.append(item);
    }
    // An assertive live region that stays in the page (empty when there is no error), so
    // screen readers announce what is added to it. Not role="alert": an empty alert would still
    // count as one of the page's alerts.
    errorBox.replaceChildren(heading, ...(problems.length > 0 ? [list] : []));
  };

  /** Parses and applies `text`; returns whether it loaded. */
  const load = (text: string, failure: string, success: string): boolean => {
    const result = parseSceneFile(text);
    if (!result.ok) {
      reportErrors(failure, result.errors);
      return false;
    }
    const error = options.apply(result.configuration);
    if (error !== undefined) {
      reportErrors(`${failure} The scene could not be built; nothing was changed.`, [error]);
      return false;
    }
    report(success);
    return true;
  };

  /** Runs `task` after any task already running; one at a time. */
  const enqueue = (task: () => Promise<void>): Promise<void> => {
    const run = async () => {
      busy = true;
      refresh();
      try {
        await task();
      } catch (error) {
        console.error('StickPhysics: save and share failed', error);
        reportErrors('Something went wrong. Try again.', []);
      } finally {
        busy = false;
        refresh();
      }
    };
    queue = queue.then(run);
    return queue;
  };
  /** A button's task: ignored while another task runs or the panel is disabled. */
  const fromButton = (task: () => Promise<void>) => {
    if (!busy && enabled) void enqueue(task);
  };

  const refresh = () => {
    for (const button of buttons) {
      button.disabled = !enabled;
      button.setAttribute('aria-disabled', String(busy));
    }
  };

  exportButton.addEventListener('click', () => {
    if (busy) return;
    const json = serializeSceneFile(options.current());
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = EXPORT_FILE_NAME;
    link.click();
    // The download has started from the link; give it a moment before releasing the data.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    report(`Exported the scene as ${EXPORT_FILE_NAME}.`);
  });

  importButton.addEventListener('click', () => {
    if (!busy) fileInput.click();
  });

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    // Cleared so choosing the same file again fires `change` again.
    fileInput.value = '';
    if (!file) return;
    fromButton(async () => {
      const failure = `${file.name} could not be loaded.`;
      if (file.size > MAX_FILE_BYTES) {
        reportErrors(failure, [
          `The file is too large (${Math.ceil(file.size / 1024)} kB) to be a StickPhysics scene.`,
        ]);
        return;
      }
      load(await file.text(), failure, `Loaded ${file.name}.`);
    });
  });

  shareButton.addEventListener('click', () =>
    fromButton(async () => {
      const encoded = await encodeShareHash(
        serializeSceneFile(options.current(), { compact: true }),
      );
      if (!encoded.ok) {
        shareRow.hidden = true;
        reportErrors('No link was made.', [encoded.error]);
        return;
      }
      const url = new URL(location.href);
      url.hash = encoded.hash;
      shareUrl.value = url.href;
      shareRow.hidden = false;
      let copied = false;
      try {
        await navigator.clipboard.writeText(url.href);
        copied = true;
      } catch {
        // No clipboard permission (or no clipboard API): the field below holds the link.
      }
      shareUrl.select();
      report(
        copied
          ? 'Share link copied. Anyone who opens it sees this scene.'
          : 'Copy the share link below. Anyone who opens it sees this scene.',
      );
    }),
  );

  return {
    enable() {
      enabled = true;
      refresh();
    },
    disable() {
      enabled = false;
      refresh();
    },
    loadRefused(message) {
      reportErrors('The loaded scene could not be built; nothing was changed.', [message]);
    },
    loadHash(hash) {
      // After a fatal error the panel is disabled, and a link must not rebuild the scene.
      if (!enabled) return Promise.resolve();
      return enqueue(async () => {
        const failure = 'The shared scene could not be loaded.';
        const decoded = await decodeShareHash(hash);
        if (!decoded.ok) {
          reportErrors(failure, [decoded.error]);
          return;
        }
        load(decoded.text, failure, 'Loaded the shared scene.');
      });
    },
  };
}

function requireElement<T extends Element>(
  selector: string,
  type: abstract new (...args: never[]) => T,
): T {
  const element = document.querySelector(selector);
  if (!(element instanceof type)) {
    throw new Error(`StickPhysics: ${selector} not found`);
  }
  return element;
}
