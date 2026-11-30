import type { ReplayState } from '../app/replay';
import type { RemoteReplay } from '../app/sim-client';
import type { ReplayTestHook } from '../test-hook';
import { acceptsShortcut } from './sim-controls';

/**
 * The replay controls in the "Simulation controls" panel (#29): "Replay last N s" / "Exit
 * replay", play/pause the replay, a scrubber, "Record for replay", and the "Replay" badge over
 * the view that shows replay mode. Escape also exits. Replay speed is the time-scale slider.
 * Everything stays disabled until {@link ReplayControlsHandle.attach} hands it a session. The
 * session itself runs in the physics worker with the scene (ADR 006); this drives its mirror.
 */

export interface ReplayControlsOptions {
  /** Replay paused or resumed the live simulation: the playback panel must re-read it. */
  readonly playbackChanged: () => void;
  readonly onError: (error: unknown) => void;
  /** "Record for replay" changed: every scene's recorder follows it. */
  readonly setRecording: (on: boolean) => void;
}

export interface ReplayControlsHandle {
  /** Drives `session` (a new scene's), or nothing. */
  attach(session: RemoteReplay | undefined): void;
  disable(): void;
  /** Once per display frame: whether Replay applies can change as the recording fills. */
  update(): void;
  /** Whether "Record for replay" is checked; a new scene's recorder starts that way. */
  readonly recording: boolean;
  readonly hook: ReplayTestHook;
}

/** Scrubber granularity, s: one physics frame, so arrow keys step frame by frame. */
const SCRUB_STEP_SECONDS = 1 / 240;

export function bindReplayControls(options: ReplayControlsOptions): ReplayControlsHandle {
  const toggle = requireElement('#replay-toggle', HTMLButtonElement);
  const playButton = requireElement('#replay-play', HTMLButtonElement);
  const scrubRow = requireElement('#replay-scrub-row', HTMLDivElement);
  const scrubber = requireElement('#replay-scrubber', HTMLInputElement);
  const timeOutput = requireElement('#replay-time', HTMLOutputElement);
  const record = requireElement('#replay-record', HTMLInputElement);
  const badge = requireElement('#replay-badge', HTMLElement);
  const announcer = requireElement('#replay-announcer', HTMLParagraphElement);
  const app = document.querySelector('#app') ?? document.body;

  let session: RemoteReplay | undefined;
  let stopListening: (() => void) | undefined;
  let applicable = false;

  const run = (action: (s: RemoteReplay) => void) => {
    if (!session) return;
    try {
      action(session);
    } catch (error) {
      options.onError(error);
    }
  };

  const showApplicable = () => {
    const can = !!session && (session.active || session.canReplay);
    if (can === applicable && toggle.getAttribute('aria-disabled') !== null) return;
    applicable = can;
    // aria-disabled, not disabled: a focused button keeps focus as the recording fills or clears.
    toggle.setAttribute('aria-disabled', String(!can));
  };

  const show = (state: ReplayState | undefined) => {
    const active = state?.active ?? false;
    const seconds = session?.seconds;
    // The label says what the button does; no aria-pressed on top of a changing label.
    toggle.textContent = active
      ? 'Exit replay'
      : seconds === undefined
        ? 'Replay'
        : `Replay last ${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)} s`;
    // Hiding a focused control would drop focus to the page: keep it on the toggle.
    const focused = document.activeElement;
    if (!active && (focused === playButton || scrubRow.contains(focused))) toggle.focus();
    playButton.hidden = !active;
    scrubRow.hidden = !active;
    badge.hidden = !active;
    app.classList.toggle('replaying', active);
    showApplicable();
    if (!state || !active) return;
    playButton.textContent = state.playing ? 'Pause replay' : 'Play replay';
    const duration = Math.max(state.endTime - state.startTime, 0);
    const shown = state.time - state.startTime;
    scrubber.max = String(duration);
    scrubber.value = String(shown);
    // Not every frame while it plays: a screen reader on the slider would read it constantly.
    if (!state.playing) {
      scrubber.setAttribute('aria-valuetext', `${shown.toFixed(3)} s of ${duration.toFixed(3)} s`);
    }
    timeOutput.textContent = `${shown.toFixed(2)} s`;
    badge.textContent = `Replay · ${shown.toFixed(2)} / ${duration.toFixed(2)} s`;
  };

  const announce = (message: string) => (announcer.textContent = message);

  const onChange = (state: ReplayState, reason?: string) => {
    show(state);
    if (state.active || reason === undefined) return;
    options.playbackChanged();
    if (reason === 'user') announce('Replay ended; showing the live simulation');
    else if (reason !== 'scene-changed') {
      announce('Replay ended: the live simulation changed; showing it');
    }
  };

  toggle.addEventListener('click', () =>
    run((s) => {
      if (s.active) {
        s.exit();
        return;
      }
      if (!s.enter()) {
        announce('Nothing recorded to replay yet');
        return;
      }
      options.playbackChanged();
      const seconds = (s.state.endTime - s.state.startTime).toFixed(1);
      announce(
        `Replaying the last ${seconds} s. The live simulation is paused; ` +
          'Escape or Exit replay returns to it.',
      );
    }),
  );
  playButton.addEventListener('click', () =>
    run((s) => {
      announce(s.togglePlaying() ? 'Replay playing' : 'Replay paused');
    }),
  );
  scrubber.step = String(SCRUB_STEP_SECONDS);
  scrubber.min = '0';
  scrubber.addEventListener('input', () =>
    run((s) => {
      const value = scrubber.valueAsNumber;
      if (Number.isFinite(value)) s.seek(s.state.startTime + value);
    }),
  );
  record.addEventListener('change', () => run(() => options.setRecording(record.checked)));
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || !session?.active) return;
    // Text fields keep their Escape (e.g. to clear a search field).
    if (!acceptsShortcut(event.target, event.key)) return;
    event.preventDefault();
    run((s) => s.exit());
  });

  const setEnabled = (on: boolean) => {
    toggle.disabled = !on;
    playButton.disabled = !on;
    scrubber.disabled = !on;
    record.disabled = !on;
  };
  setEnabled(false);
  show(undefined);

  return {
    attach(next) {
      stopListening?.();
      session = next;
      stopListening = next?.onChange(onChange);
      setEnabled(!!next);
      show(next?.state);
    },
    disable() {
      // The simulation stopped: nothing replays any more (the views show the last state).
      stopListening?.();
      stopListening = undefined;
      session = undefined;
      setEnabled(false);
      show(undefined);
    },
    update() {
      showApplicable();
    },
    get recording() {
      return record.checked;
    },
    hook: {
      get active() {
        return session?.active ?? false;
      },
      get playing() {
        return session?.state.playing ?? false;
      },
      get time() {
        return session?.state.time;
      },
      get startTime() {
        return session?.state.startTime;
      },
      get endTime() {
        return session?.state.endTime;
      },
      get samples() {
        return session?.samples ?? 0;
      },
      get bytes() {
        return session?.bytes ?? 0;
      },
      replayedPosition(stick, segment) {
        return session?.replayedPosition(stick, segment);
      },
    },
  };
}

function requireElement<T extends Element>(selector: string, type: new () => T): T {
  const element = document.querySelector(selector);
  if (!(element instanceof type)) {
    throw new Error(`StickPhysics: ${selector} not found`);
  }
  return element;
}
