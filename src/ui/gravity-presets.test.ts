import { describe, expect, it } from 'vitest';
import { MOON_GRAVITY_SI, STANDARD_GRAVITY_SI } from '../sim/units';
import { GRAVITY_PRESETS, gravityForPreset, gravityPresetFor } from './gravity-presets';

describe('gravity presets', () => {
  it('lists Earth first, then Moon, then Custom', () => {
    expect(GRAVITY_PRESETS.map((p) => p.label)).toEqual(['Earth', 'Moon', 'Custom']);
  });

  it('names the default gravity Earth and 1.62 m/s² Moon', () => {
    expect(gravityPresetFor(STANDARD_GRAVITY_SI)).toBe('earth');
    expect(gravityPresetFor(9.81)).toBe('earth');
    expect(gravityPresetFor(MOON_GRAVITY_SI)).toBe('moon');
    expect(gravityPresetFor(1.62)).toBe('moon');
  });

  it('names any other gravity Custom', () => {
    expect(gravityPresetFor(9.8)).toBe('custom');
    expect(gravityPresetFor(9.82)).toBe('custom');
    expect(gravityPresetFor(9.814)).toBe('custom');
    expect(gravityPresetFor(0)).toBe('custom');
    expect(gravityPresetFor(5)).toBe('custom');
    expect(gravityPresetFor(Number.NaN)).toBe('custom');
  });

  it('gives the gravity a preset sets, none for Custom', () => {
    expect(gravityForPreset('earth')).toBe(STANDARD_GRAVITY_SI);
    expect(gravityForPreset('moon')).toBe(MOON_GRAVITY_SI);
    expect(gravityForPreset('custom')).toBeUndefined();
    expect(gravityForPreset('mars')).toBeUndefined();
  });
});
