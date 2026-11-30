import { DEFAULT_STICK, STICK_PRESETS, type StickDefinition } from '../sim/stick-definition';
import {
  PRESET_IDS,
  STICK_FIELD_GROUPS,
  STICK_FIELDS,
  fieldMax,
  formMatches,
  formValuesFor,
  isPresetId,
  presetIdOf,
  readStickForm,
  summarizeStick,
  type StickFieldKey,
  type StickFormValues,
} from './stick-form';

/**
 * The "Stick" panel in `index.html` (#24): pick a preset (applies at once), or edit the values in
 * real-world units and Apply them as a custom stick. Validation messages sit next to their
 * fields, and an invalid stick is never applied. A to-scale drawing and the derived values
 * (mass, EI, segments) follow the fields as they are typed. Disabled until physics loads.
 */
export interface StickPanelOptions {
  /**
   * Rebuilds the simulation with `definition`. Returns an error message if that failed (the
   * previous stick then stays).
   */
  readonly onApply: (definition: StickDefinition) => string | undefined;
}

export interface StickPanelHandle {
  /** Enables the panel once a scene exists to apply sticks to. */
  enable(): void;
  disable(): void;
  /** The stick the simulation was last built with. */
  readonly applied: StickDefinition;
  /**
   * Shows `definition` as the applied stick without rebuilding (a loaded configuration, #16:
   * the caller rebuilds once for everything it loads). Discards unapplied edits.
   */
  setApplied(definition: StickDefinition): void;
  /**
   * Shows `running` as the applied stick (the one the running scene was built with) after a load
   * was refused (#128). Values typed since stay in the fields to be fixed, as after a refused Apply.
   */
  showRunning(running: StickDefinition): void;
  /** The simulation refused to build the stick last applied (#128): says why. */
  refused(message: string): void;
}

const CUSTOM = 'custom';
/** Drawing area of the to-scale view, in the SVG's mm-based user units. */
const DRAWING = Object.freeze({ width: 160, plan: 20, gap: 3, edge: 5, pad: 1 });

export function bindStickPanel(options: StickPanelOptions): StickPanelHandle {
  const presetSelect = requireElement('#stick-preset', HTMLSelectElement);
  const form = requireElement('#stick-form', HTMLFormElement);
  const fieldsHost = requireElement('#stick-fields', HTMLDivElement);
  const applyButton = requireElement('#stick-apply', HTMLButtonElement);
  const revertButton = requireElement('#stick-revert', HTMLButtonElement);
  const pending = requireElement('#stick-pending', HTMLParagraphElement);
  const status = requireElement('#stick-status', HTMLParagraphElement);
  const caption = requireElement('#stick-dimensions', HTMLElement);
  const plan = requireElement('#stick-plan', SVGRectElement);
  const edge = requireElement('#stick-edge', SVGRectElement);
  const derived = {
    mass: requireElement('[data-derived="mass"]', HTMLElement),
    bendingStiffness: requireElement('[data-derived="bendingStiffness"]', HTMLElement),
    segments: requireElement('[data-derived="segments"]', HTMLElement),
  };

  const customOption = new Option('Custom', CUSTOM);
  customOption.hidden = true;
  customOption.disabled = true; // Safari ignores `hidden` on options; Custom comes from Apply only
  presetSelect.replaceChildren(
    ...PRESET_IDS.map((id) => new Option(STICK_PRESETS[id].name, id)),
    customOption,
  );

  const inputs = buildFields(fieldsHost);
  const controls = [presetSelect, applyButton, revertButton, ...Object.values(inputs)];

  /** The stick the simulation runs; the fields are edits of it. */
  let applied: StickDefinition = DEFAULT_STICK;
  /** Fields the user has typed in since they were last filled. Only these become overrides. */
  const edited = new Set<StickFieldKey>();
  const read = () => readStickForm(readValues(), applied, edited);

  const readValues = (): StickFormValues =>
    Object.fromEntries(STICK_FIELDS.map((f) => [f.key, inputs[f.key].value])) as Record<
      StickFieldKey,
      string
    >;

  /** Keeps each input's `max` at the range the validation applies (some follow another field). */
  const updateMaxima = () => {
    const values = readValues();
    for (const field of STICK_FIELDS) inputs[field.key].max = String(fieldMax(field, values));
  };

  const fill = (def: StickDefinition) => {
    const values = formValuesFor(def);
    for (const { key } of STICK_FIELDS) inputs[key].value = values[key];
    edited.clear();
    updateMaxima();
    showErrors({});
  };

  const showErrors = (errors: Partial<Record<StickFieldKey, string>>) => {
    for (const { key } of STICK_FIELDS) {
      const message = errors[key];
      const input = inputs[key];
      const error = errorElement(input);
      input.setAttribute('aria-invalid', String(message !== undefined));
      error.textContent = message ?? '';
      error.hidden = message === undefined;
    }
  };

  /** Draws and describes `def` (the applied stick, or valid edits not yet applied). */
  const preview = (def: StickDefinition) => {
    const summary = summarizeStick(def);
    caption.textContent = summary.dimensions;
    derived.mass.textContent = summary.mass;
    derived.bendingStiffness.textContent = summary.bendingStiffness;
    derived.segments.textContent = summary.segments;
    drawStick(plan, edge, def);
  };

  const showPending = () => {
    pending.hidden = formMatches(readValues(), applied);
  };

  const show = (def: StickDefinition) => {
    applied = def;
    const presetId = presetIdOf(def);
    customOption.hidden = presetId !== undefined;
    presetSelect.value = presetId ?? CUSTOM;
    fill(def); // e.g. an end radius that followed a new width
    preview(def);
    showPending();
  };

  const apply = (def: StickDefinition): boolean => {
    const error = options.onApply(def);
    if (error !== undefined) {
      status.textContent = `The stick was not applied: ${error}`;
      return false;
    }
    show(def);
    status.textContent = `Applied the ${def.name.toLowerCase()} stick, ${summarizeStick(def).dimensions}. The simulation restarted.`;
    return true;
  };

  // Picking a preset is an explicit choice of stick, so it replaces any unapplied edits.
  presetSelect.addEventListener('change', () => {
    const id = presetSelect.value;
    if (!isPresetId(id)) return;
    if (!apply(STICK_PRESETS[id])) presetSelect.value = presetIdOf(applied) ?? CUSTOM;
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const { definition, errors } = read();
    showErrors(errors);
    if (!definition) {
      const first = STICK_FIELDS.find((f) => errors[f.key] !== undefined);
      if (first) inputs[first.key].focus();
      const count = Object.keys(errors).length;
      status.textContent = `Fix ${count === 1 ? 'the highlighted value' : `the ${count} highlighted values`} to apply the stick.`;
      return;
    }
    apply(definition);
  });

  revertButton.addEventListener('click', () => {
    fill(applied);
    preview(applied);
    showPending();
    status.textContent = 'Values reverted to the applied stick.';
  });

  for (const { key } of STICK_FIELDS) {
    const input = inputs[key];
    // While typing: follow valid values in the drawing, and update messages already shown, so a
    // fixed value clears its error at once. New messages appear only on Apply: showing them on
    // blur would shift the Apply button under a pointer that is on its way to click it.
    input.addEventListener('input', () => {
      edited.add(key);
      updateMaxima();
      const { definition, errors } = read();
      preview(definition ?? applied);
      showPending();
      const shown = STICK_FIELDS.filter(
        (f) => inputs[f.key].getAttribute('aria-invalid') === 'true',
      );
      showErrors(Object.fromEntries(shown.map((f) => [f.key, errors[f.key]]).filter(([, m]) => m)));
      if (definition) status.textContent = '';
    });
  }

  fill(applied);
  preview(applied);
  presetSelect.value = presetIdOf(applied) ?? CUSTOM;

  return {
    enable() {
      for (const control of controls) control.disabled = false;
    },
    disable() {
      for (const control of controls) control.disabled = true;
    },
    get applied() {
      return applied;
    },
    setApplied(definition) {
      show(definition);
      status.textContent = '';
    },
    showRunning(running) {
      if (edited.size === 0) {
        show(running);
        return;
      }
      // Keep what was typed: only the applied stick, the preset select and "not applied yet".
      applied = running;
      const presetId = presetIdOf(running);
      customOption.hidden = presetId !== undefined;
      presetSelect.value = presetId ?? CUSTOM;
      showPending();
    },
    refused(message) {
      status.textContent = `The stick was not applied: ${message}. The ${applied.name.toLowerCase()} stick is back.`;
    },
  };
}

/** Builds one labelled number input (with its error line) per field, in fieldsets. */
function buildFields(host: HTMLElement): Record<StickFieldKey, HTMLInputElement> {
  const inputs = {} as Record<StickFieldKey, HTMLInputElement>;
  host.replaceChildren(
    ...STICK_FIELD_GROUPS.map((group) => {
      const fieldset = document.createElement('fieldset');
      const legend = document.createElement('legend');
      legend.textContent = group.legend;
      fieldset.append(legend);
      for (const field of group.fields) {
        const id = `stick-${field.key}`;
        const label = document.createElement('label');
        label.htmlFor = id;
        label.textContent = field.label;
        if (field.unit) {
          const unit = document.createElement('span');
          unit.className = 'unit';
          unit.textContent = ` (${field.unit})`;
          label.append(unit);
        }
        const input = document.createElement('input');
        input.id = id;
        input.name = field.key;
        input.type = 'number';
        input.step = String(field.step);
        // Spin-button range and hint for assistive tech. The form is `novalidate`, so the
        // panel's own messages (which state the limits) report a value outside it.
        input.min = String(field.min);
        input.max = String(field.max);
        input.inputMode = 'decimal';
        input.disabled = true;
        input.setAttribute('aria-describedby', `${id}-error`);
        const error = document.createElement('p');
        error.id = `${id}-error`;
        error.className = 'error';
        error.hidden = true;
        const row = document.createElement('div');
        row.className = 'field';
        row.append(label, input, error);
        fieldset.append(row);
        inputs[field.key] = input; // accessible name: the label with its unit, "Length (mm)"
      }
      return fieldset;
    }),
  );
  return inputs;
}

function errorElement(input: HTMLInputElement): HTMLElement {
  return document.getElementById(`${input.id}-error`)!;
}

/**
 * Draws the stick to scale: its plan (length × width, rounded ends) and, below it, its edge
 * (length × thickness). 1 user unit = 1 mm, shrunk only if the stick would not fit.
 */
function drawStick(plan: SVGRectElement, edge: SVGRectElement, def: StickDefinition): void {
  const { width, plan: planHeight, gap, edge: edgeHeight, pad } = DRAWING;
  const scale = Math.min(
    1,
    (width - 2 * pad) / def.lengthMm,
    planHeight / def.widthMm,
    edgeHeight / def.thicknessMm,
  );
  const length = def.lengthMm * scale;
  const x = (width - length) / 2;
  const w = def.widthMm * scale;
  const r = def.endRadiusMm * scale;
  setRect(plan, x, pad + (planHeight - w) / 2, length, w, r);
  const t = def.thicknessMm * scale;
  setRect(edge, x, pad + planHeight + gap + (edgeHeight - t) / 2, length, t, 0);
}

function setRect(rect: SVGRectElement, x: number, y: number, w: number, h: number, r: number) {
  rect.setAttribute('x', x.toFixed(2));
  rect.setAttribute('y', y.toFixed(2));
  rect.setAttribute('width', w.toFixed(2));
  rect.setAttribute('height', h.toFixed(2));
  rect.setAttribute('rx', r.toFixed(2));
}

function requireElement<T extends Element>(
  selector: string,
  type: abstract new (...args: never[]) => T,
): T {
  const element = document.querySelector(selector);
  if (!(element instanceof type)) {
    throw new Error(`StickPhysics: ${selector} not found`);
  }
  return element;
}
