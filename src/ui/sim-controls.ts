import { MAX_TIME_SCALE, MIN_TIME_SCALE, type ResetTarget } from '../sim/sim-controller';
import type { DebugOverlayHandle } from './debug-overlay';
import { SHORTCUT_KEYS, nextTimeScale, shortcutFor, type ShortcutAction } from './shortcuts';

/**
 * The "Simulation controls" panel in `index.html` (#11): play/pause, single-step, save state,
 * reset, the slow-motion slider, the debug-overlay toggle, and their keyboard shortcuts.
 * Everything stays disabled until {@link SimControlsHandle.attach} hands it a simulation.
 */

/** What the panel drives. `SimController` (`src/sim/sim-controller.ts`) fits. */
export interface PlaybackTarget {
  readonly playing: boolean;
  togglePlaying(): boolean;
  stepOnce(): boolean;
  saveState(): void;
  reset(): ResetTarget;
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
}

export function bindSimControls(options: SimControlsOptions): SimControlsHandle {
  const playButton = requireElement('#play-pause', HTMLButtonElement);
  const stepButton = requireElement('#step', HTMLButtonElement);
  const saveButton = requireElement('#save-state', HTMLButtonElement);
  const resetButton = requireElement('#reset-sim', HTMLButtonElement);
  const timeScaleInput = requireElement('#time-scale', HTMLInputElement);
  const timeScaleOutput = requireElement('#time-scale-value', HTMLOutputElement);
  const overlayToggle = requireElement('#show-overlay', HTMLInputElement);
  const announcer = requireElement('#sim-announcer', HTMLParagraphElement);
  const { overlay, onError } = options;

  timeScaleInput.min = String(MIN_TIME_SCALE);
  timeScaleInput.max = String(MAX_TIME_SCALE);
  playButton.setAttribute('aria-keyshortcuts', SHORTCUT_KEYS['toggle-play']);
  stepButton.setAttribute('aria-keyshortcuts', SHORTCUT_KEYS.step);
  saveButton.setAttribute('aria-keyshortcuts', SHORTCUT_KEYS.save);
  resetButton.setAttribute('aria-keyshortcuts', SHORTCUT_KEYS.reset);
  timeScaleInput.setAttribute(
    'aria-keyshortcuts',
    `${SHORTCUT_KEYS.slower} ${SHORTCUT_KEYS.faster}`,
  );
  overlayToggle.setAttribute('aria-keyshortcuts', SHORTCUT_KEYS['toggle-overlay']);

  let target: PlaybackTarget | undefined;
  const playbackControls = [playButton, stepButton, saveButton, resetButton, timeScaleInput];

  const announce = (message: string) => {
    announcer.textContent = message;
  };

  const run = (action: (t: PlaybackTarget) => void) => {
    if (!target) return;
    try {
      action(target);
    } catch (error) {
      onError(error);
    }
  };

  const showPlaying = () => {
    const playing = target?.playing ?? true;
    playButton.textContent = playing ? 'Pause' : 'Play';
    stepButton.disabled = !target || playing;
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
        showPlaying();
      }),
    step: () =>
      run((t) => {
        if (t.stepOnce()) announce(`Stepped to ${formatTime(t.time)}`);
      }),
    save: () =>
      run((t) => {
        t.saveState();
        announce(`Saved state at ${formatTime(t.time)}`);
      }),
    reset: () =>
      run((t) => {
        const restored = t.reset();
        announce(
          restored === 'saved'
            ? `Reset to saved state at ${formatTime(t.time)}`
            : 'Reset to initial state',
        );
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
  timeScaleInput.addEventListener('input', () => {
    const value = timeScaleInput.valueAsNumber;
    if (Number.isFinite(value)) setTimeScale(value);
  });
  overlayToggle.addEventListener('change', () => overlay.setVisible(overlayToggle.checked));
  overlay.setVisible(overlayToggle.checked);

  document.addEventListener('keydown', (event) => {
    // Holding a key repeats only Step (to scrub forward frame by frame).
    if (event.defaultPrevented || (event.repeat && event.key !== '.')) return;
    const action = shortcutFor(event);
    if (!action || !acceptsShortcut(event.target, event.key)) return;
    if (action !== 'toggle-overlay' && !target) return;
    event.preventDefault();
    actions[action]();
  });

  showPlaying();
  showTimeScale(MAX_TIME_SCALE);

  return {
    attach(next) {
      target = next;
      for (const control of playbackControls) control.disabled = false;
      showPlaying();
      showTimeScale(next.timeScale);
    },
    disable() {
      target = undefined;
      for (const control of playbackControls) control.disabled = true;
    },
  };
}

/**
 * Whether a key press on `target` may trigger a shortcut. Text fields and selects keep their
 * keys (typing "r" in the gravity field must not reset). On buttons, checkboxes and sliders,
 * Space and Enter keep their native meaning (activate/toggle), so Space is not handled twice.
 */
function acceptsShortcut(target: EventTarget | null, key: string): boolean {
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

const formatTime = (seconds: number): string => `${seconds.toFixed(3)} s`;

function requireElement<T extends Element>(selector: string, type: new () => T): T {
  const element = document.querySelector(selector);
  if (!(element instanceof type)) {
    throw new Error(`StickPhysics: ${selector} not found`);
  }
  return element;
}
