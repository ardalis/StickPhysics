import { describe, expect, it, vi } from 'vitest';
import {
  AIM_OPACITY,
  PokeStrike,
  STRIKE_STANDOFF,
  STRIKE_TIMING,
  followThrough,
} from './poke-strike';

const T = STRIKE_TIMING;

/** Runs `strike` frame by frame (60 Hz) from `from` to `to`, returning each frame. */
function run(strike: PokeStrike, from: number, to: number, step = 1000 / 60) {
  const frames = [];
  for (let t = from; t <= to; t += step) {
    strike.update(t);
    frames.push({ t, ...strike.frame });
  }
  return frames;
}

describe('PokeStrike', () => {
  it('is hidden and idle until aimed', () => {
    const strike = new PokeStrike();
    expect(strike.update(0)).toBe(false);
    expect(strike.frame.opacity).toBe(0);
    expect(strike.current).toBe('hidden');
  });

  it('fades in translucent at the aim standoff, then stops changing (render on demand)', () => {
    const strike = new PokeStrike();
    strike.aim(0);
    expect(strike.update(16)).toBe(true);
    strike.update(T.aimMs + 1);
    expect(strike.frame.standoff).toBeCloseTo(STRIKE_STANDOFF.aim, 9);
    expect(strike.frame.opacity).toBeCloseTo(AIM_OPACITY, 9);
    expect(strike.frame.ringOpacity).toBeCloseTo(1, 9);
    expect(strike.update(T.aimMs + 50)).toBe(false);
    expect(strike.update(5000)).toBe(false);
  });

  it('draws back and turns solid on a press', () => {
    const strike = new PokeStrike();
    strike.aim(0);
    strike.update(200);
    strike.press(200);
    strike.update(200 + T.windUpMs);
    expect(strike.current).toBe('pressed');
    expect(strike.frame.standoff).toBeCloseTo(STRIKE_STANDOFF.windUp, 9);
    expect(strike.frame.opacity).toBeCloseTo(1, 9);
  });

  it('fires the contact once, on the first frame the thrust reaches the stick', () => {
    const strike = new PokeStrike();
    strike.press(0);
    strike.update(200);
    const onContact = vi.fn();
    expect(strike.release(200, 0.5, onContact)).toBe(true);
    const frames = run(strike, 200, 2000);
    expect(onContact).toHaveBeenCalledTimes(1);
    expect(strike.contacts).toBe(1);
    expect(strike.strikes).toBe(1);
    expect(strike.lastThrustMs).toBeGreaterThanOrEqual(T.thrustMs);
    // Never before the thrust's length; on the first frame at or after it.
    const contactFrame = frames.find((f) => f.phase === 'pushing')!;
    expect(contactFrame.t).toBeGreaterThanOrEqual(200 + T.thrustMs);
    expect(contactFrame.t).toBeLessThan(200 + T.thrustMs + 1000 / 60);
    // While striking, the tip only closes in, and is never past the surface.
    const thrust = frames.filter((f) => f.phase === 'striking').map((f) => f.standoff);
    for (let i = 1; i < thrust.length; i++) expect(thrust[i]!).toBeLessThanOrEqual(thrust[i - 1]!);
    for (const s of thrust) expect(s).toBeGreaterThan(0);
    // Then it pushes in, pulls back and goes, and asks for no more draws.
    expect(Math.min(...frames.map((f) => f.standoff))).toBeCloseTo(-followThrough(0.5), 9);
    expect(strike.current).toBe('hidden');
    expect(strike.update(3000)).toBe(false);
  });

  it('crosses several phases on one late frame and still fires the contact once', () => {
    const strike = new PokeStrike();
    const onContact = vi.fn();
    strike.release(0, 1, onContact);
    strike.update(10_000);
    expect(onContact).toHaveBeenCalledTimes(1);
    expect(strike.current).toBe('hidden');
  });

  it('a keyboard poke (nothing aimed) appears solid, drawn back, and strikes', () => {
    const strike = new PokeStrike();
    strike.release(0, 0, () => {});
    strike.update(0);
    expect(strike.current).toBe('striking');
    expect(strike.frame.standoff).toBeCloseTo(STRIKE_STANDOFF.windUp, 9);
    expect(strike.frame.opacity).toBe(1);
  });

  it('a cancel before contact (a pinch) never pokes; after contact the push stands', () => {
    const before = new PokeStrike();
    const never = vi.fn();
    before.press(0);
    before.release(100, 1, never);
    before.update(100 + T.thrustMs / 2);
    before.cancel(100 + T.thrustMs / 2);
    run(before, 100 + T.thrustMs / 2, 2000);
    expect(never).not.toHaveBeenCalled();
    expect(before.current).toBe('hidden');

    const after = new PokeStrike();
    const once = vi.fn();
    after.release(0, 1, once);
    after.update(T.thrustMs + 5);
    after.cancel(T.thrustMs + 5);
    expect(after.current).toBe('pushing');
    run(after, T.thrustMs + 5, 2000);
    expect(once).toHaveBeenCalledTimes(1);
  });

  it('cancelling a press fades it out without a strike', () => {
    const strike = new PokeStrike();
    strike.press(0);
    strike.update(50);
    strike.cancel(50);
    run(strike, 50, 50 + T.fadeMs + 20);
    expect(strike.current).toBe('hidden');
    expect(strike.strikes).toBe(0);
  });

  it('waits out a strike before another press or release', () => {
    const strike = new PokeStrike();
    const first = vi.fn();
    strike.release(0, 0, first);
    expect(strike.press(10)).toBe(false);
    const second = vi.fn();
    expect(strike.release(10, 0, second)).toBe(false);
    run(strike, 0, 2000);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
  });

  it('aims again after the strike when asked to during it (the mouse is still on a stick)', () => {
    const strike = new PokeStrike();
    strike.release(0, 0, () => {});
    strike.aim(20);
    run(strike, 0, 2000);
    expect(strike.current).toBe('aiming');
    expect(strike.frame.opacity).toBeCloseTo(AIM_OPACITY, 9);
  });

  it('hiding during a strike lets it finish but does not aim again', () => {
    const strike = new PokeStrike();
    const once = vi.fn();
    strike.aim(0);
    strike.release(0, 0, once);
    strike.aim(10);
    strike.hide(20);
    run(strike, 0, 2000);
    expect(once).toHaveBeenCalledTimes(1);
    expect(strike.current).toBe('hidden');
  });

  it('with reduced motion pokes on release, does not travel, and fades', () => {
    const strike = new PokeStrike({ reducedMotion: true });
    strike.aim(0);
    strike.update(0);
    expect(strike.frame.opacity).toBeCloseTo(AIM_OPACITY, 9);
    strike.press(10);
    const onContact = vi.fn();
    strike.release(20, 1, onContact);
    expect(onContact).toHaveBeenCalledTimes(1);
    expect(strike.lastThrustMs).toBe(0);
    const frames = run(strike, 20, 2000);
    for (const f of frames) expect(f.standoff === 0 || f.phase === 'hidden').toBe(true);
    expect(strike.current).toBe('hidden');
  });

  it('reset hides at once, never pokes, and asks for one draw to clear it', () => {
    const strike = new PokeStrike();
    const never = vi.fn();
    strike.release(0, 0, never);
    strike.update(10);
    strike.reset();
    expect(strike.update(20)).toBe(true);
    expect(strike.frame.opacity).toBe(0);
    run(strike, 20, 2000);
    expect(never).not.toHaveBeenCalled();
  });
});

describe('PokeStrike after contact', () => {
  it('rests on the surface while the poke travels, then eases in', () => {
    const strike = new PokeStrike();
    strike.release(0, 1, () => {});
    strike.update(T.thrustMs);
    expect(strike.current).toBe('pushing');
    strike.update(T.thrustMs + T.contactHoldMs - 1);
    expect(strike.frame.standoff).toBe(-0);
    // Just after the hold it has barely moved (an eased start, not the fastest part).
    strike.update(T.thrustMs + T.contactHoldMs + 10);
    expect(-strike.frame.standoff).toBeLessThan(0.1 * followThrough(1));
    strike.update(T.thrustMs + T.contactHoldMs + T.pushMs);
    expect(strike.frame.standoff).toBeCloseTo(-followThrough(1), 9);
  });

  it('reports a failing poke without throwing out of the frame', () => {
    const strike = new PokeStrike();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    strike.release(0, 0, () => {
      throw new Error('boom');
    });
    expect(() => strike.update(T.thrustMs)).not.toThrow();
    expect(error).toHaveBeenCalledTimes(1);
    expect(strike.contacts).toBe(1);
    error.mockRestore();
  });

  it('follows a change of the reduced motion preference', () => {
    const strike = new PokeStrike();
    strike.reducedMotion = true;
    const onContact = vi.fn();
    strike.release(0, 0, onContact);
    expect(onContact).toHaveBeenCalledTimes(1);
  });
});

describe('followThrough', () => {
  it('grows with the impulse and is clamped to the slider range', () => {
    expect(followThrough(0)).toBeCloseTo(0.0005, 9);
    expect(followThrough(1)).toBeCloseTo(0.0015, 9);
    // Never through a 2 mm stick.
    expect(followThrough(1)).toBeLessThan(0.002);
    expect(followThrough(0.5)).toBeGreaterThan(followThrough(0.25));
    expect(followThrough(-3)).toBe(followThrough(0));
    expect(followThrough(9)).toBe(followThrough(1));
    expect(followThrough(Number.NaN)).toBe(followThrough(0));
  });
});
