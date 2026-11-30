import type { PressPointState } from '../sim/press-points';
import {
  DEFAULT_PRESET,
  SCENE_PRESETS,
  isScenePreset,
  type ScenePreset,
} from '../sim/scene-presets';
import { isBombPreset, type BombPreset } from '../sim/bomb-presets';
import { acceptsShortcut } from './sim-controls';

/**
 * The scene part of the settings panel in `index.html` (#10): which preset scene to show, and
 * the list of press points with their forces and a Remove button each. Number keys 1–9 remove
 * press points too, while the user has keyboard shortcuts on (#11's toggle, WCAG 2.1.4).
 *
 * Resetting is #11's "Reset simulation": it restores a Jolt snapshot, and the press points
 * follow the restored world (`PressPoints.syncFromWorld`).
 *
 * For a stick bomb preset (#14) it shows an "Edit in builder" button, which loads the bomb's
 * woven description into the builder.
 *
 * It imports only `sim/scene-presets`, `sim/bomb-presets` (no Jolt) and types from `sim`, so it
 * stays out of the lazy-loaded Jolt chunk.
 */
export interface SceneControlsCallbacks {
  onPresetChange(preset: ScenePreset): void;
  /** Load this stick bomb preset (#14) into the builder ("Edit in builder"). */
  onEditBomb(preset: BombPreset): void;
  /** Remove the press point with this 1-based index. */
  onRemovePressPoint(index: number): void;
  /** Whether keyboard shortcuts are on. */
  shortcutsEnabled(): boolean;
}

export interface SceneControlsHandle {
  /** Enables the controls once a scene exists. */
  enable(): void;
  disable(): void;
  readonly preset: ScenePreset;
  /** Selects `preset` without building it (a loaded configuration, #16, rebuilds once). */
  setPreset(preset: ScenePreset): void;
  /** Rebuilds the press point list (call after a scene is built). */
  showPressPoints(points: readonly PressPointState[] | undefined): void;
  /** Refreshes forces and removed state; cheap, call it a few times a second. */
  updatePressPoints(points: readonly PressPointState[] | undefined): void;
}

/** Wait after choosing a bomb preset before building it, ms (see the change handler). */
const BOMB_BUILD_DELAY_MS = 200;

export function bindSceneControls(callbacks: SceneControlsCallbacks): SceneControlsHandle {
  const presetSelect = requireElement('#scene-preset', HTMLSelectElement);
  const pressSection = requireElement('#press-points', HTMLElement);
  const pressList = requireElement('#press-point-list', HTMLUListElement);
  const bombSection = requireElement('#bomb-preset', HTMLElement);
  const bombEdit = requireElement('#bomb-edit', HTMLButtonElement);
  const bombStatus = requireElement('#bomb-status', HTMLElement);

  presetSelect.replaceChildren(
    ...Object.entries(SCENE_PRESETS).map(
      ([id, p]) => new Option(p.label, id, false, id === DEFAULT_PRESET),
    ),
  );
  let preset: ScenePreset = DEFAULT_PRESET;
  let enabled = false;
  let rows: { force: HTMLElement; button: HTMLButtonElement; item: HTMLLIElement }[] = [];

  /** The bomb section shows for a bomb preset (#14). */
  const showBomb = () => {
    bombSection.hidden = !isBombPreset(preset);
  };
  /** Bumped by every preset change, so only the latest deferred bomb build runs. */
  let changeCount = 0;
  presetSelect.addEventListener('change', () => {
    if (!isScenePreset(presetSelect.value)) return;
    preset = presetSelect.value;
    showBomb();
    const chosen = preset;
    const change = ++changeCount;
    if (!isBombPreset(chosen)) {
      callbacks.onPresetChange(chosen);
      return;
    }
    // A bomb settles while it is built, which blocks the page for a few seconds: say so, let
    // the message paint, and wait a moment, so arrowing through the list does not build every
    // bomb on the way.
    bombStatus.textContent = 'Settling the bomb…';
    setTimeout(() => {
      if (change !== changeCount) return;
      try {
        callbacks.onPresetChange(chosen);
      } finally {
        bombStatus.textContent = '';
      }
    }, BOMB_BUILD_DELAY_MS);
  });
  bombEdit.addEventListener('click', () => {
    if (!isBombPreset(preset)) return;
    callbacks.onEditBomb(preset);
    // The button hides with its section once the builder is shown: keep focus nearby.
    if (bombSection.hidden) presetSelect.focus();
  });

  document.addEventListener('keydown', (event) => {
    if (!enabled || !callbacks.shortcutsEnabled() || event.defaultPrevented || event.repeat) return;
    if (event.ctrlKey || event.metaKey || event.altKey || !/^[1-9]$/.test(event.key)) return;
    if (!acceptsShortcut(event.target, event.key)) return;
    const index = Number(event.key);
    if (index > rows.length) return;
    event.preventDefault();
    callbacks.onRemovePressPoint(index);
  });

  const handle: SceneControlsHandle = {
    enable() {
      enabled = true;
      presetSelect.disabled = false;
      bombEdit.disabled = false;
    },
    disable() {
      enabled = false;
      presetSelect.disabled = true;
      bombEdit.disabled = true;
      for (const row of rows) row.button.disabled = true;
    },
    get preset() {
      return preset;
    },
    setPreset(value) {
      changeCount++; // a deferred bomb build for an earlier choice is no longer wanted
      bombStatus.textContent = '';
      preset = value;
      presetSelect.value = value;
      showBomb();
    },
    showPressPoints(points) {
      pressSection.hidden = !points || points.length === 0;
      rows = (points ?? []).map((p) => {
        const item = document.createElement('li');
        const label = document.createElement('span');
        label.className = 'press-name';
        label.textContent = `${p.index}. ${p.name}`;
        const force = document.createElement('span');
        force.className = 'press-force';
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'Remove';
        button.setAttribute('aria-label', `Remove ${p.name}`);
        if (p.index <= 9) button.setAttribute('aria-keyshortcuts', String(p.index));
        button.addEventListener('click', () => {
          if (button.getAttribute('aria-disabled') !== 'true')
            callbacks.onRemovePressPoint(p.index);
        });
        item.append(label, force, button);
        return { force, button, item };
      });
      pressList.replaceChildren(...rows.map((r) => r.item));
      handle.updatePressPoints(points);
    },
    updatePressPoints(points) {
      (points ?? []).forEach((p, i) => {
        const row = rows[i];
        if (!row) return;
        const arrow = p.side === 'above' ? '↓' : '↑';
        const text = p.removed ? 'removed' : `${arrow} ${p.forceN.toFixed(1)} N`;
        if (row.force.textContent !== text) row.force.textContent = text;
        row.item.classList.toggle('removed', p.removed);
        // aria-disabled rather than `disabled`, so a keyboard user's focus stays on the button
        // they just pressed (as #11 does for Step).
        row.button.setAttribute('aria-disabled', String(p.removed));
        row.button.disabled = !enabled;
      });
    },
  };
  return handle;
}

function requireElement<T extends Element>(selector: string, type: new () => T): T {
  const element = document.querySelector(selector);
  if (!(element instanceof type)) {
    throw new Error(`StickPhysics: ${selector} not found`);
  }
  return element;
}
