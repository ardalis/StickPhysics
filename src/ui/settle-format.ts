/**
 * What the Build panel says about Settle (#67): the running time while settling and how it
 * ended. Pure functions, unit tested without a DOM.
 */
import type { SettleOutcome } from '../sim/scene-settler';
import { RELAXED_ENERGY } from '../sim/relaxed-energy';
import { formatSpeed } from './debug-overlay';

export { RELAXED_ENERGY };

/** "Settling… 1.2 s", shown next to the progress bar (one decimal, so it changes 10× a second). */
export function formatSettling(seconds: number): string {
  return `Settling… ${Math.max(0, seconds).toFixed(1)} s`;
}

/**
 * The status message for how a Settle ended. `label` names the fastest stick (e.g. "Stick 3"),
 * if known. `storedEnergy` (sim energy), given for a woven scene, adds a hint when the weave
 * settled relaxed: under {@link RELAXED_ENERGY}, it holds no tension.
 */
export function settleOutcomeMessage(
  outcome: SettleOutcome,
  label?: string,
  storedEnergy?: number,
): string {
  const time = `${outcome.seconds.toFixed(1)} s`;
  if (outcome.settled) {
    const settled = `Settled after ${time}. Reset simulation returns to this settled state.`;
    return storedEnergy !== undefined && storedEnergy < RELAXED_ENERGY
      ? `${settled} This layout relaxed: the sticks hold no tension, so it will not explode.`
      : settled;
  }
  const who = label
    ? `${label} was still moving at ${formatSpeed(outcome.maxSpeed)}`
    : 'still moving';
  return (
    `Did not settle within ${time}: ${who}. The layout may be unstable or overlapping, ` +
    'so nothing was saved. Back to building to change it.'
  );
}

/**
 * The Explosion panel's status line once the woven bomb has finished loading (#84): empty when it
 * armed (the bomb itself shows that), that its sticks slipped apart when it came to rest relaxed
 * (#143), otherwise that it did not come to rest, naming the fastest stick (`label`) if known.
 */
export function wovenBombOutcomeMessage(outcome: SettleOutcome, label?: string): string {
  if (outcome.settled) return '';
  if (outcome.relaxed) return WOVEN_BOMB_RELAXED;
  const who = label
    ? `${label} was still moving at ${formatSpeed(outcome.maxSpeed)}`
    : 'it was still moving';
  return (
    `The bomb did not come to rest within ${outcome.seconds.toFixed(1)} s (${who}), so it is ` +
    'not armed and may not hold. Reset loads it again.'
  );
}

/**
 * The Explosion panel's status line while the woven bomb settles out of sight (#131, outside
 * debug mode). It stays the same until loading ends, so the live region announces it once.
 */
export const WOVEN_BOMB_PREPARING = 'Preparing the bomb…';

/** The Explosion panel's status line once a bomb prepared out of sight is armed (#131). */
export const WOVEN_BOMB_ARMED = 'The bomb is armed: poke it or lower the friction to set it off.';

/** The Explosion panel's status line once a woven bomb's sticks slipped apart while loading (#143). */
export const WOVEN_BOMB_RELAXED =
  'The sticks slipped apart while loading: this bomb does not hold with these settings, so it ' +
  'is not armed. Reset loads it again.';

/** The Explosion panel's status line while the woven bomb loads again after a Reset. */
export const WOVEN_BOMB_RELOADING = 'Loading the bomb again…';
