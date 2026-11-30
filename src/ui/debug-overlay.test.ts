import { describe, expect, it } from 'vitest';
import type { SimStats } from '../sim/sim-controller';
import { energyToSim } from '../sim/units';
import { formatMillijoules, formatOverlayRows } from './debug-overlay';

const STATS: SimStats = {
  time: 1.5,
  frameCount: 360,
  playing: true,
  timeScale: 0.5,
  simSpeed: 0.4987,
  isBehind: false,
  bodyCount: 2,
  contactCount: 1,
  kineticEnergy: energyToSim(0.00123), // 1.23 mJ
  elasticEnergy: undefined,
};

const values = (rows: ReturnType<typeof formatOverlayRows>) =>
  Object.fromEntries(rows.map((r) => [r.id, r.value]));

describe('formatOverlayRows', () => {
  it('shows every overlay value, with elastic energy n/a until a source is set', () => {
    expect(values(formatOverlayRows(STATS, 59.6))).toEqual({
      fps: '60',
      time: '1.500 s',
      speed: '0.50×',
      bodies: '2',
      contacts: '1',
      kinetic: '1.23 mJ',
      elastic: 'n/a',
    });
  });

  it('shows elastic energy, paused and behind states', () => {
    const v = values(
      formatOverlayRows({ ...STATS, elasticEnergy: energyToSim(0.02), isBehind: true }, 30),
    );
    expect(v.elastic).toBe('20 mJ');
    expect(v.speed).toBe('0.50× (behind)');
    expect(values(formatOverlayRows({ ...STATS, playing: false }, 30)).speed).toBe('paused');
  });

  it('shows "idle" when nothing was drawn (render on demand, #44)', () => {
    expect(values(formatOverlayRows(STATS, 0)).fps).toBe('idle');
    expect(values(formatOverlayRows(undefined, 0)).fps).toBe('idle');
    expect(values(formatOverlayRows(STATS, 0.1)).fps).toBe('idle'); // one draw in 10 s
    expect(values(formatOverlayRows(STATS, 2)).fps).toBe('2');
  });

  it('shows dashes before the simulation starts', () => {
    expect(new Set(Object.values(values(formatOverlayRows(undefined, undefined))))).toEqual(
      new Set(['—']),
    );
  });
});

describe('formatMillijoules', () => {
  it('converts sim energy to mJ with three significant figures', () => {
    expect(formatMillijoules(0)).toBe('0 mJ');
    expect(formatMillijoules(energyToSim(1.23456e-6))).toBe('0.00123 mJ');
    expect(formatMillijoules(energyToSim(0.5))).toBe('500 mJ');
    expect(formatMillijoules(energyToSim(2.8e-15))).toBe('< 0.001 mJ'); // no '2.8e-12'
  });
});
