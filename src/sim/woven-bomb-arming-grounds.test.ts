// #84 and #83: something as incidental as the ground slab's size used to decide whether the woven
// bomb armed (it changes the ground contacts' last bits). These layouts never armed on these
// grounds before ADR 001's Baumgarte amendment; they must arm within the bound now.
import { describeArming } from './testing/woven-bomb-arming';
import { weavePerturbation } from './testing/woven-bombs';

/** The issue's case (+0.05 mm, +1e-9), which never armed on the old 2 m ground. */
describeArming([weavePerturbation(0.005, 1e-9)], { groundHalfSize: 100 });
/** A layout that never armed on the 4 m ground (one #83 found kept the bomb creeping). */
describeArming([weavePerturbation(0, -1e-9)], { groundHalfSize: 200 });
/** Two layouts that never armed on a 20 m ground. */
describeArming([weavePerturbation(-0.005, 0), weavePerturbation(0.01, 1e-6)], {
  groundHalfSize: 1000,
});
