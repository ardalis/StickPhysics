/**
 * The quick bar (#111): on phones, the core actions without opening the panel drawer — Play/Pause,
 * slow motion, the poke tool, lowering friction, Reset and releasing a press point. It also shows
 * the block tower's game status (#180), which lives in the Scene panel inside the drawer.
 *
 * It owns no simulation state. Each button drives the panel control that already does the job (a
 * click on its button, a toggle of its checkbox, a new slider value with an `input` event), so the
 * panels' handlers, announcements and keyboard shortcuts stay the one place each action lives. It
 * reads the panels' controls back to show their state: their text, whether they apply and whether
 * a toggle is on.
 */

/** The time scale the slow motion button switches to, and back to full speed from. */
export const QUICK_SLOW_MOTION_SCALE = 0.25;

/** Slow motion on (anything under full speed) goes back to 1×; full speed goes to slow motion. */
export function nextSlowMotionScale(current: number, max = 1): number {
  return isSlowMotion(current, max) ? max : QUICK_SLOW_MOTION_SCALE;
}

export function isSlowMotion(timeScale: number, max = 1): boolean {
  return timeScale < max - 1e-9;
}

/** Each Lower μ press halves the friction, down to the slider's minimum. */
export function lowerFriction(current: number, min: number): number {
  return Math.max(min, current / 2);
}

export interface QuickBarHandle {
  /** Reads the panel controls again (after a change that fires no event, such as a new scene). */
  refresh(): void;
}

export function bindQuickBar(): QuickBarHandle {
  const play = requireElement('#quick-play', HTMLButtonElement);
  const slow = requireElement('#quick-slow', HTMLButtonElement);
  const poke = requireElement('#quick-poke', HTMLButtonElement);
  const friction = requireElement('#quick-friction', HTMLButtonElement);
  const reset = requireElement('#quick-reset', HTMLButtonElement);
  const release = requireElement('#quick-release', HTMLButtonElement);
  const quickStatus = requireElement('#quick-status', HTMLParagraphElement);
  const quickGameStatus = requireElement('#quick-game-status', HTMLParagraphElement);
  const quickAnnouncer = requireElement('#quick-announcer', HTMLParagraphElement);

  const playSource = requireElement('#play-pause', HTMLButtonElement);
  const resetSource = requireElement('#reset-sim', HTMLButtonElement);
  const timeScale = requireElement('#time-scale', HTMLInputElement);
  const timeScaleValue = requireElement('#time-scale-value', HTMLOutputElement);
  const pokeTool = requireElement('#poke-tool', HTMLInputElement);
  const frictionInput = requireElement('#friction', HTMLInputElement);
  const pressSection = requireElement('#press-points', HTMLElement);
  const pressList = requireElement('#press-point-list', HTMLUListElement);
  const status = requireElement('#status', HTMLParagraphElement);
  // Created by `createHelp` under the Scene select; bind the quick bar after it.
  const gameStatus = document.querySelector<HTMLElement>('#game-status');

  /** The Remove button of the first press point still in place, if it can be pressed now. */
  const nextRelease = (): HTMLButtonElement | undefined =>
    [...pressList.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true',
    );

  const setText = (element: HTMLElement, text: string) => {
    if (element.textContent !== text) element.textContent = text;
  };

  const refresh = () => {
    setText(play, playSource.textContent?.trim() || 'Pause');
    play.disabled = playSource.disabled;

    const max = Number(timeScale.max) || 1;
    slow.disabled = timeScale.disabled;
    slow.setAttribute('aria-pressed', String(isSlowMotion(timeScale.valueAsNumber, max)));

    poke.disabled = pokeTool.disabled;
    poke.setAttribute('aria-pressed', String(pokeTool.checked));

    friction.disabled =
      frictionInput.disabled || frictionInput.valueAsNumber <= Number(frictionInput.min);

    reset.disabled = resetSource.disabled;

    const next = nextRelease();
    release.hidden = pressSection.hidden || pressList.childElementCount === 0;
    release.disabled = !next;
    const label = next?.getAttribute('aria-label')?.replace(/^Remove /, 'Release ');
    if (label) release.setAttribute('aria-label', label);
    else release.removeAttribute('aria-label');

    // Loading and failure messages live in the settings panel, which is shut away on a phone.
    const message = status.hidden ? '' : (status.textContent?.trim() ?? '');
    setText(quickStatus, message);
    quickStatus.hidden = message === '';

    // The block tower's status (#180): empty, and so hidden, outside the game. Shown only, as
    // `#quick-status` is: `#game-status` (or the relay below) is the one region that announces it.
    const game = gameStatus?.textContent?.trim() ?? '';
    setText(quickGameStatus, game);
    quickGameStatus.hidden = game === '';
  };

  play.addEventListener('click', () => {
    playSource.click();
    refresh();
  });
  reset.addEventListener('click', () => {
    resetSource.click();
    refresh();
  });
  slow.addEventListener('click', () => {
    const max = Number(timeScale.max) || 1;
    timeScale.value = String(nextSlowMotionScale(timeScale.valueAsNumber, max));
    timeScale.dispatchEvent(new Event('input', { bubbles: true }));
    refresh();
  });
  poke.addEventListener('click', () => {
    pokeTool.click(); // toggles it and fires `change`, as a tap on the checkbox would
    refresh();
  });
  friction.addEventListener('click', () => {
    const min = Number(frictionInput.min);
    frictionInput.value = String(lowerFriction(frictionInput.valueAsNumber, min));
    frictionInput.dispatchEvent(new Event('input', { bubbles: true }));
    refresh();
  });
  release.addEventListener('click', () => {
    nextRelease()?.click();
    refresh();
  });

  // The panels' live regions are not rendered while their panel is shut away (the drawer is closed,
  // or shows another panel), so screen readers would not hear them. Repeat what they say here then.
  const liveRegions = [
    '#status',
    '#sim-announcer',
    '#trigger-status',
    '#stick-status',
    '#game-status',
  ].flatMap((id) => document.querySelector<HTMLElement>(id) ?? []);
  const relay = new MutationObserver((records) => {
    for (const record of records) {
      const region = liveRegions.find((r) => r === record.target || r.contains(record.target));
      if (!region || isRendered(region)) continue;
      const text = region.textContent?.trim() ?? '';
      if (text) quickAnnouncer.textContent = text;
    }
  });
  for (const region of liveRegions) {
    relay.observe(region, { childList: true, characterData: true, subtree: true });
  }

  // The panel controls also change without events (a new scene, a keyboard shortcut, a replay):
  // watch the attributes and text the quick bar shows. A few changes touch only DOM properties
  // (a slider's value, a checkbox's `checked`); `main.ts` calls `refresh` with each panel refresh.
  const observer = new MutationObserver(refresh);
  for (const element of [playSource, resetSource, timeScale, pokeTool, frictionInput]) {
    observer.observe(element, { attributes: true, attributeFilter: ['disabled'] });
  }
  observer.observe(playSource, { childList: true, characterData: true, subtree: true });
  observer.observe(timeScaleValue, { childList: true, characterData: true, subtree: true });
  observer.observe(pressSection, { attributes: true, attributeFilter: ['hidden'] });
  observer.observe(pressList, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['disabled', 'aria-disabled'],
  });
  observer.observe(status, {
    attributes: true,
    attributeFilter: ['hidden'],
    childList: true,
    characterData: true,
    subtree: true,
  });
  if (gameStatus) {
    observer.observe(gameStatus, { childList: true, characterData: true, subtree: true });
  }
  for (const element of [pokeTool, frictionInput, timeScale]) {
    element.addEventListener('change', refresh);
    element.addEventListener('input', refresh);
  }

  refresh();
  return { refresh };
}

/** Whether `element` is rendered (no `display: none` on it or an ancestor). */
function isRendered(element: HTMLElement): boolean {
  return typeof element.checkVisibility === 'function'
    ? element.checkVisibility()
    : element.getClientRects().length > 0;
}

function requireElement<T extends Element>(selector: string, type: new () => T): T {
  const element = document.querySelector(selector);
  if (!(element instanceof type)) {
    throw new Error(`StickPhysics: ${selector} not found`);
  }
  return element;
}
