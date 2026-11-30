import { describe, expect, it } from 'vitest';
import { STICK_PRESETS, stickDefinitionToSI } from '../sim/stick-definition';
import { mapStickToSim } from '../sim/stick-mapping';
import {
  STICK_FIELDS,
  fieldName,
  formValuesFor,
  humanizeError,
  presetIdOf,
  readStickForm,
  summarizeStick,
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
});

describe('readStickForm', () => {
  it('returns the preset itself when nothing changed', () => {
    for (const preset of [standard, jumbo, mini]) {
      const result = readStickForm(formValuesFor(preset), preset);
      expect(result.errors).toEqual({});
      expect(result.definition).toBe(preset);
      expect(presetIdOf(result.definition!)).toBeDefined();
    }
  });

  it('applies edited values on top of the preset as a custom stick', () => {
    const values = { ...formValuesFor(jumbo), lengthMm: ' 130 ', youngsModulusGPa: '10.5' };
    const { definition, errors } = readStickForm(values, jumbo);
    expect(errors).toEqual({});
    expect(definition).toMatchObject({
      name: 'Custom',
      lengthMm: 130,
      youngsModulusGPa: 10.5,
      widthMm: jumbo.widthMm,
    });
    expect(presetIdOf(definition!)).toBeUndefined();
  });

  it('keeps the ends round when only the width changes', () => {
    const values = { ...formValuesFor(standard), widthMm: '6' };
    expect(readStickForm(values, standard).definition?.endRadiusMm).toBe(3);
    const explicit = { ...values, endRadiusMm: '1' };
    expect(readStickForm(explicit, standard).definition?.endRadiusMm).toBe(1);
  });

  it('asks for a number in empty or non-numeric fields', () => {
    const values = { ...formValuesFor(standard), lengthMm: '', densityKgPerM3: 'abc' };
    const { definition, errors } = readStickForm(values, standard);
    expect(definition).toBeUndefined();
    expect(errors).toEqual({ lengthMm: 'Enter a number.', densityKgPerM3: 'Enter a number.' });
  });

  it('puts stickDefinitionErrors messages next to the field they are about', () => {
    const values = {
      ...formValuesFor(standard),
      lengthMm: '-5',
      thicknessMm: '12', // thicker than the 10 mm width
      kineticFriction: '0.5', // above μs = 0.4
      restitution: '1.5',
    };
    const { definition, errors } = readStickForm(values, standard);
    expect(definition).toBeUndefined();
    expect(errors.lengthMm).toBe('Length must be more than 0.');
    expect(errors.thicknessMm).toBe(
      'Thickness must not exceed width (the stick bends about its thin axis).',
    );
    expect(errors.kineticFriction).toBe('Kinetic friction μk must be between 0 and 0.4.');
    expect(errors.restitution).toBe('Restitution must be between 0 and 1.');
  });

  it('reports a field that fails a cross-field rule', () => {
    const values = { ...formValuesFor(standard), lengthMm: '8' }; // shorter than the 2 × 5 mm ends
    expect(readStickForm(values, standard).errors).toEqual({
      endRadiusMm: 'End radius must be at most half of length.',
    });
  });
});

describe('humanizeError', () => {
  it('uses field labels and drops the "(got …)" suffix', () => {
    expect(humanizeError('youngsModulusGPa must be a positive finite number (got 0)')).toBe(
      "Young's modulus must be more than 0.",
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
