import { describe, expect, it } from 'vitest';
import {
  STICK_LIMITS,
  STICK_PRESETS,
  createStickDefinition,
  stickDefinitionToSI,
  type StickDefinition,
} from '../sim/stick-definition';
import { mapStickToSim } from '../sim/stick-mapping';
import {
  STICK_FIELDS,
  fieldMax,
  fieldName,
  formValuesFor,
  humanizeError,
  presetIdOf,
  readStickForm,
  summarizeStick,
  type StickFieldKey,
} from './stick-form';

const { standard, jumbo, mini } = STICK_PRESETS;

describe('stick form fields', () => {
  it('cover every numeric property of a definition, once each', () => {
    const keys = STICK_FIELDS.map((f) => f.key).sort();
    const expected = Object.keys(standard)
      .filter((k) => k !== 'name')
      .sort();
    expect(keys).toEqual(expected);
  });

  it('name fields with their units', () => {
    const byKey = Object.fromEntries(STICK_FIELDS.map((f) => [f.key, fieldName(f)]));
    expect(byKey.lengthMm).toBe('Length (mm)');
    expect(byKey.densityKgPerM3).toBe('Density (kg/m³)');
    expect(byKey.youngsModulusGPa).toBe("Young's modulus (GPa)");
    expect(byKey.restitution).toBe('Restitution');
  });

  it('tighten the max of a field another one bounds, while that one is in range', () => {
    const field = (key: StickFieldKey) => STICK_FIELDS.find((f) => f.key === key)!;
    const values = formValuesFor(standard);
    expect(fieldMax(field('endRadiusMm'), values)).toBe(5); // half the 10 mm width
    expect(fieldMax(field('kineticFriction'), values)).toBe(0.4); // μs
    expect(fieldMax(field('lengthMm'), values)).toBe(300);
    // Out of range or not a number: back to the field's own limit.
    expect(fieldMax(field('endRadiusMm'), { ...values, widthMm: '40' })).toBe(15);
    expect(fieldMax(field('kineticFriction'), { ...values, staticFriction: 'x' })).toBe(2);
  });

  it('carry the definition limits as min and max (#41)', () => {
    for (const field of STICK_FIELDS) {
      expect({ min: field.min, max: field.max }).toEqual(STICK_LIMITS[field.key]);
    }
  });
});

/** Reads the form as if the user typed `typed` into the fields filled from `base`. */
function typeInto(base: StickDefinition, typed: Partial<Record<StickFieldKey, string>>) {
  const values = { ...formValuesFor(base), ...typed };
  return readStickForm(values, base, new Set(Object.keys(typed) as StickFieldKey[]));
}

describe('readStickForm', () => {
  it('returns the applied stick itself when nothing was edited', () => {
    for (const preset of [standard, jumbo, mini]) {
      const result = typeInto(preset, {});
      expect(result.errors).toEqual({});
      expect(result.definition).toBe(preset);
      expect(presetIdOf(result.definition!)).toBeDefined();
    }
  });

  it('applies edited values on top of the applied stick as a custom stick', () => {
    const { definition, errors } = typeInto(jumbo, { lengthMm: ' 130 ', youngsModulusGPa: '10.5' });
    expect(errors).toEqual({});
    expect(definition).toMatchObject({
      name: 'Custom',
      lengthMm: 130,
      youngsModulusGPa: 10.5,
      widthMm: jumbo.widthMm,
    });
    expect(presetIdOf(definition!)).toBeUndefined();
  });

  it('gives back the preset when the edits make one', () => {
    const custom = typeInto(standard, { lengthMm: '130' }).definition!;
    expect(typeInto(custom, { lengthMm: '114' }).definition).toBe(standard);
  });

  it('keeps the ends round when only the width changes', () => {
    expect(typeInto(standard, { widthMm: '6' }).definition?.endRadiusMm).toBe(3);
    expect(typeInto(standard, { widthMm: '6', endRadiusMm: '1' }).definition?.endRadiusMm).toBe(1);
  });

  it('keeps round ends round across successive width edits of a custom stick', () => {
    const wide = typeInto(standard, { widthMm: '12' }).definition!;
    expect(wide.endRadiusMm).toBe(6);
    // Back to the preset's width, and on to another: the untouched end radius follows.
    expect(typeInto(wide, { widthMm: '10' }).definition).toBe(standard);
    expect(typeInto(wide, { widthMm: '14' }).definition?.endRadiusMm).toBe(7);
  });

  it('keeps an end radius the user typed, even if it equals the current one', () => {
    const def = typeInto(standard, { widthMm: '12', endRadiusMm: '5' }).definition;
    expect(def).toMatchObject({ widthMm: 12, endRadiusMm: 5 });
  });

  it('asks for a number in empty or non-numeric fields', () => {
    const { definition, errors } = typeInto(standard, { lengthMm: '', densityKgPerM3: 'abc' });
    expect(definition).toBeUndefined();
    expect(errors).toEqual({ lengthMm: 'Enter a number.', densityKgPerM3: 'Enter a number.' });
  });

  it('puts stickSimulationErrors messages next to the field they are about', () => {
    const narrow = createStickDefinition({ widthMm: 4 });
    const { definition, errors } = typeInto(narrow, {
      lengthMm: '-5',
      thicknessMm: '4.5', // in range, but thicker than the 4 mm width
      kineticFriction: '0.5', // above μs = 0.4
      restitution: '1.5',
    });
    expect(definition).toBeUndefined();
    expect(errors.lengthMm).toBe('Length must be between 40 and 300 mm.');
    expect(errors.thicknessMm).toBe(
      'Thickness must not exceed width (the stick bends about its thin axis).',
    );
    expect(errors.widthMm).toBeUndefined(); // not edited
    expect(errors.kineticFriction).toBe('Kinetic friction μk must be between 0 and 0.4.');
    expect(errors.restitution).toBe('Restitution must be between 0 and 0.9.');
  });

  it('shows a cross-field error on the field the user edited', () => {
    const thick = createStickDefinition({ thicknessMm: 4 });
    expect(typeInto(thick, { widthMm: '3.5' }).errors).toEqual({
      widthMm: 'Thickness must not exceed width (the stick bends about its thin axis).',
    });
    expect(typeInto(standard, { widthMm: '12', endRadiusMm: '7' }).errors).toEqual({
      endRadiusMm: 'End radius must be between 0 and 6 mm.', // half the new width
    });
  });

  it("refuses the issue's out-of-range examples, stating the limits", () => {
    const { definition, errors } = typeInto(standard, {
      lengthMm: '1e9',
      youngsModulusGPa: '1e9',
      thicknessMm: '0.01',
    });
    expect(definition).toBeUndefined();
    expect(errors).toEqual({
      lengthMm: 'Length must be between 40 and 300 mm.',
      youngsModulusGPa: "Young's modulus must be between 2 and 30 GPa.",
      thicknessMm: 'Thickness must be between 0.5 and 5 mm.',
    });
  });

  it('refuses a stick too stiff to simulate, on the fields the user edited', () => {
    // A 4 mm birch stick is fine at 114 mm, too stiff at 40 mm (at most 3.1 mm there).
    const thick = createStickDefinition({ thicknessMm: 4 });
    const message =
      "Thickness must be at most 3.1 mm for this length, Young's modulus and density, or the " +
      'stick is too stiff for the simulation to run stably.';
    const { definition, errors } = typeInto(thick, { lengthMm: '40' });
    expect(definition).toBeUndefined();
    expect(errors).toEqual({ lengthMm: message });
    // Its thickness limit, typed in, is accepted.
    expect(typeInto(thick, { lengthMm: '40', thicknessMm: '3.1' }).errors).toEqual({});
  });
});

describe('humanizeError', () => {
  it('uses field labels and drops the "(got …)" suffix', () => {
    expect(humanizeError('youngsModulusGPa must be between 2 and 30 GPa (got 0)')).toBe(
      "Young's modulus must be between 2 and 30 GPa.",
    );
    expect(humanizeError('dampingRatio must be between 0 and 10 (got 11)')).toBe(
      'Damping ratio ζ must be between 0 and 10.',
    );
  });
});

describe('summarizeStick', () => {
  it('shows mass, EI and segments from mapStickToSim', () => {
    // Standard stick: ρ·L·w·t = 650 · 0.114 · 0.01 · 0.002 = 1.482 g; EI = 12e9 · 6.67e-12 = 0.08.
    const summary = summarizeStick(standard);
    expect(summary.dimensions).toBe('114 × 10 × 2 mm');
    expect(summary.mass).toBe('1.48 g');
    expect(summary.bendingStiffness).toBe('0.08 N·m²');
    const { segmentCount } = mapStickToSim(standard); // never hard-coded: #21 may change it
    const segmentMm = Number(
      ((stickDefinitionToSI(standard).length / segmentCount) * 1000).toPrecision(3),
    );
    expect(summary.segments).toBe(`${segmentCount} × ${segmentMm} mm`);
  });

  it('formats small values without exponents', () => {
    expect(summarizeStick(mini).bendingStiffness).toMatch(/^0\.0\d+ N·m²$/);
  });
});
