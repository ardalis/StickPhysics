import type { PressPointState } from '../sim/press-points';
import {
  DEFAULT_PRESET,
  SCENE_PRESETS,
  isScenePreset,
  type ScenePreset,
} from '../sim/scene-presets';

/**
 * The scene panel in `index.html` (#10): which preset scene to show, a "Reset scene" button that
 * rebuilds it (restoring the bent, held stick of the three-point bend), and the list of press
 * points with their forces and a Remove button each. Number keys 1–9 remove press points too.
 *
 * Kept apart from `controls.ts` so the simulation controls (#11) can grow there; #11's general
 * reset can call the same `onReset` path.
 *
 * It imports only `sim/scene-presets` (no dependencies) and types, so it stays out of the
 * lazy-loaded Jolt chunk.
 */
export interface SceneControlsCallbacks {
  onPresetChange(preset: ScenePreset): void;
  onReset(): void;
  /** Remove the press point with this 1-based index. */
  onRemovePressPoint(index: number): void;
}

export interface SceneControlsHandle {
  /** Enables the controls once a scene exists. */
  enable(): void;
  disable(): void;
  readonly preset: ScenePreset;
  /** Rebuilds the press point list (call after a scene is built). */
  showPressPoints(points: readonly PressPointState[] | undefined): void;
  /** Refreshes forces and removed state; cheap, call it a few times a second. */
  updatePressPoints(points: readonly PressPointState[] | undefined): void;
}

export function bindSceneControls(callbacks: SceneControlsCallbacks): SceneControlsHandle {
  const presetSelect = requireElement('#scene-preset', HTMLSelectElement);
  const resetButton = requireElement('#reset-scene', HTMLButtonElement);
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
  resetButton.addEventListener('click', () => callbacks.onReset());

  window.addEventListener('keydown', (event) => {
    if (!enabled || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    if (!/^[1-9]$/.test(event.key)) return;
    const target = event.target;
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLSelectElement ||
      target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLElement && target.isContentEditable)
    ) {
      return;
    }
    const index = Number(event.key);
    if (index > rows.length) return;
    event.preventDefault();
    callbacks.onRemovePressPoint(index);
  });

  const handle: SceneControlsHandle = {
    enable() {
      enabled = true;
      presetSelect.disabled = false;
      resetButton.disabled = false;
    },
    disable() {
      enabled = false;
      presetSelect.disabled = true;
      resetButton.disabled = true;
      for (const row of rows) row.button.disabled = true;
    },
    get preset() {
      return preset;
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
        button.setAttribute('aria-label', `Remove ${p.name} (key ${p.index})`);
        button.addEventListener('click', () => callbacks.onRemovePressPoint(p.index));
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
        row.button.disabled = p.removed || !enabled;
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
