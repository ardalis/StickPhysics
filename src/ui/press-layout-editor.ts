import {
  MAX_PRESS_POINTS,
  MIN_PRESS_POINTS,
  addPressPoint,
  defaultPressLayout,
  pressLayoutErrors,
  pressReach,
  roundPressCm,
  samePressLayout,
  type PressLayout,
  type PressLayoutPoint,
} from '../sim/press-layout';
import type { PressSide } from '../sim/press-points';
import type { StickDefinition } from '../sim/stick-definition';
import { formatDisplay, nudgedValue, parseDisplay } from './builder-format';

/**
 * The press point layout editor (#35) in the Press points section: one row per point with its
 * position along the stick, side and press depth (mm), Delete, "Add point" and "Reset layout".
 * Arrow keys nudge a number (Shift: further).
 *
 * Each edit is checked at once (`pressLayoutErrors`). A valid one rebuilds the bend, so the user
 * sees the stick bend to it: at once for a button or the side, when a number field is left or
 * Enter pressed, and otherwise {@link REBUILD_DELAY_MS} after the last keystroke or nudge (each
 * rebuild starts a new world and ramps the press in again). A new world also clears a saved state
 * (#11), as applying a stick does. An invalid layout is kept in the fields with its problems
 * listed, and the running scene stays as it was until the layout is fixed.
 *
 * The editor owns the user's layout: undefined while it is the default (`threePointBendFor`'s,
 * which follows the Stick panel's stick). A user layout that does not fit a newly applied stick is
 * replaced by that stick's default, with a message.
 *
 * Rows are rebuilt only when the number of points changes (or on Reset and load), so a rebuild
 * never replaces a field being typed in. It imports only Jolt-free `sim` modules.
 */
export interface PressLayoutEditorOptions {
  /**
   * Rebuilds the scene with {@link PressLayoutEditorHandle.layoutFor}; an error message if it
   * failed at once. `onRefused` runs if the simulation refuses it later (#128).
   */
  rebuild(onRefused: (message: string) => void): string | undefined;
}

export interface PressLayoutEditorHandle {
  /** The user's layout (undefined: the default), for saving. */
  readonly layout: PressLayout | undefined;
  /** The layout to build for `def`: the user's if it fits that stick, else undefined (default). */
  layoutFor(def: StickDefinition): PressLayout | undefined;
  /**
   * Call after any scene was built: shows the layout for its stick, replacing a user layout that
   * does not fit that stick with the default (so a saved file never pairs them).
   */
  sceneBuilt(def: StickDefinition): void;
  /** Makes `layout` the user's (a loaded configuration, #16) without rebuilding; returns an undo. */
  load(layout: PressLayout | undefined): () => void;
  disable(): void;
}

/** How long typing or nudging pauses before the bend is rebuilt, ms. */
const REBUILD_DELAY_MS = 250;
/** Arrow nudges, mm (Shift: coarse). */
const ALONG_NUDGE = { key: 'along', step: 0.5, coarseStep: 5 } as const;
const DEPTH_NUDGE = { key: 'depth', step: 0.1, coarseStep: 1, min: 0, max: 100 } as const;

interface Row {
  readonly box: HTMLFieldSetElement;
  readonly legend: HTMLLegendElement;
  readonly along: HTMLInputElement;
  readonly side: HTMLSelectElement;
  readonly depth: HTMLInputElement;
  readonly remove: HTMLButtonElement;
}

export function bindPressLayoutEditor(options: PressLayoutEditorOptions): PressLayoutEditorHandle {
  const box = requireElement('#press-layout', HTMLFieldSetElement);
  const rowsBox = requireElement('#press-layout-rows', HTMLDivElement);
  const errorBox = requireElement('#press-layout-error', HTMLParagraphElement);
  const status = requireElement('#press-layout-status', HTMLParagraphElement);
  const addButton = requireElement('#press-layout-add', HTMLButtonElement);
  const resetButton = requireElement('#press-layout-reset', HTMLButtonElement);

  /** The user's applied layout; undefined while it is the default. */
  let custom: PressLayout | undefined;
  /** The stick the layout is shown for. */
  let def: StickDefinition | undefined;
  /** What the fields show: the applied layout, or edits that are not valid yet. */
  let draft: PressLayout = [];
  let rows: Row[] = [];
  /** A rebuild waiting for typing or nudging to pause. */
  let pending: ReturnType<typeof setTimeout> | undefined;

  const fits = (layout: PressLayout, d: StickDefinition) =>
    pressLayoutErrors(layout, d).length === 0;

  function showErrors(errors: readonly string[]): void {
    const text = errors.length > 0 ? `Not applied: ${errors.join('. ')}.` : '';
    if (errorBox.textContent !== text) errorBox.textContent = text;
  }

  function cancelPending(): void {
    clearTimeout(pending);
    pending = undefined;
  }

  /** Validates the draft and, if it can bend the stick, applies it now or after a pause. */
  function commit(when: 'now' | 'soon' = 'now'): void {
    cancelPending();
    if (!def) return;
    const errors = pressLayoutErrors(draft, def);
    showErrors(errors);
    if (errors.length > 0) return;
    if (when === 'soon') {
      pending = setTimeout(() => commit(), REBUILD_DELAY_MS);
      return;
    }
    const before = custom;
    custom = samePressLayout(draft, defaultPressLayout(def)) ? undefined : draft;
    // As for an edit refused at once: the layout that built stays the user's, the typed values
    // stay to be fixed, and the error says why.
    const refused = (message: string) => {
      custom = before;
      showErrors([message]);
    };
    const error = options.rebuild(refused);
    if (error !== undefined) refused(error);
  }

  function edit(index: number, patch: Partial<PressLayoutPoint>, when: 'now' | 'soon'): void {
    status.textContent = '';
    draft = Object.freeze(
      draft.map((p, i) => (i === index ? Object.freeze({ ...p, ...patch }) : p)),
    );
    commit(when);
  }

  function numberField(
    row: () => number,
    label: string,
    nudge: { key: string; step: number; coarseStep: number },
    range: () => { min: number; max: number },
    read: (p: PressLayoutPoint) => number,
    write: (mm: number) => Partial<PressLayoutPoint>,
  ): HTMLInputElement {
    const input = document.createElement('input');
    input.type = 'number';
    input.inputMode = 'decimal';
    input.step = 'any';
    input.setAttribute('aria-describedby', 'press-layout-error press-layout-help');
    const submit = (mm: number | undefined, when: 'now' | 'soon') => {
      const { min, max } = range();
      if (mm === undefined || mm < min || mm > max) {
        cancelPending();
        input.setAttribute('aria-invalid', 'true');
        showErrors([`Enter ${label} from ${formatDisplay(min)} to ${formatDisplay(max)} mm`]);
        return;
      }
      input.setAttribute('aria-invalid', 'false');
      edit(row(), write(mm), when);
    };
    input.addEventListener('input', () => submit(parseDisplay(input.value), 'soon'));
    input.addEventListener('change', () => {
      // Leaving the field or Enter: apply now, and show the value as applied.
      if (pending !== undefined) commit();
      const p = draft[row()];
      if (p && input.getAttribute('aria-invalid') !== 'true') input.value = formatDisplay(read(p));
    });
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const p = draft[row()];
      if (!p) return;
      event.preventDefault();
      const current = parseDisplay(input.value) ?? read(p);
      const spec = { ...nudge, ...range() };
      const next = roundMm(
        nudgedValue(spec, current, event.key === 'ArrowUp' ? 1 : -1, event.shiftKey),
      );
      input.value = formatDisplay(next);
      submit(next, 'soon');
    });
    return input;
  }

  function createRow(index: number): Row {
    const rowBox = document.createElement('fieldset');
    rowBox.className = 'press-layout-row';
    const legend = document.createElement('legend');
    const grid = document.createElement('div');
    grid.className = 'builder-fields';
    // Rounded up, so a support at the edge of its reach can be retyped as shown.
    const reach = () => (def ? ceilMm(pressReach(def) * 10) : 0);
    const along = numberField(
      () => index,
      'a position along the stick',
      ALONG_NUDGE,
      () => ({ min: -reach(), max: reach() }),
      (p) => p.x * 10,
      (mm) => ({ x: roundPressCm(mm / 10) }),
    );
    const depth = numberField(
      () => index,
      'a depth',
      DEPTH_NUDGE,
      () => DEPTH_NUDGE,
      (p) => p.depth * 10,
      (mm) => ({ depth: roundPressCm(mm / 10) }),
    );
    depth.min = '0';
    const side = document.createElement('select');
    side.append(new Option('Above', 'above'), new Option('Below', 'below'));
    side.addEventListener('change', () => {
      if (side.value === 'above' || side.value === 'below') {
        edit(index, { side: side.value as PressSide }, 'now');
      }
    });
    const field = (text: string, control: HTMLElement, unit: string) => {
      const id = `press-layout-${index}-${text.toLowerCase()}`;
      control.id = id;
      const label = document.createElement('label');
      label.htmlFor = id;
      label.textContent = text;
      const u = document.createElement('span');
      u.className = 'unit';
      u.textContent = unit;
      u.setAttribute('aria-hidden', 'true');
      grid.append(label, control, u);
    };
    field('Along', along, 'mm');
    field('Side', side, '');
    field('Depth', depth, 'mm');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Delete';
    remove.addEventListener('click', () => {
      if (remove.getAttribute('aria-disabled') === 'true') return;
      status.textContent = `${draft[index]?.name ?? 'Point'} deleted.`;
      draft = Object.freeze(draft.filter((_, i) => i !== index));
      renderRows();
      commit();
      // The row is gone: keep focus in the layout group.
      addButton.focus();
    });
    rowBox.append(legend, grid, remove);
    return { box: rowBox, legend, along, side, depth, remove };
  }

  /** Re-creates the rows if the number of points changed, then shows the draft. */
  function renderRows(): void {
    if (rows.length !== draft.length) {
      rows = draft.map((_, i) => createRow(i));
      rowsBox.replaceChildren(...rows.map((r) => r.box));
    }
    refresh();
  }

  /** Shows the draft's values, leaving the focused field as the user typed it. */
  function refresh(): void {
    const focused = document.activeElement;
    draft.forEach((p, i) => {
      const row = rows[i]!;
      row.legend.textContent = p.name;
      row.along.setAttribute('aria-label', `${p.name} along the stick (mm from its centre)`);
      row.depth.setAttribute('aria-label', `${p.name} press depth (mm)`);
      row.side.setAttribute('aria-label', `${p.name} side`);
      row.remove.setAttribute('aria-label', `Delete ${p.name} from the layout`);
      if (def) {
        const reach = ceilMm(pressReach(def) * 10);
        row.along.min = String(-reach);
        row.along.max = String(reach);
      }
      if (focused !== row.along) {
        row.along.value = formatDisplay(p.x * 10);
        row.along.setAttribute('aria-invalid', 'false');
      }
      if (focused !== row.depth) {
        row.depth.value = formatDisplay(p.depth * 10);
        row.depth.setAttribute('aria-invalid', 'false');
      }
      row.side.value = p.side;
      row.remove.setAttribute('aria-disabled', String(draft.length <= MIN_PRESS_POINTS));
    });
    addButton.setAttribute('aria-disabled', String(draft.length >= MAX_PRESS_POINTS));
  }

  addButton.addEventListener('click', () => {
    if (!def || addButton.getAttribute('aria-disabled') === 'true') return;
    const next = addPressPoint(draft, def);
    if (!next) return;
    draft = next;
    status.textContent = `${next.at(-1)!.name} added above the stick.`;
    renderRows();
    commit();
    rows.at(-1)?.along.focus();
  });

  resetButton.addEventListener('click', () => {
    if (!def) return;
    draft = defaultPressLayout(def);
    status.textContent = 'Layout reset to the default.';
    showErrors([]);
    renderRows();
    commit();
  });

  return {
    get layout() {
      return custom;
    },
    layoutFor(d) {
      return custom && fits(custom, d) ? custom : undefined;
    },
    sceneBuilt(d) {
      cancelPending();
      def = d;
      box.disabled = false;
      if (custom && !fits(custom, d)) {
        custom = undefined;
        status.textContent = `Your press layout did not fit the ${d.name} stick, so it has the default layout.`;
      }
      // After an edit this is the draft itself; after a stick, scene or file change it replaces
      // any draft that was not valid yet.
      draft = custom ?? defaultPressLayout(d);
      showErrors([]);
      renderRows();
    },
    load(layout) {
      cancelPending();
      const before = custom;
      custom = layout;
      return () => {
        custom = before;
      };
    },
    disable() {
      cancelPending();
      box.disabled = true;
    },
  };
}

/** mm rounded to 1 µm (nudges add float noise). */
function roundMm(mm: number): number {
  return Math.round(mm * 1000) / 1000;
}

/** mm rounded up to 0.01 mm. */
function ceilMm(mm: number): number {
  return Math.ceil(mm * 100 - 1e-6) / 100;
}

function requireElement<T extends Element>(selector: string, type: new () => T): T {
  const element = document.querySelector(selector);
  if (!(element instanceof type)) {
    throw new Error(`StickPhysics: ${selector} not found`);
  }
  return element;
}
