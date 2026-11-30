import type { PressPointState } from '../sim/press-points';
import {
  DEFAULT_PRESET,
  SCENE_PRESETS,
  isScenePreset,
  type ScenePreset,
} from '../sim/scene-presets';
import { acceptsShortcut } from './sim-controls';

/**
 * The scene part of the settings panel in `index.html` (#10): which preset scene to show, and
 * the list of press points with their forces and a Remove button each. Number keys 1–9 remove
 * press points too, while the user has keyboard shortcuts on (#11's toggle, WCAG 2.1.4).
 *
 * Resetting is #11's "Reset simulation": it restores a Jolt snapshot, and the press points
 * follow the restored world (`PressPoints.syncFromWorld`).
 *
 * It imports only `sim/scene-presets` (no dependencies) and types from `sim`, so it stays out of
 * the lazy-loaded Jolt chunk.
 */
export interface SceneControlsCallbacks {
  onPresetChange(preset: ScenePreset): void;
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

export function bindSceneControls(callbacks: SceneControlsCallbacks): SceneControlsHandle {
  const presetSelect = requireElement('#scene-preset', HTMLSelectElement);
  const pressSection = requireElement('#press-points', HTMLElement);
  const pressList = requireElement('#press-point-list', HTMLUListElement);

  presetSelect.replaceChildren(
    ...Object.entries(SCENE_PRESETS).map(
      ([id, p]) => new Option(p.label, id, false, id === DEFAULT_PRESET),
    ),
  );
  let preset: ScenePreset = DEFAULT_PRESET;
  let enabled = false;
  let rows: { force: HTMLElement; button: HTMLButtonElement; item: HTMLLIElement }[] = [];

  presetSelect.addEventListener('change', () => {
    if (!isScenePreset(presetSelect.value)) return;
    preset = presetSelect.value;
    callbacks.onPresetChange(preset);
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
    },
    disable() {
      enabled = false;
      presetSelect.disabled = true;
      for (const row of rows) row.button.disabled = true;
    },
    get preset() {
      return preset;
    },
    setPreset(value) {
      preset = value;
      presetSelect.value = value;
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
