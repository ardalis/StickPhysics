import {
  STICK_LIMITS,
  STICK_PRESETS,
  createStickDefinition,
  mergeStickDefinition,
  type StickDefinition,
  type StickPresetId,
} from '../sim/stick-definition';
import { mapStickToSim, stickSimulationErrors } from '../sim/stick-mapping';

/**
 * The stick panel's form logic (#24), kept free of the DOM so Vitest can test it: the editable
 * fields, reading their text into a {@link StickDefinition}, the validation messages for each
 * field, and the derived values the panel shows. Values stay in the definition's real-world
 * units (mm, kg/m³, GPa); the simulation's units never appear here.
 */

/** The numeric properties of a stick definition the panel edits. */
export type StickFieldKey = Exclude<keyof StickDefinition, 'name'>;

export interface StickField {
  readonly key: StickFieldKey;
  /** Visible label, sentence case. Error messages use it in place of the property name. */
  readonly label: string;
  /** Unit shown after the label, if any. */
  readonly unit?: string;
  /** Spin-button step for the arrow keys. */
  readonly step: number;
  /**
   * The input's `min`/`max`, from `STICK_LIMITS` (#41). Some fields are also bounded by another
   * one (end radius ≤ width/2, μk ≤ μs, thickness ≤ width and the stiffness ceiling); the
   * validation messages cover those.
   */
  readonly min: number;
  readonly max: number;
}

export interface StickFieldGroup {
  readonly legend: string;
  readonly fields: readonly StickField[];
}

export const STICK_FIELD_GROUPS: readonly StickFieldGroup[] = Object.freeze([
  {
    legend: 'Size',
    fields: [
      { key: 'lengthMm', label: 'Length', unit: 'mm', step: 1, ...STICK_LIMITS.lengthMm },
      { key: 'widthMm', label: 'Width', unit: 'mm', step: 0.5, ...STICK_LIMITS.widthMm },
      {
        key: 'thicknessMm',
        label: 'Thickness',
        unit: 'mm',
        step: 0.1,
        ...STICK_LIMITS.thicknessMm,
      },
      {
        key: 'endRadiusMm',
        label: 'End radius',
        unit: 'mm',
        step: 0.5,
        ...STICK_LIMITS.endRadiusMm,
      },
    ],
  },
  {
    legend: 'Material',
    fields: [
      {
        key: 'densityKgPerM3',
        label: 'Density',
        unit: 'kg/m³',
        step: 10,
        ...STICK_LIMITS.densityKgPerM3,
      },
      {
        key: 'youngsModulusGPa',
        label: "Young's modulus",
        unit: 'GPa',
        step: 0.5,
        ...STICK_LIMITS.youngsModulusGPa,
      },
      { key: 'dampingRatio', label: 'Damping ratio ζ', step: 0.01, ...STICK_LIMITS.dampingRatio },
    ],
  },
  {
    legend: 'Contact',
    fields: [
      {
        key: 'staticFriction',
        label: 'Static friction μs',
        step: 0.01,
        ...STICK_LIMITS.staticFriction,
      },
      {
        key: 'kineticFriction',
        label: 'Kinetic friction μk',
        step: 0.01,
        ...STICK_LIMITS.kineticFriction,
      },
      { key: 'restitution', label: 'Restitution', step: 0.05, ...STICK_LIMITS.restitution },
    ],
  },
]);

export const STICK_FIELDS: readonly StickField[] = STICK_FIELD_GROUPS.flatMap((g) => g.fields);

/** The field's accessible name, e.g. "Length (mm)". */
export const fieldName = (field: StickField): string =>
  field.unit ? `${field.label} (${field.unit})` : field.label;

export type StickFormValues = Readonly<Record<StickFieldKey, string>>;

export interface StickFormResult {
  /**
   * The definition to apply: `base` itself if nothing was edited, the matching preset if the
   * edits make one, else a custom stick. Undefined if anything is invalid.
   */
  readonly definition: StickDefinition | undefined;
  /** One message per invalid field. */
  readonly errors: Readonly<Partial<Record<StickFieldKey, string>>>;
}

/** The text each field shows for `def`. */
export function formValuesFor(def: StickDefinition): StickFormValues {
  return Object.fromEntries(STICK_FIELDS.map((f) => [f.key, String(def[f.key])])) as Record<
    StickFieldKey,
    string
  >;
}

/**
 * Reads the fields' text as edits of `base` (the applied stick). Only the `edited` fields become
 * overrides for `createStickDefinition(overrides, base)`, so a new width with an untouched end
 * radius keeps round ends round, and a value the user typed is kept even if it equals `base`'s.
 */
export function readStickForm(
  values: StickFormValues,
  base: StickDefinition,
  edited: ReadonlySet<StickFieldKey>,
): StickFormResult {
  const errors: Partial<Record<StickFieldKey, string>> = {};
  const overrides: Partial<Record<StickFieldKey, number>> = {};
  for (const { key } of STICK_FIELDS) {
    const value = parseNumber(values[key]);
    if (value === undefined) errors[key] = 'Enter a number.';
    else if (edited.has(key)) overrides[key] = value;
  }

  const candidate = mergeStickDefinition(overrides, base);
  for (const message of stickSimulationErrors(candidate)) {
    // A message names its property first, and a cross-field rule names the other one too
    // ("thicknessMm must not exceed widthMm"): show it on the field(s) the user edited.
    const named = STICK_FIELDS.filter((f) => new RegExp(`\\b${f.key}\\b`).test(message));
    const editedNamed = named.filter((f) => edited.has(f.key));
    const targets = editedNamed.length > 0 ? editedNamed : named.slice(0, 1);
    for (const { key } of targets) {
      // An unparsable field keeps its own message.
      if (errors[key] === undefined) errors[key] = humanizeError(message);
    }
  }

  if (Object.keys(errors).length > 0) return { definition: undefined, errors };
  if (Object.keys(overrides).length === 0) return { definition: base, errors };
  const definition = createStickDefinition(overrides, base);
  return { definition: matchingPreset(definition) ?? definition, errors };
}

/**
 * The `max` the input for `field` should carry, given the text in every field: its limit, or the
 * other field's bound where that is tighter and in range (end radius ≤ width/2, μk ≤ μs), so the
 * spin button and assistive tech report the range the validation applies.
 */
export function fieldMax(field: StickField, values: StickFormValues): number {
  const bound = (key: StickFieldKey, factor: number) => {
    const value = parseNumber(values[key]);
    const { min, max } = STICK_LIMITS[key];
    return value !== undefined && value >= min && value <= max
      ? Math.min(field.max, value * factor)
      : field.max;
  };
  if (field.key === 'endRadiusMm') return bound('widthMm', 0.5);
  if (field.key === 'kineticFriction') return bound('staticFriction', 1);
  return field.max;
}

/** The preset with exactly `def`'s values, if there is one. */
export function matchingPreset(def: StickDefinition): StickDefinition | undefined {
  return PRESET_IDS.map((id) => STICK_PRESETS[id]).find((preset) =>
    STICK_FIELDS.every((f) => preset[f.key] === def[f.key]),
  );
}

/** Whether the fields' text describes `def` (numerically: "130.0" matches 130). */
export function formMatches(values: StickFormValues, def: StickDefinition): boolean {
  return STICK_FIELDS.every((f) => parseNumber(values[f.key]) === def[f.key]);
}

/**
 * Rewrites a `stickSimulationErrors` message for people: property names become field labels,
 * and the "(got …)" suffix goes, since the field shows the value.
 */
export function humanizeError(message: string): string {
  let text = message.replace(/\s*\(got [^)]*\)$/, '');
  // Longest keys first, so `kineticFriction` is not matched inside a longer name.
  const fields = [...STICK_FIELDS].sort((a, b) => b.key.length - a.key.length);
  for (const field of fields) {
    text = text.replaceAll(new RegExp(`\\b${field.key}\\b`, 'g'), (_match, offset: number) =>
      offset === 0 ? field.label : lowerFirst(field.label),
    );
  }
  return `${text}.`;
}

function lowerFirst(text: string): string {
  // Keep "Young's" capitalised: it is a name.
  return text.startsWith('Young') ? text : text.charAt(0).toLowerCase() + text.slice(1);
}

function parseNumber(text: string): number | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : undefined;
}

/** What the panel shows about a definition, computed through `mapStickToSim`. */
export interface StickSummary {
  /** "114 × 10 × 2 mm" */
  readonly dimensions: string;
  /** "1.48 g" */
  readonly mass: string;
  /** "0.0800 N·m²" */
  readonly bendingStiffness: string;
  /** "9 × 12.7 mm" (segment count × segment length) */
  readonly segments: string;
}

export function summarizeStick(def: StickDefinition): StickSummary {
  const params = mapStickToSim(def);
  const { si, segmentCount } = params;
  return {
    dimensions: `${def.lengthMm} × ${def.widthMm} × ${def.thicknessMm} mm`,
    mass: `${formatSignificant(si.mass * 1000)} g`,
    bendingStiffness: `${formatSignificant(si.bendingStiffness)} N·m²`,
    segments: `${segmentCount} × ${formatSignificant((si.length / segmentCount) * 1000)} mm`,
  };
}

/** Three significant figures, without exponent notation for the values a stick can have. */
function formatSignificant(value: number): string {
  if (value === 0) return '0';
  return Number(value.toPrecision(3)).toLocaleString('en-US', {
    maximumSignificantDigits: 3,
    useGrouping: false,
  });
}

export const PRESET_IDS = Object.keys(STICK_PRESETS) as StickPresetId[];

export function isPresetId(value: string): value is StickPresetId {
  return Object.hasOwn(STICK_PRESETS, value);
}

/** The preset `def` is, if it is one unchanged. */
export function presetIdOf(def: StickDefinition): StickPresetId | undefined {
  return PRESET_IDS.find((id) => STICK_PRESETS[id] === def);
}
