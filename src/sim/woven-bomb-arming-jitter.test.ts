// #84: the rest of the 20-layout set (±0.1 mm spacing with jitter, and 1e-6 jitter) arms within a
// bound. `woven-bomb-robustness.test.ts` arms and holds the others. See `testing/woven-bombs.ts`.
import { describeArming } from './testing/woven-bomb-arming';
import { OTHER_WEAVE_PERTURBATIONS } from './testing/woven-bombs';

describeArming(OTHER_WEAVE_PERTURBATIONS);
