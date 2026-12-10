import { hasSharedScene } from '../app/share-link';
import type { ScenePreset } from '../sim/scene-presets';

/**
 * First-time help (#112), the parts without a DOM: whether to greet a visitor, where the welcome
 * dialog's starting points lead, and the hint each scene shows under the Scene select.
 * `help.ts` builds the dialog from these.
 */

/** `localStorage` key set once the visitor has closed the welcome dialog. */
export const WELCOME_SEEN_KEY = 'stickphysics.welcome-seen';

/** The parts of `Storage` this module uses. */
export type WelcomeStorage = Pick<Storage, 'getItem' | 'setItem'>;

/**
 * The page's `localStorage`, or undefined where reading it throws (blocked site data, some
 * private windows) or there is none.
 */
export function pageStorage(): WelcomeStorage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether the page should open the welcome dialog by itself: not after the visitor closed it
 * once, and not on a share link (`#scene=`), whose visitor came for that scene (a starting point
 * would replace it). Without storage every visit is a first visit.
 */
export function shouldShowWelcome(storage: WelcomeStorage | undefined, hash: string): boolean {
  if (hasSharedScene(hash)) return false;
  try {
    return storage?.getItem(WELCOME_SEEN_KEY) !== '1';
  } catch {
    return true;
  }
}

/** Remembers that the welcome was seen; does nothing where storage fails. */
export function markWelcomeSeen(storage: WelcomeStorage | undefined): void {
  try {
    storage?.setItem(WELCOME_SEEN_KEY, '1');
  } catch {
    // Quota, blocked storage: the dialog shows again next visit, which is harmless.
  }
}

export interface StartingPoint {
  readonly preset: ScenePreset;
  readonly label: string;
  readonly description: string;
}

/** The welcome dialog's starting points, in order. */
export const STARTING_POINTS: readonly StartingPoint[] = Object.freeze([
  Object.freeze({
    preset: 'three-point-bend',
    label: 'Bend and release a stick',
    description: 'Press points hold one stick bent. Remove one and watch it spring back.',
  }),
  Object.freeze({
    preset: 'basket-weave',
    label: 'Explode a stick bomb',
    description: 'A woven bomb, held together by friction. Poke it to set it off.',
  }),
  Object.freeze({
    preset: 'builder',
    label: 'Build your own',
    description: 'Place sticks, weave them over and under, settle, then trigger.',
  }),
] satisfies StartingPoint[]);

const MODE_HINTS: Readonly<Record<ScenePreset, string>> = Object.freeze({
  drop: 'A stick drops onto the surface. Choose another scene to bend a stick, explode a bomb or build one.',
  'three-point-bend':
    'Press points hold the stick bent. Remove one (click it, or press its number) to release it.',
  'basket-weave':
    'Friction holds the woven sticks bent. Turn on the Poke tool and click where sticks cross, or lower the friction, to set it off.',
  arrowhead:
    'Three sticks fan out from the tip, with two sticks woven across them. Turn on the Poke tool and click where sticks cross, or lower the friction, to set it off.',
  'x-wing':
    'Three sticks cross at their middles, with a stick woven across their tops and one across their bottoms. Turn on the Poke tool and click the middle, where the three sticks cross, or lower the friction, to set it off.',
  'four-stick':
    'Four sticks, each crossing the other three. This bomb’s sticks grip twice as hard as the Stick panel’s, which this simulation needs to hold it. Turn on the Poke tool and click the middle of the stick across the top, or lower the friction, to set it off.',
  builder:
    'Add sticks and drag them into place, weave crossings over and under, then Settle. Trigger it like a woven bomb.',
  'block-tower':
    'A tower of 54 wooden blocks. Turn on the Poke tool and click blocks to push them out along their length, one at a time, without knocking it over, or use Pull a block under Explosion triggers to play with the keyboard.',
});

/** What to do next in `preset`'s scene, shown under the Scene select. */
export function modeHint(preset: ScenePreset): string {
  return MODE_HINTS[preset];
}
