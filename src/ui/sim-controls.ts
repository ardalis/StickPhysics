import { MAX_TIME_SCALE, MIN_TIME_SCALE, type ResetTarget } from '../sim/sim-controller';
import type { DebugOverlayHandle } from './debug-overlay';
import { SHORTCUT_KEYS, nextTimeScale, shortcutFor, type ShortcutAction } from './shortcuts';

/**
 * The "Simulation controls" panel in `index.html` (#11): play/pause, single-step, save state,
 * reset, clear the saved state, the slow-motion slider, the debug-overlay toggle, and keyboard
 * shortcuts (which can be turned off, WCAG 2.1.4). Everything stays disabled until
 * {@link SimControlsHandle.attach} hands it a simulation.
 */

/** What the panel drives. `SimController` (`src/sim/sim-controller.ts`) fits. */
export interface PlaybackTarget {
  readonly playing: boolean;
  togglePlaying(): boolean;
  stepOnce(): boolean;
  saveState(): void;
  reset(): ResetTarget;
  clearSavedState(): void;
  /** Sim time of the state Reset returns to when one was saved, s. */
  readonly savedTime: number | undefined;
  timeScale: number;
  readonly time: number;
}

export interface SimControlsOptions {
  readonly overlay: DebugOverlayHandle;
  /** Called if a control's action throws (e.g. the physics engine failed). */
  readonly onError: (error: unknown) => void;
}

export interface SimControlsHandle {
  /** Enables the controls for `target`. */
  attach(target: PlaybackTarget): void;
  /** Disables the playback controls (e.g. after a physics failure). The overlay toggle stays. */
  disable(): void;
  /** Whether the user has keyboard shortcuts on; other panels' shortcuts follow it (#10). */
  readonly shortcutsEnabled: boolean;
  /**
   * Re-reads play state, the saved state and the time scale after another panel changed them
   * (#12's Settle, #15's slow motion on explosion).
   */
  refresh(): void;
}

/** Remembers whether the user turned keyboard shortcuts off (per browser). */
const SHORTCUTS_STORAGE_KEY = 'stickphysics.shortcuts';
/** Step announcements wait this long, so holding "." does not flood a screen reader. */
const STEP_ANNOUNCE_DELAY_MS = 300;

export function bindSimControls(options: SimControlsOptions): SimControlsHandle {
  const playButton = requireElement('#play-pause', HTMLButtonElement);
  const stepButton = requireElement('#step', HTMLButtonElement);
  const saveButton = requireElement('#save-state', HTMLButtonElement);
  const resetButton = requireElement('#reset-sim', HTMLButtonElement);
  const clearSaveButton = requireElement('#clear-save', HTMLButtonElement);
  const resetTarget = requireElement('#reset-target', HTMLParagraphElement);
  const timeScaleInput = requireElement('#time-scale', HTMLInputElement);
  const timeScaleOutput = requireElement('#time-scale-value', HTMLOutputElement);
  const overlayToggle = requireElement('#show-overlay', HTMLInputElement);
  const shortcutsToggle = requireElement('#shortcuts-enabled', HTMLInputElement);
  const announcer = requireElement('#sim-announcer', HTMLParagraphElement);
  const { overlay, onError } = options;

  timeScaleInput.min = String(MIN_TIME_SCALE);
  timeScaleInput.max = String(MAX_TIME_SCALE);
  const shortcutTargets: [HTMLElement, string][] = [
    [playButton, SHORTCUT_KEYS['toggle-play']],
    [stepButton, SHORTCUT_KEYS.step],
    [saveButton, SHORTCUT_KEYS.save],
    [resetButton, SHORTCUT_KEYS.reset],
    [timeScaleInput, `${SHORTCUT_KEYS.slower} ${SHORTCUT_KEYS.faster}`],
    [overlayToggle, SHORTCUT_KEYS['toggle-overlay']],
  ];
  const showShortcuts = (enabled: boolean) => {
    for (const [element, keys] of shortcutTargets) {
      if (enabled) element.setAttribute('aria-keyshortcuts', keys);
      else element.removeAttribute('aria-keyshortcuts');
    }
  };
  shortcutsToggle.checked = readStoredShortcutsEnabled();
  showShortcuts(shortcutsToggle.checked);

  let target: PlaybackTarget | undefined;
  const playbackControls = [
    playButton,
    stepButton,
    saveButton,
    resetButton,
    clearSaveButton,
    timeScaleInput,
  ];

  let announceTimer: ReturnType<typeof setTimeout> | undefined;
  const announce = (message: string, delayMs = 0) => {
    clearTimeout(announceTimer);
    if (delayMs === 0) announcer.textContent = message;
    else announceTimer = setTimeout(() => (announcer.textContent = message), delayMs);
  };

  const run = (action: (t: PlaybackTarget) => void) => {
    if (!target) return;
    try {
      action(target);
    } catch (error) {
      onError(error);
    }
  };

  // Step and Clear use aria-disabled rather than `disabled` while they do not apply, so a
  // focused button keeps focus when e.g. Play is pressed with the keyboard shortcut.
  const setApplicable = (button: HTMLButtonElement, applicable: boolean) =>
    button.setAttribute('aria-disabled', String(!applicable));

  const showState = () => {
    const playing = target?.playing ?? true;
    playButton.textContent = playing ? 'Pause' : 'Play';
    setApplicable(stepButton, !!target && !playing);
    const savedTime = target?.savedTime;
    setApplicable(clearSaveButton, savedTime !== undefined);
    resetTarget.textContent =
      savedTime === undefined
        ? 'Reset returns to the start.'
        : `Reset returns to the state saved at ${formatTime(savedTime)}.`;
  };

  const showTimeScale = (value: number) => {
    const text = `${value.toFixed(2)}×`;
    timeScaleInput.value = String(value);
    timeScaleInput.setAttribute('aria-valuetext', `${text} speed`);
    timeScaleOutput.textContent = text;
  };

  const setTimeScale = (value: number) =>
    run((t) => {
      t.timeScale = value;
      showTimeScale(t.timeScale);
    });

  const actions: Record<ShortcutAction, () => void> = {
    'toggle-play': () =>
      run((t) => {
        announce(t.togglePlaying() ? 'Playing' : `Paused at ${formatTime(t.time)}`);
        showState();
      }),
    step: () =>
      run((t) => {
        if (t.stepOnce()) announce(`Stepped to ${formatTime(t.time)}`, STEP_ANNOUNCE_DELAY_MS);
      }),
    save: () =>
      run((t) => {
        t.saveState();
        announce(`Saved state at ${formatTime(t.time)}`);
        showState();
      }),
    reset: () =>
      run((t) => {
        const restored = t.reset();
        announce(
          restored === 'saved'
            ? `Reset to saved state at ${formatTime(t.time)}`
            : 'Reset to the start',
        );
        showState(); // a save that no longer fits the scene is dropped by reset
      }),
    slower: () => run((t) => setTimeScale(nextTimeScale(t.timeScale, -1))),
    faster: () => run((t) => setTimeScale(nextTimeScale(t.timeScale, 1))),
    'toggle-overlay': () => {
      overlayToggle.checked = !overlayToggle.checked;
      overlay.setVisible(overlayToggle.checked);
    },
  };

  playButton.addEventListener('click', actions['toggle-play']);
  stepButton.addEventListener('click', actions.step);
  saveButton.addEventListener('click', actions.save);
  resetButton.addEventListener('click', actions.reset);
  clearSaveButton.addEventListener('click', () =>
    run((t) => {
      if (t.savedTime === undefined) return;
      t.clearSavedState();
      announce('Saved state cleared; Reset returns to the start');
      showState();
    }),
  );
  timeScaleInput.addEventListener('input', () => {
    const value = timeScaleInput.valueAsNumber;
    if (Number.isFinite(value)) setTimeScale(value);
  });
  overlayToggle.addEventListener('change', () => overlay.setVisible(overlayToggle.checked));
  overlay.setVisible(overlayToggle.checked);
  shortcutsToggle.addEventListener('change', () => {
    showShortcuts(shortcutsToggle.checked);
    storeShortcutsEnabled(shortcutsToggle.checked);
  });

  document.addEventListener('keydown', (event) => {
    if (!shortcutsToggle.checked) return;
    // Holding a key repeats only Step (to scrub forward frame by frame).
    if (event.defaultPrevented || (event.repeat && event.key !== '.')) return;
    const action = shortcutFor(event);
    if (!action || !acceptsShortcut(event.target, event.key)) return;
    if (action !== 'toggle-overlay' && !target) return;
    event.preventDefault();
    actions[action]();
  });

  showState();
  showTimeScale(MAX_TIME_SCALE);

  return {
    attach(next) {
      target = next;
      for (const control of playbackControls) control.disabled = false;
      showState();
      showTimeScale(next.timeScale);
    },
    disable() {
      target = undefined;
      for (const control of playbackControls) control.disabled = true;
    },
    get shortcutsEnabled() {
      return shortcutsToggle.checked;
    },
    refresh() {
      showState();
      if (target) showTimeScale(target.timeScale);
    },
  };
}

/**
 * Whether a key press on `target` may trigger a shortcut. Text fields and selects keep their
 * keys (typing "r" in the gravity field must not reset). On buttons, checkboxes and sliders,
 * Space keeps its native meaning (activate/toggle), so it is not handled twice.
 */
export function acceptsShortcut(target: EventTarget | null, key: string): boolean {
  if (!(target instanceof HTMLElement)) return true;
  if (target.isContentEditable) return false;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return false;
  if (target instanceof HTMLInputElement) {
    if (!['range', 'checkbox', 'radio', 'button'].includes(target.type)) return false;
    return key !== ' ';
  }
  if (target instanceof HTMLButtonElement || target.getAttribute('role') === 'button') {
    return key !== ' ';
  }
  return true;
}

function readStoredShortcutsEnabled(): boolean {
  try {
    return localStorage.getItem(SHORTCUTS_STORAGE_KEY) !== 'off';
  } catch {
    return true; // storage blocked: shortcuts on, as by default
  }
}

function storeShortcutsEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(SHORTCUTS_STORAGE_KEY, enabled ? 'on' : 'off');
  } catch {
    // Storage blocked (private mode, policy): the choice lasts until reload.
  }
}

const formatTime = (seconds: number): string => `${seconds.toFixed(3)} s`;

function requireElement<T extends Element>(selector: string, type: new () => T): T {
  const element = document.querySelector(selector);
  if (!(element instanceof type)) {
    throw new Error(`StickPhysics: ${selector} not found`);
  }
  return element;
}
