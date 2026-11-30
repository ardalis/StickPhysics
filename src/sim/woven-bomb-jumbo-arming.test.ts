// #99: the jumbo woven bomb arms within the bound under the rest of #84's 20-layout perturbation
// set (`woven-bomb-jumbo-hold.test.ts` arms and holds the others). See `testing/woven-bombs.ts`.
import { STICK_PRESETS } from './stick-definition';
import { describeArming } from './testing/woven-bomb-arming';
import {
  JUMBO_MIN_STORED,
  OTHER_WEAVE_PERTURBATIONS,
  WEAVE_PERTURBATION_GROUPS,
} from './testing/woven-bombs';

describeArming([...WEAVE_PERTURBATION_GROUPS.halfSpacing, ...OTHER_WEAVE_PERTURBATIONS], {
  definition: STICK_PRESETS.jumbo,
  minStored: JUMBO_MIN_STORED,
});
