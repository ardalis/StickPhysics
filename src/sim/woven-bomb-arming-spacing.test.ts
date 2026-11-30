// #84: the woven bomb arms within a bound under ±0.05 mm spacing with every jitter, the layouts
// where it used to rock on its middle row and never come to rest (+0.05 mm with +1e-9 jitter, on
// the old 2 m and the current 10 m ground). See `testing/woven-bombs.ts`.
import { describeArming } from './testing/woven-bomb-arming';
import { WEAVE_PERTURBATION_GROUPS } from './testing/woven-bombs';

describeArming(WEAVE_PERTURBATION_GROUPS.halfSpacing);
