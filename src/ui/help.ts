import type { ScenePreset } from '../sim/scene-presets';
import {
  STARTING_POINTS,
  markWelcomeSeen,
  modeHint,
  pageStorage,
  shouldShowWelcome,
} from './first-visit';

/**
 * First-time help (#112): a welcome dialog with starting points and short how-tos, a Help button
 * that reopens it, and a hint under the Scene select saying what to do next in each scene.
 *
 * The dialog is a native `<dialog>` opened with `showModal()`, so the page behind is inert and
 * Escape cancels it. This module adds the rest: `aria-modal`, Tab kept inside, a click outside
 * closing it, focus back where it was, and keys pressed inside not reaching the page's keyboard
 * shortcuts. It builds all its markup itself (see `.help-*` in `style.css`).
 */
export interface HelpCallbacks {
  /** Show `preset`'s scene (a starting point was chosen). */
  choosePreset(preset: ScenePreset): void;
}

export interface HelpHandle {
  /** Opens the dialog. */
  open(): void;
  close(): void;
  readonly isOpen: boolean;
  /** Shows the hint for the scene now running. */
  setMode(preset: ScenePreset): void;
  /**
   * Shows a game's live status under the hint (the block tower, #176), announced to screen
   * readers as it changes; undefined hides it.
   */
  setStatus(text: string | undefined): void;
}

interface HowTo {
  readonly title: string;
  readonly paragraphs: readonly string[];
}

const INTRO =
  'A stick bomb is a set of popsicle sticks woven so that each one is bent against its ' +
  'neighbours and held there only by friction. Release one and the stored bending flings them ' +
  'all apart. Here you can bend sticks, build bombs and set them off, with simulated wood.';

const HOW_TOS: readonly HowTo[] = [
  {
    title: 'Press points',
    paragraphs: [
      'In Three-point bend, press points are the pins that hold the stick bent; the Press points list shows the force on each.',
      'Remove one to release that side: click it in the view, press its number key, or use its Remove button. Layout moves points or adds more. Reset simulation bends the stick again.',
    ],
  },
  {
    title: 'Building a bomb',
    paragraphs: [
      'Choose Stick bomb builder, then Add stick. Select a stick in the list, the view or the top view, and type its position, or drag it in the view: drag the stick to slide it, the dark arrow to lift it, the blue ring to turn it and the yellow arc to tilt it.',
      'Tick Weave crossing sticks over and under to bend each stick over and under the ones it crosses; the Crossings list swaps which stick is on top. Settle lets the sticks come to rest so the bomb holds before you trigger it.',
    ],
  },
  {
    title: 'Setting it off',
    paragraphs: [
      'Poke: turn on the Poke tool, then click a stick to push it away from you, or drag from a stick to push it that way. Poking where sticks cross sets a bomb off. In the block tower, a poke slides the block along its length: a click pushes it away from you (in from the end you click, when you face its side), a drag slides it the way you drag; Pull a block pokes a chosen block out with the keyboard.',
      'Lower friction: drag the Stick friction slider down until friction can no longer hold the bends.',
      'Slow motion on explosion slows time as soon as it goes off; the Time scale slider slows it any time. Replay last 10 s shows it again, and its slider scrubs through it.',
    ],
  },
  {
    title: 'Moving around',
    paragraphs: [
      'Drag the view to rotate it, right-drag to pan and scroll to zoom; on a touch screen, drag one finger to rotate, and pinch or drag two fingers to zoom and pan. Reset view brings it back. Pause, Step and Reset simulation are at the bottom, with keyboard shortcuts listed there.',
    ],
  },
];

export function createHelp(callbacks: HelpCallbacks): HelpHandle {
  const app = document.querySelector<HTMLElement>('#app');
  if (!app) throw new Error('StickPhysics: #app not found');

  const storage = pageStorage();
  const dialog = buildDialog();
  const helpButton = element('button', {
    id: 'help-button',
    className: 'help-button',
    type: 'button',
    textContent: '?',
  });
  helpButton.setAttribute('aria-label', 'Help');
  helpButton.setAttribute('aria-haspopup', 'dialog');
  helpButton.title = 'Help';
  helpButton.addEventListener('click', () => handle.open());
  app.append(helpButton, dialog);

  const hint = element('p', { id: 'scene-hint', className: 'hint scene-hint' });
  const status = element('p', { id: 'game-status', className: 'hint game-status' });
  // Always rendered, empty when there is no game, so the first status is announced too
  // (role="status" regions must exist before their text changes).
  status.setAttribute('role', 'status');
  document.querySelector('#scene-preset')?.closest('label')?.after(hint, status);

  /** Where focus goes back to when the dialog closes. */
  let returnFocus: HTMLElement | undefined;

  dialog.addEventListener('close', () => {
    markWelcomeSeen(storage);
    const target = returnFocus?.isConnected ? returnFocus : helpButton;
    returnFocus = undefined;
    target.focus();
  });

  // A click whose press and release both land on the backdrop (the dialog element itself, not its
  // content) closes it; a drag that starts inside and ends outside does not.
  let pressedOutside = false;
  dialog.addEventListener('pointerdown', (event) => {
    pressedOutside = event.target === dialog;
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog && pressedOutside) handle.close();
    pressedOutside = false;
  });

  dialog.addEventListener('keydown', (event) => {
    // The page's shortcuts (play, reset, remove a press point…) must not act behind the dialog.
    // Escape still cancels: that is the browser's default action, not a listener's.
    event.stopPropagation();
    if (event.key === 'Tab') keepFocusInside(event);
  });

  function keepFocusInside(event: KeyboardEvent): void {
    const focusable = [
      ...dialog.querySelectorAll<HTMLElement>('button, summary, a[href], [tabindex]'),
    ].filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0);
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

  const handle: HelpHandle = {
    open() {
      if (dialog.open) return;
      const active = document.activeElement;
      returnFocus = active instanceof HTMLElement && active !== document.body ? active : helpButton;
      dialog.showModal();
      dialog.querySelector<HTMLElement>('.help-body')?.scrollTo(0, 0);
    },
    close() {
      if (dialog.open) dialog.close();
    },
    get isOpen() {
      return dialog.open;
    },
    setMode(preset) {
      hint.textContent = modeHint(preset);
    },
    setStatus(text) {
      status.textContent = text ?? '';
    },
  };

  if (shouldShowWelcome(storage, location.hash)) handle.open();
  return handle;

  function buildDialog(): HTMLDialogElement {
    const d = element('dialog', { id: 'help-dialog', className: 'help-dialog' });
    d.setAttribute('aria-modal', 'true');
    d.setAttribute('aria-labelledby', 'help-title');
    d.setAttribute('aria-describedby', 'help-intro');

    const close = element('button', {
      className: 'help-close',
      type: 'button',
      textContent: '×',
    });
    close.setAttribute('aria-label', 'Close help');
    close.title = 'Close';
    close.addEventListener('click', () => handle.close());

    const header = element('div', { className: 'help-header' }, [
      element('h2', { id: 'help-title', textContent: 'Welcome to StickPhysics' }),
      close,
    ]);

    const starts = element(
      'ul',
      { className: 'help-starts' },
      STARTING_POINTS.map((point, i) => {
        const labelId = `help-start-${i}-label`;
        const descriptionId = `help-start-${i}-description`;
        const button = element('button', { type: 'button', className: 'help-start' }, [
          element('span', { id: labelId, className: 'help-start-label', textContent: point.label }),
          element('span', {
            id: descriptionId,
            className: 'help-start-description',
            textContent: point.description,
          }),
        ]);
        // The label alone names the button; the description describes it.
        button.setAttribute('aria-labelledby', labelId);
        button.setAttribute('aria-describedby', descriptionId);
        button.addEventListener('click', () => {
          handle.close();
          callbacks.choosePreset(point.preset);
        });
        return element('li', {}, [button]);
      }),
    );

    const howTos = HOW_TOS.map((howTo) =>
      element('details', { className: 'help-howto' }, [
        element('summary', { textContent: howTo.title }),
        ...howTo.paragraphs.map((text) => element('p', { textContent: text })),
      ]),
    );

    const done = element('button', {
      className: 'help-done',
      type: 'button',
      textContent: 'Start exploring',
    });
    done.addEventListener('click', () => handle.close());

    const body = element('div', { className: 'help-body' }, [
      header,
      element('p', { id: 'help-intro', textContent: INTRO }),
      element('h3', { textContent: 'Start with' }),
      starts,
      element('h3', { textContent: 'How to' }),
      ...howTos,
      element('p', {
        className: 'help-footer-note',
        textContent: 'Open this again any time with the ? button.',
      }),
      done,
    ]);
    d.append(body);
    return d;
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
