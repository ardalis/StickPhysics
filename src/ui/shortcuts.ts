/**
 * Keyboard shortcuts for the simulation controls (#11). Pure functions, so the mapping is unit
 * tested without a DOM; `sim-controls.ts` attaches them to the page.
 */

export type ShortcutAction =
  'toggle-play' | 'step' | 'reset' | 'save' | 'slower' | 'faster' | 'toggle-overlay';

/** The parts of a `KeyboardEvent` the mapping needs. */
export interface KeyInput {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
}

/** Shortcut keys as `aria-keyshortcuts` values, also used for the on-screen hint. */
export const SHORTCUT_KEYS: Readonly<Record<ShortcutAction, string>> = Object.freeze({
  'toggle-play': 'Space K',
  step: '.',
  reset: 'R',
  save: 'S',
  slower: '[',
  faster: ']',
  'toggle-overlay': 'D',
});

/** The action for a key press, or undefined. Shortcuts never take Ctrl, Alt or Meta. */
export function shortcutFor(input: KeyInput): ShortcutAction | undefined {
  if (input.ctrlKey || input.altKey || input.metaKey) return undefined;
  switch (input.key) {
    case ' ':
    case 'k':
    case 'K':
      return 'toggle-play';
    case '.':
      return 'step';
    case 'r':
    case 'R':
      return 'reset';
    case 's':
    case 'S':
      return 'save';
    case '[':
      return 'slower';
    case ']':
      return 'faster';
    case 'd':
    case 'D':
      return 'toggle-overlay';
    default:
      return undefined;
  }
}

/** Slow-motion presets that `[` and `]` move between. */
export const TIME_SCALE_PRESETS: readonly number[] = Object.freeze([0.05, 0.1, 0.25, 0.5, 1]);

/** The next preset below (`-1`) or above (`+1`) `current`, staying at the ends. */
export function nextTimeScale(current: number, direction: -1 | 1): number {
  const presets = TIME_SCALE_PRESETS;
  const EPS = 1e-9;
  if (direction > 0) return presets.find((p) => p > current + EPS) ?? presets[presets.length - 1]!;
  return [...presets].reverse().find((p) => p < current - EPS) ?? presets[0]!;
}
