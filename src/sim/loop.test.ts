import { describe, expect, it } from 'vitest';
import { FixedStepLoop, type FixedStepLoopOptions } from './loop';
import { FRAME_DT } from './world';

const DISPLAY_60HZ = 1 / 60;

function counted(options: Partial<FixedStepLoopOptions> = {}) {
  const counter = { steps: 0 };
  const loop = new FixedStepLoop({
    frameDt: FRAME_DT,
    step: () => counter.steps++,
    ...options,
  });
  return { loop, counter };
}

describe('FixedStepLoop stepping', () => {
  it('runs exactly four 1/240 s frames per 60 Hz display frame', () => {
    const { loop, counter } = counted();
    const perTick: number[] = [];
    for (let i = 0; i < 600; i++) perTick.push(loop.advance(DISPLAY_60HZ).steps);

    expect(new Set(perTick)).toEqual(new Set([4]));
    expect(counter.steps).toBe(2400); // 10 s of sim time
    expect(loop.isBehind).toBe(false);
  });

  it('carries the fractional remainder to the next call', () => {
    const { loop } = counted();
    // 144 Hz display: 240/144 = 1.67 frames per tick, so ticks alternate 1 and 2 steps.
    let steps = 0;
    for (let i = 0; i < 144; i++) steps += loop.advance(1 / 144).steps;

    expect(steps).toBe(240);
  });

  it('decouples sim time from the display rate', () => {
    const at30 = counted();
    const at120 = counted();
    for (let i = 0; i < 30; i++) at30.loop.advance(1 / 30);
    for (let i = 0; i < 120; i++) at120.loop.advance(1 / 120);

    expect(at30.counter.steps).toBe(240);
    expect(at120.counter.steps).toBe(240);
  });

  it('scales sim time by timeScale (slow motion)', () => {
    const { loop, counter } = counted({ timeScale: 0.5 });
    for (let i = 0; i < 60; i++) loop.advance(DISPLAY_60HZ);
    expect(counter.steps).toBe(120);

    loop.timeScale = 0;
    loop.advance(1);
    expect(counter.steps).toBe(120);

    expect(() => (loop.timeScale = -1)).toThrow(RangeError);
    expect(() => (loop.timeScale = Number.NaN)).toThrow(RangeError);
  });

  it('treats negative and non-finite elapsed time as zero', () => {
    const { loop, counter } = counted();
    loop.advance(-1);
    loop.advance(Number.NaN);
    loop.advance(Number.POSITIVE_INFINITY);
    expect(counter.steps).toBe(0);
  });

  it('clamps a long gap (tab switch) to maxTickSeconds and drops the rest', () => {
    const { loop, counter } = counted({ maxStepsPerTick: 1000, maxTickSeconds: 0.25 });
    const tick = loop.advance(10);
    expect(counter.steps).toBe(60); // 0.25 s, not 10 s
    expect(tick.droppedSeconds).toBeCloseTo(9.75, 9);
    expect(loop.isBehind).toBe(true);
    // The gap counts as elapsed wall time: 0.25 s simulated in 10 s.
    expect(loop.simSpeed).toBeCloseTo(0.025, 9);
  });
});

describe('FixedStepLoop under overload', () => {
  it('caps steps per call and drops the backlog instead of carrying it', () => {
    const { loop, counter } = counted({ maxStepsPerTick: 8 });

    const slow = loop.advance(0.1); // 24 frames due
    expect(slow.steps).toBe(8);
    expect(slow.droppedSeconds).toBeCloseTo(16 * FRAME_DT, 12);
    expect(loop.isBehind).toBe(true);

    // The next normal frame runs the normal 4 steps: no catch-up spiral.
    const next = loop.advance(DISPLAY_60HZ);
    expect(next.steps).toBe(4);
    expect(loop.isBehind).toBe(false);
    expect(counter.steps).toBe(12);
    expect(loop.droppedSeconds).toBeCloseTo(16 * FRAME_DT, 12);
  });

  it('stops at the wall-clock budget, always running at least one step', () => {
    // Each step "takes" 10 ms on a fake clock; the budget is 25 ms.
    let clock = 0;
    const loop = new FixedStepLoop({
      frameDt: FRAME_DT,
      step: () => (clock += 0.01),
      budgetSeconds: 0.025,
      now: () => clock,
    });

    expect(loop.advance(DISPLAY_60HZ).steps).toBe(3);

    const tiny = new FixedStepLoop({
      frameDt: FRAME_DT,
      step: () => (clock += 1),
      budgetSeconds: 0.001,
      now: () => clock,
    });
    expect(tiny.advance(DISPLAY_60HZ).steps).toBe(1);
  });

  it('drops the backlog when the budget, not the cap, ends a call', () => {
    // 30 ms per step and a 25 ms budget: one step per 1/60 s display frame, a quarter of real time.
    let clock = 0;
    const loop = new FixedStepLoop({
      frameDt: FRAME_DT,
      step: () => (clock += 0.03),
      budgetSeconds: 0.025,
      now: () => clock,
    });
    for (let i = 0; i < 60; i++) {
      const tick = loop.advance(DISPLAY_60HZ);
      expect(tick.steps).toBe(1);
      expect(tick.droppedSeconds).toBeCloseTo(3 * FRAME_DT, 12);
      expect(loop.isBehind).toBe(true);
    }
    expect(loop.simSpeed).toBeCloseTo(0.25, 6);
  });

  it('caps fast-forward (timeScale > 1) at maxStepsPerTick', () => {
    const { loop } = counted({ timeScale: 4, maxStepsPerTick: 8 });
    const tick = loop.advance(DISPLAY_60HZ); // 16 frames due
    expect(tick.steps).toBe(8);
    expect(tick.droppedSeconds).toBeCloseTo(8 * FRAME_DT, 12);
  });

  it('runs slower than real time at a steady rate when steps are too expensive', () => {
    // Simulates the ADR 001 case: the machine can only afford ~1/3 of real time. Every display
    // frame takes 50 ms of wall time, and the cap allows 4 frames (1/60 s of sim time).
    const { loop, counter } = counted({ maxStepsPerTick: 4, speedWindowSeconds: 0.5 });
    const perTick: number[] = [];
    for (let i = 0; i < 100; i++) perTick.push(loop.advance(0.05).steps); // 5 s wall time

    expect(new Set(perTick)).toEqual(new Set([4]));
    expect(counter.steps).toBe(400);
    expect(loop.simSpeed).toBeCloseTo(1 / 3, 6);
  });
});

describe('FixedStepLoop.simSpeed', () => {
  it('is 0 before any time passes, then tracks the effective ratio', () => {
    const { loop } = counted();
    expect(loop.simSpeed).toBe(0);

    for (let i = 0; i < 60; i++) loop.advance(DISPLAY_60HZ);
    expect(loop.simSpeed).toBeCloseTo(1, 6);

    const slowMotion = counted({ timeScale: 0.1 }).loop;
    for (let i = 0; i < 60; i++) slowMotion.advance(DISPLAY_60HZ);
    // 0.1 × 1/60 s is 0.4 frames per tick and only whole frames run, so a 0.5 s window can be
    // off by up to one frame: FRAME_DT / 0.5 s ≈ 0.008.
    expect(Math.abs(slowMotion.simSpeed - 0.1)).toBeLessThan(FRAME_DT / 0.5);
  });

  it('reset() forgets accumulated time and measurements', () => {
    const { loop, counter } = counted();
    loop.advance(1 / 300); // 0.8 frames accumulated
    loop.reset();
    loop.advance(1 / 300);
    expect(counter.steps).toBe(0);
    expect(loop.simSpeed).toBe(0);
    expect(loop.droppedSeconds).toBe(0);
  });
});

describe('FixedStepLoop.alpha (#30)', () => {
  it('is the fraction of the next frame accumulated, and 0 after reset', () => {
    const { loop } = counted();
    expect(loop.alpha).toBe(0);
    loop.advance(0.5 * FRAME_DT);
    expect(loop.alpha).toBeCloseTo(0.5, 12);
    loop.advance(0.75 * FRAME_DT); // 1.25 frames: one runs, 0.25 is left
    expect(loop.alpha).toBeCloseTo(0.25, 12);
    loop.reset();
    expect(loop.alpha).toBe(0);
  });

  it('advances smoothly in slow motion, a new frame every 5 display frames at 0.05×', () => {
    const { loop, counter } = counted({ timeScale: 0.05 });
    const alphas: number[] = [];
    for (let i = 0; i < 10; i++) {
      loop.advance(DISPLAY_60HZ);
      alphas.push(loop.alpha);
    }
    expect(counter.steps).toBe(2);
    // 0.05 × 1/60 s is 0.2 of a 1/240 s frame per display frame.
    expect(alphas.map((a) => Number(a.toFixed(6)))).toEqual([
      0.2, 0.4, 0.6, 0.8, 0, 0.2, 0.4, 0.6, 0.8, 0,
    ]);
  });

  it('stays below 1 when the backlog is dropped', () => {
    const { loop } = counted({ maxStepsPerTick: 2 });
    loop.advance(10.5 * FRAME_DT);
    expect(loop.alpha).toBeGreaterThanOrEqual(0);
    expect(loop.alpha).toBeLessThan(1);
    expect(loop.alpha).toBeCloseTo(0.5, 9);
  });
});

describe('FixedStepLoop options', () => {
  it('rejects invalid configuration', () => {
    const step = () => {};
    expect(() => new FixedStepLoop({ step, frameDt: 0 })).toThrow(RangeError);
    expect(() => new FixedStepLoop({ step, frameDt: FRAME_DT, maxStepsPerTick: 0 })).toThrow(
      RangeError,
    );
    expect(() => new FixedStepLoop({ step, frameDt: FRAME_DT, budgetSeconds: 0.01 })).toThrow(
      /now/,
    );
    expect(() => new FixedStepLoop({ step, frameDt: FRAME_DT, timeScale: -1 })).toThrow(RangeError);
  });
});
