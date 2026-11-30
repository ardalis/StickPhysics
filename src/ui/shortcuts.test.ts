import { describe, expect, it } from 'vitest';
import { nextTimeScale, shortcutFor, type KeyInput } from './shortcuts';

const key = (k: string, mods: Partial<KeyInput> = {}): KeyInput => ({
  key: k,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  ...mods,
});

describe('shortcutFor', () => {
  it.each([
    [' ', 'toggle-play'],
    ['k', 'toggle-play'],
    ['K', 'toggle-play'],
    ['.', 'step'],
    ['r', 'reset'],
    ['S', 'save'],
    ['[', 'slower'],
    [']', 'faster'],
    ['d', 'toggle-overlay'],
  ])('maps %j to %s', (k, action) => {
    expect(shortcutFor(key(k))).toBe(action);
  });

  it('ignores other keys and any key with Ctrl, Alt or Meta (browser shortcuts)', () => {
    expect(shortcutFor(key('x'))).toBeUndefined();
    expect(shortcutFor(key('ArrowLeft'))).toBeUndefined();
    expect(shortcutFor(key('r', { ctrlKey: true }))).toBeUndefined();
    expect(shortcutFor(key('s', { metaKey: true }))).toBeUndefined();
    expect(shortcutFor(key('d', { altKey: true }))).toBeUndefined();
  });
});

describe('nextTimeScale', () => {
  it('moves between presets and stops at the ends', () => {
    expect(nextTimeScale(1, -1)).toBe(0.5);
    expect(nextTimeScale(0.5, -1)).toBe(0.25);
    expect(nextTimeScale(0.05, -1)).toBe(0.05);
    expect(nextTimeScale(0.05, 1)).toBe(0.1);
    expect(nextTimeScale(1, 1)).toBe(1);
  });

  it('snaps an in-between slider value to the neighbouring preset', () => {
    expect(nextTimeScale(0.35, -1)).toBe(0.25);
    expect(nextTimeScale(0.35, 1)).toBe(0.5);
  });
});
