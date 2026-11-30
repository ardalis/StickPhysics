import { describe, expect, it } from 'vitest';
import { formatSettling, settleOutcomeMessage, wovenBombOutcomeMessage } from './settle-format';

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
