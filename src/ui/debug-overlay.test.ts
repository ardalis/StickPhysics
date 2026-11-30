import { describe, expect, it } from 'vitest';
import type { SimStats, StabilityReport } from '../sim/sim-controller';
import { energyToSim } from '../sim/units';
import {
  formatFriction,
  formatHolding,
  formatMillijoules,
  formatOverlayRows,
  formatSettled,
} from './debug-overlay';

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
  stability: undefined,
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
      settled: '—',
      friction: '—',
      holding: '—',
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

describe('stability rows (#13)', () => {
  const report: StabilityReport = {
    settled: false,
    restingFor: 0,
    maxSpeed: 0.123,
    restSpeed: 0.05,
    friction: { loadedContacts: 9, maxUtilization: 0.374, nearSlipping: 0, holdingFriction: 0.149 },
  };

  it('shows whether the structure has settled', () => {
    expect(formatSettled(report)).toBe('no (1.2 mm/s)');
    expect(formatSettled({ ...report, maxSpeed: 31 })).toBe('no (0.310 m/s)');
    expect(formatSettled({ ...report, settled: true, restingFor: 2.34 })).toBe('yes (2.3 s)');
    expect(formatSettled({ ...report, maxSpeed: 0.01 })).toBe('settling');
  });

  it('shows the predicted holding threshold (#15)', () => {
    expect(formatHolding(report)).toBe('μ 0.15');
    expect(formatHolding(undefined)).toBe('—');
    expect(formatHolding({ ...report, friction: { ...report.friction, holdingFriction: 0 } })).toBe(
      '—',
    );
  });

  it('shows the highest friction use and the contacts near slipping', () => {
    expect(formatFriction(report)).toBe('max 0.37');
    expect(formatFriction({ ...report, friction: { ...report.friction, nearSlipping: 2 } })).toBe(
      'max 0.37 · 2 near slip',
    );
    expect(formatFriction({ ...report, friction: { ...report.friction, loadedContacts: 0 } })).toBe(
      'no contacts',
    );
  });

  it('shows the rows in the overlay', () => {
    const v = values(formatOverlayRows({ ...STATS, stability: report }, 60));
    expect(v.settled).toBe('no (1.2 mm/s)');
    expect(v.friction).toBe('max 0.37');
  });
});
