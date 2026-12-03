/**
 * When a weave at rest counts as relaxed (#78, #143). Its own module, free of Jolt, so the UI
 * (`settle-format.ts`) can import it without pulling the simulation into the main thread.
 */
import { energyToSim } from './units';

/**
 * Below this much stored energy a weave at rest holds no tension worth an explosion, sim energy
 * (1 mJ): it has relaxed. A tensioned 3 × 3 basket stores about 118 mJ; one with a crossing
 * flipped relaxes to under 0.1 mJ (#78). Every preset bomb that holds keeps at least 28 mJ once
 * loaded (the jumbo basket weave), and those whose sticks slip apart while loading (the Arrowhead
 * at low gravity or with mini sticks, the mini X-Wing) keep under 0.0001 mJ (#143).
 */
export const RELAXED_ENERGY = energyToSim(0.001);
