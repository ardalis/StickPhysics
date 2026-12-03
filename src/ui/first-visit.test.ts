import { describe, expect, it } from 'vitest';
import { FOUR_STICK_FRICTION_FACTOR } from '../sim/four-stick-friction';
import { SCENE_PRESETS, isScenePreset, type ScenePreset } from '../sim/scene-presets';
import {
  STARTING_POINTS,
  WELCOME_SEEN_KEY,
  markWelcomeSeen,
  modeHint,
  shouldShowWelcome,
  type WelcomeStorage,
} from './first-visit';

function memoryStorage(): WelcomeStorage & { items: Map<string, string> } {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
  };
}

const throwingStorage: WelcomeStorage = {
  getItem: () => {
    throw new DOMException('blocked', 'SecurityError');
  },
  setItem: () => {
    throw new DOMException('full', 'QuotaExceededError');
  },
};

describe('shouldShowWelcome', () => {
  it('shows on a first visit and not after the welcome was seen', () => {
    const storage = memoryStorage();
    expect(shouldShowWelcome(storage, '')).toBe(true);
    markWelcomeSeen(storage);
    expect(storage.items.get(WELCOME_SEEN_KEY)).toBe('1');
    expect(shouldShowWelcome(storage, '')).toBe(false);
  });

  it('shows every visit without storage, or when storage throws', () => {
    expect(shouldShowWelcome(undefined, '')).toBe(true);
    expect(shouldShowWelcome(throwingStorage, '')).toBe(true);
  });

  it('does not open over a share link', () => {
    expect(shouldShowWelcome(memoryStorage(), '#scene=abc')).toBe(false);
  });

  it('shows for other hashes', () => {
    expect(shouldShowWelcome(memoryStorage(), '#top')).toBe(true);
  });
});

describe('markWelcomeSeen', () => {
  it('never throws', () => {
    expect(() => markWelcomeSeen(throwingStorage)).not.toThrow();
    expect(() => markWelcomeSeen(undefined)).not.toThrow();
  });
});

describe('STARTING_POINTS', () => {
  it('offers bending, the woven bomb and the builder, in that order', () => {
    expect(STARTING_POINTS.map((p) => [p.label, p.preset])).toEqual([
      ['Bend and release a stick', 'three-point-bend'],
      ['Explode a stick bomb', 'basket-weave'],
      ['Build your own', 'builder'],
    ]);
    for (const p of STARTING_POINTS) expect(isScenePreset(p.preset)).toBe(true);
  });
});

describe('modeHint', () => {
  it.each(Object.keys(SCENE_PRESETS) as ScenePreset[])('has a hint for %s', (preset) => {
    expect(modeHint(preset).length).toBeGreaterThan(20);
  });

  it('says how much harder the 4-stick bomb’s sticks grip (#120)', () => {
    // The hint cannot import the factor (it loads before the Jolt chunk): change both together.
    expect(FOUR_STICK_FRICTION_FACTOR).toBe(2);
    expect(modeHint('four-stick')).toContain('twice as hard');
  });
});
