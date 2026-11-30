/**
 * What the Build panel says about Settle (#67): the running time while settling and how it
 * ended. Pure functions, unit tested without a DOM.
 */
import type { SettleOutcome } from '../sim/scene-settler';
import { formatSpeed } from './debug-overlay';

/** "Settling… 1.2 s", shown next to the progress bar (one decimal, so it changes 10× a second). */
export function formatSettling(seconds: number): string {
  return `Settling… ${Math.max(0, seconds).toFixed(1)} s`;
}

/**
 * The status message for how a Settle ended. `label` names the fastest stick (e.g. "Stick 3"),
 * if known.
 */
export function settleOutcomeMessage(outcome: SettleOutcome, label?: string): string {
  const time = `${outcome.seconds.toFixed(1)} s`;
  if (outcome.settled) {
    return `Settled after ${time}. Reset simulation returns to this settled state.`;
  }
  const who = label
    ? `${label} was still moving at ${formatSpeed(outcome.maxSpeed)}`
    : 'still moving';
  return (
    `Did not settle within ${time}: ${who}. The layout may be unstable or overlapping, ` +
    'so nothing was saved. Back to building to change it.'
  );
}
