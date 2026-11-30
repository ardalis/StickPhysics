/**
 * The "Build" section of the settings panel (#12): add sticks, pick one, edit its pose with
 * number fields and keyboard nudges, bend it (#47: up to six over/under points, each an "Along"
 * and an "Offset" field), hold or release it, duplicate, delete, undo/redo, and
 * Settle. A to-scale top view shows the layout, with higher sticks drawn over lower ones.
 *
 * DOM only: it renders a {@link BuilderPanelView} and reports what the user did. `builder.ts`
 * owns the scene description and the simulation.
 */
import type { SceneStickDescription } from '../sim/scene-description';
import type { BuildPhase } from '../sim/scene-settler';
import { formatSettling } from './settle-format';
import { MAX_BEND_POINTS, MIN_BEND_POINT_SPACING } from '../sim/bend-profile';
import {
  BEND_FIELDS,
  POSE_FIELDS,
  bendDisplayValue,
  canAddBendPoint,
  displayValue,
  formatDisplay,
  nudgedValue,
  parseDisplay,
  type BendField,
  type BendFieldSpec,
  type PoseField,
  type PoseFieldSpec,
} from './builder-format';

export interface BuilderPanelView {
  readonly sticks: readonly SceneStickDescription[];
  readonly selectedId: string | undefined;
  readonly phase: BuildPhase;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** What happened last, for the status line (announced). */
  readonly status: string;
  /** False until a builder scene runs (and after a physics failure). */
  readonly enabled: boolean;
  /** Name of the stick "Add stick" adds: the Stick panel's applied stick (#24). */
  readonly addName: string;
}

export interface BuilderPanelCallbacks {
  /** Add a stick of the Stick panel's applied definition. */
  onAdd(): void;
  onSelect(id: string): void;
  /** `display` is in the field's display unit (mm or °) and within its range. */
  onEdit(id: string, field: PoseField, display: number): void;
  /** Bend point `index`'s field (#47); `display` is in mm and within the field's range. */
  onBendEdit(id: string, index: number, field: BendField, display: number): void;
  /** Add a bend point where it fits (`addBendPointPatch`). */
  onBendAdd(id: string): void;
  onBendRemove(id: string, index: number): void;
  /** The user left a field: its edits so far are one undo step. */
  onFieldDone(): void;
  onHeld(id: string, held: boolean): void;
  onDuplicate(id: string): void;
  onDelete(id: string): void;
  onUndo(): void;
  onRedo(): void;
  onSettle(): void;
  onBackToBuilding(): void;
}

export interface BuilderPanelHandle {
  show(visible: boolean): void;
  render(view: BuilderPanelView): void;
  /** Cheap: only the "Settling… 1.2 s" text. Call every frame while settling. */
  showProgress(seconds: number): void;
}

/** "Stick 3" for `stick-3`. */
export function stickLabel(id: string): string {
  const match = /^stick-(\d+)$/.exec(id);
  return match ? `Stick ${match[1]}` : id;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
/** Top view margin around the sticks, cm; and the smallest area it shows, cm. */
const PLAN_MARGIN = 2;
const PLAN_MIN_SIZE = 16;
/** Grid spacing, cm: the 3D view's 5 cm squares. */
const PLAN_GRID = 5;

export function bindBuilderPanel(callbacks: BuilderPanelCallbacks): BuilderPanelHandle {
  const section = requireElement('#builder', HTMLElement);
  const addButton = requireElement('#builder-add', HTMLButtonElement);
  const addHelp = requireElement('#builder-add-help', HTMLSpanElement);
  const plan = requireElement('#builder-plan', SVGSVGElement);
  const empty = requireElement('#builder-empty', HTMLParagraphElement);
  const sticksFieldset = requireElement('#builder-sticks', HTMLFieldSetElement);
  const list = requireElement('#builder-list', HTMLDivElement);
  const editor = requireElement('#builder-editor', HTMLFieldSetElement);
  const legend = requireElement('#builder-editor-legend', HTMLLegendElement);
  const fieldsBox = requireElement('#builder-fields', HTMLDivElement);
  const fieldError = requireElement('#builder-field-error', HTMLParagraphElement);
  const bendBox = requireElement('#builder-bend-points', HTMLDivElement);
  const bendAdd = requireElement('#builder-bend-add', HTMLButtonElement);
  const heldBox = requireElement('#builder-held', HTMLInputElement);
  const duplicateButton = requireElement('#builder-duplicate', HTMLButtonElement);
  const deleteButton = requireElement('#builder-delete', HTMLButtonElement);
  const undoButton = requireElement('#builder-undo', HTMLButtonElement);
  const redoButton = requireElement('#builder-redo', HTMLButtonElement);
  const settleButton = requireElement('#builder-settle', HTMLButtonElement);
  const progress = requireElement('#builder-progress', HTMLProgressElement);
  const settleTime = requireElement('#builder-settle-time', HTMLElement);
  const status = requireElement('#builder-status', HTMLParagraphElement);

  let view: BuilderPanelView | undefined;
  const selected = () => view?.sticks.find((s) => s.id === view?.selectedId);

  // The pose fields, built once.
  const inputs = new Map<PoseField, HTMLInputElement>();
  for (const spec of POSE_FIELDS) {
    const id = `builder-field-${spec.key}`;
    const label = document.createElement('label');
    label.htmlFor = id;
    label.textContent = spec.label;
    label.title = spec.hint;
    const input = document.createElement('input');
    input.id = id;
    input.type = 'number';
    input.inputMode = 'decimal';
    input.step = 'any';
    input.min = String(spec.min);
    input.max = String(spec.max);
    input.setAttribute('aria-label', `${spec.label} (${spec.unit === '°' ? 'degrees' : 'mm'})`);
    input.setAttribute('aria-describedby', 'builder-field-error');
    const unit = document.createElement('span');
    unit.className = 'unit';
    unit.textContent = spec.unit;
    unit.setAttribute('aria-hidden', 'true');
    fieldsBox.append(label, input, unit);
    inputs.set(spec.key, input);

    input.addEventListener('input', () => submit(spec, input, parseDisplay(input.value)));
    input.addEventListener('change', () => {
      callbacks.onFieldDone();
      // Leaving the field: show the applied value again (rounded, or undoing invalid text).
      const stick = selected();
      if (stick && input.getAttribute('aria-invalid') !== 'true') {
        input.value = formatDisplay(displayValue(stick, spec.key));
      }
    });
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const stick = selected();
      if (!stick) return;
      event.preventDefault();
      const current = parseDisplay(input.value) ?? displayValue(stick, spec.key);
      const next = nudgedValue(spec, current, event.key === 'ArrowUp' ? 1 : -1, event.shiftKey);
      input.value = formatDisplay(next);
      submit(spec, input, next);
    });
  }

  function submit(spec: PoseFieldSpec, input: HTMLInputElement, value: number | undefined): void {
    const stick = selected();
    if (!stick) return;
    const valid = value !== undefined && value >= spec.min && value <= spec.max;
    input.setAttribute('aria-invalid', String(!valid));
    if (!valid) {
      fieldError.textContent = `Enter a ${spec.label.toLowerCase()} from ${spec.min} to ${spec.max} ${spec.unit}.`;
      fieldError.hidden = false;
      return;
    }
    fieldError.hidden = true;
    callbacks.onEdit(stick.id, spec.key, value);
  }

  /**
   * The bend point rows (#47), built once ({@link MAX_BEND_POINTS} of them) and shown as the
   * selected stick needs, so a re-render never replaces a field being typed in.
   */
  const bendRows = Array.from({ length: MAX_BEND_POINTS }, (_, index) => {
    const row = document.createElement('div');
    row.className = 'bend-point';
    row.hidden = true;
    const head = document.createElement('div');
    head.className = 'bend-point-head';
    const name = document.createElement('span');
    name.textContent = `Point ${index + 1}`;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', `Remove bend point ${index + 1}`);
    head.append(name, remove);
    const grid = document.createElement('div');
    grid.className = 'builder-fields';
    row.append(head, grid);
    const fields = new Map<BendField, HTMLInputElement>();
    for (const spec of BEND_FIELDS) {
      const id = `builder-bend-${index}-${spec.key}`;
      const label = document.createElement('label');
      label.htmlFor = id;
      label.textContent = spec.label;
      label.title = spec.hint;
      const input = document.createElement('input');
      input.id = id;
      input.type = 'number';
      input.inputMode = 'decimal';
      input.step = 'any';
      input.min = String(spec.min);
      input.max = String(spec.max);
      input.setAttribute('aria-label', `Bend point ${index + 1} ${spec.label.toLowerCase()} (mm)`);
      input.setAttribute('aria-describedby', 'builder-field-error');
      input.title = spec.hint;
      const unit = document.createElement('span');
      unit.className = 'unit';
      unit.textContent = spec.unit;
      unit.setAttribute('aria-hidden', 'true');
      grid.append(label, input, unit);
      fields.set(spec.key, input);

      const applied = () => {
        const stick = selected();
        return stick ? bendDisplayValue(stick, index, spec.key) : undefined;
      };
      input.addEventListener('input', () =>
        submitBend(spec, index, input, parseDisplay(input.value)),
      );
      input.addEventListener('change', () => {
        callbacks.onFieldDone();
        const value = applied();
        if (value !== undefined && input.getAttribute('aria-invalid') !== 'true') {
          input.value = formatDisplay(value);
        }
      });
      input.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        const value = applied();
        if (value === undefined) return;
        event.preventDefault();
        const current = parseDisplay(input.value) ?? value;
        const next = nudgedValue(spec, current, event.key === 'ArrowUp' ? 1 : -1, event.shiftKey);
        input.value = formatDisplay(next);
        submitBend(spec, index, input, next);
      });
    }
    remove.addEventListener('click', () => {
      const stick = selected();
      if (!stick) return;
      callbacks.onBendRemove(stick.id, index);
      // Removing the last point hides its row: keep focus in the bend group.
      if (row.hidden || !(document.activeElement instanceof HTMLElement)) bendAdd.focus();
    });
    bendBox.append(row);
    return { row, fields };
  });

  function submitBend(
    spec: BendFieldSpec,
    index: number,
    input: HTMLInputElement,
    value: number | undefined,
  ): void {
    const stick = selected();
    if (!stick) return;
    const valid = value !== undefined && value >= spec.min && value <= spec.max;
    input.setAttribute('aria-invalid', String(!valid));
    if (!valid) {
      fieldError.textContent = `Enter a bend point ${spec.label.toLowerCase()} from ${spec.min} to ${spec.max} ${spec.unit}.`;
      fieldError.hidden = false;
      return;
    }
    fieldError.hidden = true;
    callbacks.onBendEdit(stick.id, index, spec.key, value);
  }

  bendAdd.addEventListener('click', () => {
    const stick = selected();
    if (stick && bendAdd.getAttribute('aria-disabled') !== 'true') callbacks.onBendAdd(stick.id);
  });

  addButton.addEventListener('click', () => callbacks.onAdd());
  heldBox.addEventListener('change', () => {
    const stick = selected();
    if (stick) callbacks.onHeld(stick.id, heldBox.checked);
  });
  duplicateButton.addEventListener('click', () => {
    const stick = selected();
    if (stick) callbacks.onDuplicate(stick.id);
  });
  deleteButton.addEventListener('click', () => {
    const stick = selected();
    if (stick) callbacks.onDelete(stick.id);
  });
  undoButton.addEventListener('click', () => {
    if (undoButton.getAttribute('aria-disabled') !== 'true') callbacks.onUndo();
  });
  redoButton.addEventListener('click', () => {
    if (redoButton.getAttribute('aria-disabled') !== 'true') callbacks.onRedo();
  });
  settleButton.addEventListener('click', () => {
    if (settleButton.getAttribute('aria-disabled') === 'true' || !view) return;
    if (view.phase === 'building') callbacks.onSettle();
    else callbacks.onBackToBuilding();
  });
  list.addEventListener('change', (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.checked) callbacks.onSelect(target.value);
  });
  plan.addEventListener('click', (event) => {
    const id = (event.target as Element | null)
      ?.closest('[data-stick]')
      ?.getAttribute('data-stick');
    if (id) callbacks.onSelect(id);
  });

  function renderList(v: BuilderPanelView): void {
    const focusedId =
      document.activeElement instanceof HTMLInputElement && list.contains(document.activeElement)
        ? document.activeElement.value
        : undefined;
    list.replaceChildren(
      ...v.sticks.map((s) => {
        const label = document.createElement('label');
        label.className = 'builder-item';
        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'builder-stick';
        radio.value = s.id;
        radio.checked = s.id === v.selectedId;
        radio.disabled = !v.enabled;
        const name = document.createElement('span');
        name.className = 'builder-item-name';
        name.textContent = stickLabel(s.id);
        const meta = document.createElement('span');
        meta.className = 'builder-item-meta';
        meta.textContent = s.held ? `${s.definition.name}, held` : s.definition.name;
        label.append(radio, name, meta);
        return label;
      }),
    );
    if (focusedId) {
      list.querySelector<HTMLInputElement>(`input[value="${CSS.escape(focusedId)}"]`)?.focus();
    }
  }

  function renderPlan(v: BuilderPanelView): void {
    const segments = v.sticks.map((s) => {
      const lengthCm = s.definition.lengthMm / 10;
      const half = (lengthCm / 2) * Math.cos(s.pose.tilt);
      // World +x right, +z down (the camera looks from +z); yaw turns +x towards −z.
      const dx = half * Math.cos(s.pose.yaw);
      const dz = -half * Math.sin(s.pose.yaw);
      return {
        stick: s,
        x1: s.pose.x - dx,
        z1: s.pose.z - dz,
        x2: s.pose.x + dx,
        z2: s.pose.z + dz,
        width: s.definition.widthMm / 10,
      };
    });
    let minX = -PLAN_MIN_SIZE / 2;
    let maxX = PLAN_MIN_SIZE / 2;
    let minZ = -PLAN_MIN_SIZE / 4;
    let maxZ = PLAN_MIN_SIZE / 4;
    for (const s of segments) {
      const r = s.width / 2 + PLAN_MARGIN;
      minX = Math.min(minX, s.x1 - r, s.x2 - r);
      maxX = Math.max(maxX, s.x1 + r, s.x2 + r);
      minZ = Math.min(minZ, s.z1 - r, s.z2 - r);
      maxZ = Math.max(maxZ, s.z1 + r, s.z2 + r);
    }
    plan.setAttribute('viewBox', `${minX} ${minZ} ${maxX - minX} ${maxZ - minZ}`);
    const children: SVGElement[] = [];
    const grid = document.createElementNS(SVG_NS, 'path');
    let d = '';
    for (let x = Math.ceil(minX / PLAN_GRID) * PLAN_GRID; x <= maxX; x += PLAN_GRID) {
      d += `M${x} ${minZ}V${maxZ}`;
    }
    for (let z = Math.ceil(minZ / PLAN_GRID) * PLAN_GRID; z <= maxZ; z += PLAN_GRID) {
      d += `M${minX} ${z}H${maxX}`;
    }
    grid.setAttribute('d', d);
    grid.setAttribute('class', 'plan-grid');
    children.push(grid);
    // Lowest first, so a stick drawn later lies over the ones it crosses above.
    const byHeight = [...segments].sort((a, b) => a.stick.pose.height - b.stick.pose.height);
    for (const s of byHeight) {
      const group = document.createElementNS(SVG_NS, 'g');
      group.setAttribute('data-stick', s.stick.id);
      const classes = ['plan-stick'];
      if (s.stick.id === v.selectedId) classes.push('selected');
      if (!s.stick.held) classes.push('released');
      group.setAttribute('class', classes.join(' '));
      for (const part of ['plan-stick-edge', 'plan-stick-body']) {
        const line = document.createElementNS(SVG_NS, 'line');
        line.setAttribute('x1', String(s.x1));
        line.setAttribute('y1', String(s.z1));
        line.setAttribute('x2', String(s.x2));
        line.setAttribute('y2', String(s.z2));
        line.setAttribute('class', part);
        line.style.strokeWidth = String(part === 'plan-stick-edge' ? s.width + 0.15 : s.width);
        group.append(line);
      }
      const label = document.createElementNS(SVG_NS, 'text');
      label.setAttribute('x', String(s.stick.pose.x));
      label.setAttribute('y', String(s.stick.pose.z));
      label.setAttribute('class', 'plan-label');
      label.textContent = stickLabel(s.stick.id).replace('Stick ', '');
      group.append(label);
      children.push(group);
    }
    plan.replaceChildren(...children);
  }

  const setApplicable = (button: HTMLButtonElement, applicable: boolean) =>
    button.setAttribute('aria-disabled', String(!applicable));

  return {
    show(visible) {
      section.hidden = !visible;
    },
    render(v) {
      view = v;
      const focusWasHere = section.contains(document.activeElement);
      const stick = selected();
      const hasSticks = v.sticks.length > 0;
      empty.hidden = hasSticks;
      sticksFieldset.hidden = !hasSticks;
      plan.classList.toggle('empty', !hasSticks);
      renderList(v);
      renderPlan(v);

      editor.hidden = !stick;
      editor.disabled = !v.enabled;
      if (stick) {
        legend.textContent = stickLabel(stick.id);
        for (const [key, input] of inputs) {
          // Never overwrite what the user is typing.
          if (document.activeElement === input) continue;
          input.value = formatDisplay(displayValue(stick, key));
          input.removeAttribute('aria-invalid');
        }
        const bend = stick.pose.bend ?? [];
        bendRows.forEach(({ row, fields }, index) => {
          row.hidden = index >= bend.length;
          if (row.hidden) return;
          for (const [key, input] of fields) {
            if (document.activeElement === input) continue;
            input.value = formatDisplay(bendDisplayValue(stick, index, key));
            input.removeAttribute('aria-invalid');
          }
        });
        const canAdd = canAddBendPoint(stick);
        setApplicable(bendAdd, canAdd);
        bendAdd.title = canAdd
          ? ''
          : `At most ${MAX_BEND_POINTS} points, ${MIN_BEND_POINT_SPACING * 10} mm apart`;
        if (!editor.contains(document.activeElement)) fieldError.hidden = true;
        heldBox.checked = stick.held;
        duplicateButton.setAttribute('aria-label', `Duplicate ${stickLabel(stick.id)}`);
        deleteButton.setAttribute('aria-label', `Delete ${stickLabel(stick.id)}`);
      }

      addButton.disabled = !v.enabled;
      addHelp.textContent = `${v.addName}, from the Stick panel`;
      for (const b of [undoButton, redoButton, settleButton]) b.disabled = !v.enabled;
      setApplicable(undoButton, v.canUndo);
      setApplicable(redoButton, v.canRedo);
      settleButton.textContent = v.phase === 'building' ? 'Settle' : 'Back to building';
      setApplicable(settleButton, v.phase !== 'building' || hasSticks);
      progress.hidden = v.phase !== 'settling';
      settleTime.hidden = v.phase !== 'settling';
      if (v.phase !== 'settling') settleTime.textContent = '';
      if (status.textContent !== v.status) status.textContent = v.status;
      // A delete can remove or hide the focused control: keep focus in the panel.
      const focused = document.activeElement;
      const lost =
        !(focused instanceof HTMLElement) ||
        !section.contains(focused) ||
        focused.closest('[hidden]') !== null;
      if (focusWasHere && lost) {
        const radio = list.querySelector<HTMLInputElement>('input:checked');
        (radio ?? addButton).focus();
      }
    },
    showProgress(seconds) {
      const text = formatSettling(seconds);
      if (settleTime.textContent !== text) settleTime.textContent = text;
    },
  };
}

function requireElement<T extends Element>(selector: string, type: abstract new () => T): T {
  const element = document.querySelector(selector);
  if (!(element instanceof type)) {
    throw new Error(`StickPhysics: ${selector} not found`);
  }
  return element;
}
