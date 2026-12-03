import { describe, expect, it } from 'vitest';
import { energyToSim } from '../sim/units';
import {
  RELAXED_ENERGY,
  formatSettling,
  settleOutcomeMessage,
  WOVEN_BOMB_RELAXED,
  wovenBombOutcomeMessage,
} from './settle-format';

describe('formatSettling', () => {
  it('shows the running time to a tenth of a second', () => {
    expect(formatSettling(0)).toBe('Settling… 0.0 s');
    expect(formatSettling(1.23)).toBe('Settling… 1.2 s');
    expect(formatSettling(-0.01)).toBe('Settling… 0.0 s');
  });
});

describe('settleOutcomeMessage', () => {
  it('says a settled structure was saved for Reset', () => {
    const message = settleOutcomeMessage({
      settled: true,
      seconds: 1.94,
      maxSpeed: 0.001,
      fastestStick: 0,
    });
    expect(message).toBe('Settled after 1.9 s. Reset simulation returns to this settled state.');
  });

  it('says when a settled weave relaxed and holds no tension (#78, #49)', () => {
    const outcome = { settled: true, seconds: 1.1, maxSpeed: 0, fastestStick: 0 };
    const relaxed = settleOutcomeMessage(outcome, undefined, energyToSim(0.0001));
    expect(relaxed).toMatch(/^Settled after 1\.1 s\./);
    expect(relaxed).toContain('This layout relaxed: the sticks hold no tension');
    // A tensioned weave (the basket stores about 118 mJ) gets no hint, nor does a plain scene.
    expect(settleOutcomeMessage(outcome, undefined, energyToSim(0.118))).not.toContain('relaxed');
    expect(settleOutcomeMessage(outcome)).not.toContain('relaxed');
    expect(RELAXED_ENERGY).toBe(energyToSim(0.001));
  });

  it('says clearly that an unsettled structure did not settle, which stick moved, and how fast', () => {
    const message = settleOutcomeMessage(
      { settled: false, seconds: 10, maxSpeed: 1.2, fastestStick: 2 },
      'Stick 3',
    );
    expect(message).toMatch(
      /^Did not settle within 10\.0 s: Stick 3 was still moving at 12 mm\/s\./,
    );
    expect(message).toContain('nothing was saved');
  });

  it('still reports a failed settle without a stick to name', () => {
    const message = settleOutcomeMessage({
      settled: false,
      seconds: 10,
      maxSpeed: 1,
      fastestStick: undefined,
    });
    expect(message).toMatch(/^Did not settle within 10\.0 s: still moving\./);
  });
});

describe('wovenBombOutcomeMessage', () => {
  it('says nothing when the bomb armed', () => {
    expect(
      wovenBombOutcomeMessage({ settled: true, seconds: 3.3, maxSpeed: 0.01, fastestStick: 0 }),
    ).toBe('');
  });

  it('says a bomb that did not come to rest is not armed, which stick moved, and how fast', () => {
    const message = wovenBombOutcomeMessage(
      { settled: false, seconds: 10, maxSpeed: 1.2, fastestStick: 3 },
      'column-1',
    );
    expect(message).toMatch(
      /^The bomb did not come to rest within 10\.0 s \(column-1 was still moving at 12 mm\/s\)/,
    );
    expect(message).toContain('not armed');
    expect(message).toContain('Reset loads it again');
  });

  it('says a bomb whose sticks slipped apart while loading is not armed (#143)', () => {
    const message = wovenBombOutcomeMessage(
      { settled: false, relaxed: true, seconds: 4.3, maxSpeed: 0.01, fastestStick: 2 },
      'column-1',
    );
    expect(message).toBe(WOVEN_BOMB_RELAXED);
    expect(message).toMatch(/^The sticks slipped apart while loading/);
    expect(message).toContain('not armed');
    expect(message).toContain('Reset loads it again');
  });

  it('still reports it without a stick to name', () => {
    expect(
      wovenBombOutcomeMessage({
        settled: false,
        seconds: 10,
        maxSpeed: 1,
        fastestStick: undefined,
      }),
    ).toMatch(/\(it was still moving\)/);
  });
});
