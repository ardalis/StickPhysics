import { describe, expect, it } from 'vitest';
import {
  BIRCH_MATERIAL,
  DEFAULT_STICK,
  STICK_PRESETS,
  createStickDefinition,
  gpaToPascals,
  mergeStickDefinition,
  mmToMetres,
  stickDefinitionErrors,
  stickDefinitionToSI,
  validateStickDefinition,
  type StickDefinition,
} from './stick-definition';
import { relativeError } from './testing/helpers';

// Closed-form values are computed exactly here, so floating-point rounding is the only error.
const EXACT = 1e-12;

describe('stick presets', () => {
  it.each([
    ['standard', 114, 10, 2],
    ['jumbo', 150, 18, 1.8],
    ['mini', 65, 6, 1.5],
  ] as const)('%s is %d × %d × %d mm birch with fully rounded ends', (id, l, w, t) => {
    const def = STICK_PRESETS[id];
    expect(def).toMatchObject({ lengthMm: l, widthMm: w, thicknessMm: t, endRadiusMm: w / 2 });
    expect(def).toMatchObject(BIRCH_MATERIAL);
    expect(stickDefinitionErrors(def)).toEqual([]);
    expect(Object.isFrozen(def)).toBe(true);
  });

  it('defaults to the standard stick and birch values', () => {
    expect(DEFAULT_STICK).toBe(STICK_PRESETS.standard);
    expect(BIRCH_MATERIAL).toEqual({
      densityKgPerM3: 650,
      youngsModulusGPa: 12,
      dampingRatio: 0.05,
      staticFriction: 0.4,
      kineticFriction: 0.3,
      restitution: 0.3,
    });
  });
});

describe('real-world → SI conversion', () => {
  it('converts mm and GPa', () => {
    expect(mmToMetres(114)).toBeCloseTo(0.114, 15);
    expect(mmToMetres(1.8)).toBeCloseTo(0.0018, 15);
    expect(gpaToPascals(12)).toBe(12e9);
  });

  it('converts every field of a definition', () => {
    const si = stickDefinitionToSI(STICK_PRESETS.jumbo);
    expect(si.length).toBeCloseTo(0.15, 15);
    expect(si.width).toBeCloseTo(0.018, 15);
    expect(si.thickness).toBeCloseTo(0.0018, 15);
    expect(si.endRadius).toBeCloseTo(0.009, 15);
    expect(si.density).toBe(650);
    expect(si.youngsModulus).toBe(12e9);
    expect(si).toMatchObject({
      dampingRatio: 0.05,
      staticFriction: 0.4,
      kineticFriction: 0.3,
      restitution: 0.3,
    });
  });
});

describe('derived beam properties', () => {
  it('matches the standard stick values in ADR 001 (1.48 g, 6.67e-12 m⁴, 0.080 N·m²)', () => {
    const si = stickDefinitionToSI(STICK_PRESETS.standard);
    expect(si.mass * 1000).toBeCloseTo(1.482, 3); // g
    expect(si.secondMomentOfArea).toBeCloseTo(6.667e-12, 15);
    expect(si.bendingStiffness).toBeCloseTo(0.08, 6);
  });

  it.each(Object.entries(STICK_PRESETS))('%s: mass = ρLwt, I = wt³/12, EI = E·I', (_, def) => {
    const si = stickDefinitionToSI(def);
    const L = def.lengthMm / 1000;
    const w = def.widthMm / 1000;
    const t = def.thicknessMm / 1000;
    const I = (w * t ** 3) / 12;
    expect(relativeError(si.mass, def.densityKgPerM3 * L * w * t)).toBeLessThan(EXACT);
    expect(relativeError(si.secondMomentOfArea, I)).toBeLessThan(EXACT);
    expect(relativeError(si.bendingStiffness, def.youngsModulusGPa * 1e9 * I)).toBeLessThan(EXACT);
  });

  it('scales I with the cube of thickness and linearly with width', () => {
    const base = stickDefinitionToSI(DEFAULT_STICK);
    const thick = stickDefinitionToSI(createStickDefinition({ thicknessMm: 4 }));
    const wide = stickDefinitionToSI(createStickDefinition({ widthMm: 20 }));
    expect(thick.secondMomentOfArea / base.secondMomentOfArea).toBeCloseTo(8, 10);
    expect(wide.secondMomentOfArea / base.secondMomentOfArea).toBeCloseTo(2, 10);
  });
});

describe('createStickDefinition', () => {
  it('applies overrides on top of the standard stick and names it Custom', () => {
    const def = createStickDefinition({ lengthMm: 120, youngsModulusGPa: 10 });
    expect(def).toMatchObject({ name: 'Custom', lengthMm: 120, youngsModulusGPa: 10, widthMm: 10 });
    expect(Object.isFrozen(def)).toBe(true);
  });

  it('starts from another base and keeps a given name', () => {
    const def = createStickDefinition(
      { name: 'Stiff jumbo', youngsModulusGPa: 14 },
      STICK_PRESETS.jumbo,
    );
    expect(def).toMatchObject({ name: 'Stiff jumbo', lengthMm: 150, youngsModulusGPa: 14 });
  });

  it('keeps round ends round when the width changes', () => {
    expect(createStickDefinition({ widthMm: 14 }).endRadiusMm).toBe(7);
    expect(createStickDefinition({ widthMm: 14, endRadiusMm: 2 }).endRadiusMm).toBe(2);
  });

  it('clamps a non-round end radius to the new half-width', () => {
    const squarish = createStickDefinition({ endRadiusMm: 3 });
    expect(createStickDefinition({ widthMm: 4 }, squarish).endRadiusMm).toBe(2);
    expect(createStickDefinition({ widthMm: 12 }, squarish).endRadiusMm).toBe(3);
  });

  it('throws on invalid values', () => {
    expect(() => createStickDefinition({ lengthMm: -1 })).toThrow(RangeError);
  });
});

describe('mergeStickDefinition', () => {
  it('builds what createStickDefinition builds, without validating', () => {
    const overrides = { widthMm: 14, youngsModulusGPa: 10 };
    expect(mergeStickDefinition(overrides, STICK_PRESETS.mini)).toEqual(
      createStickDefinition(overrides, STICK_PRESETS.mini),
    );
    const invalid = mergeStickDefinition({ lengthMm: -1 });
    expect(invalid.lengthMm).toBe(-1);
    expect(stickDefinitionErrors(invalid)).not.toEqual([]);
  });
});

describe('validation', () => {
  const invalid: [string, Partial<StickDefinition>, string][] = [
    ['zero length', { lengthMm: 0 }, 'lengthMm'],
    ['NaN width', { widthMm: Number.NaN }, 'widthMm'],
    ['infinite thickness', { thicknessMm: Number.POSITIVE_INFINITY }, 'thicknessMm'],
    ['negative density', { densityKgPerM3: -650 }, 'densityKgPerM3'],
    ['zero modulus', { youngsModulusGPa: 0 }, 'youngsModulusGPa'],
    ['negative damping', { dampingRatio: -0.1 }, 'dampingRatio'],
    ['negative static μ', { staticFriction: -0.1, kineticFriction: 0 }, 'staticFriction'],
    ['kinetic μ above static μ', { kineticFriction: 0.5 }, 'kineticFriction'],
    ['restitution above 1', { restitution: 1.2 }, 'restitution'],
    ['end radius above half-width', { endRadiusMm: 6 }, 'endRadiusMm'],
    ['negative end radius', { endRadiusMm: -1 }, 'endRadiusMm'],
    ['thicker than wide', { thicknessMm: 12 }, 'thicknessMm'],
    ['ends longer than the stick', { lengthMm: 8 }, 'endRadiusMm'],
  ];

  it.each(invalid)('rejects %s', (_, overrides, field) => {
    const def = { ...DEFAULT_STICK, ...overrides };
    expect(stickDefinitionErrors(def).join(' ')).toContain(field);
    expect(() => validateStickDefinition(def)).toThrow(RangeError);
    expect(() => stickDefinitionToSI(def)).toThrow(RangeError);
  });

  it('reports every problem at once', () => {
    expect(stickDefinitionErrors({ ...DEFAULT_STICK, lengthMm: 0, restitution: 2 })).toHaveLength(
      3, // lengthMm, restitution, and the end radius no longer fits in a zero-length stick
    );
  });

  it('accepts square ends and zero damping, friction and restitution', () => {
    const def = {
      ...DEFAULT_STICK,
      endRadiusMm: 0,
      dampingRatio: 0,
      staticFriction: 0,
      kineticFriction: 0,
      restitution: 0,
    };
    expect(stickDefinitionErrors(def)).toEqual([]);
  });
});
