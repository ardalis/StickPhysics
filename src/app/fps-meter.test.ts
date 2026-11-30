import { describe, expect, it } from 'vitest';
import { FpsMeter } from './fps-meter';

describe('FpsMeter', () => {
  it('reports nothing until a full window has passed', () => {
    const meter = new FpsMeter(0.5);
    for (let i = 0; i < 29; i++) meter.record(1 / 60);
    expect(meter.fps).toBeUndefined();
    meter.record(1 / 60);
    expect(meter.fps).toBeCloseTo(60, 6);
  });

  it('averages frame times within a window and ignores invalid ones', () => {
    const meter = new FpsMeter(1);
    meter.record(0);
    meter.record(Number.NaN);
    meter.record(-1);
    for (let i = 0; i < 10; i++) meter.record(0.05); // 20 fps for 0.5 s
    for (let i = 0; i < 5; i++) meter.record(0.1); // 10 fps for 0.5 s
    expect(meter.fps).toBeCloseTo(15, 6);
  });

  it('counts the time of frames that drew nothing, but not the frames (#44)', () => {
    const meter = new FpsMeter(0.5);
    for (let i = 0; i < 30; i++) meter.record(1 / 60, i % 3 === 0); // every third frame drew
    expect(meter.fps).toBeCloseTo(20, 6);
  });

  it('reads 0 over a window in which nothing drew', () => {
    const meter = new FpsMeter(0.5);
    for (let i = 0; i < 30; i++) meter.record(1 / 60);
    for (let i = 0; i < 30; i++) meter.record(1 / 60, false);
    expect(meter.fps).toBe(0);
  });

  it('rejects a non-positive window', () => {
    expect(() => new FpsMeter(0)).toThrow(RangeError);
  });
});
