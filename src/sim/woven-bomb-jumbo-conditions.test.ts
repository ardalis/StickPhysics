// #99: the jumbo woven bomb, as designed, arms within the bound on every surface, at low and high
// gravity, and on smaller and larger ground slabs (#83, #84: incidental changes like these used to
// decide whether a woven bomb armed).
import { STICK_PRESETS } from './stick-definition';
import { describeArming } from './testing/woven-bomb-arming';
import { JUMBO_MIN_STORED, weavePerturbation } from './testing/woven-bombs';

const asDesigned = [weavePerturbation(0, 0)];
const jumbo = { definition: STICK_PRESETS.jumbo, minStored: JUMBO_MIN_STORED };

describeArming(asDesigned, { ...jumbo, surface: 'wood-floor' });
describeArming(asDesigned, { ...jumbo, surface: 'carpet' });
describeArming(asDesigned, { ...jumbo, gravitySI: 1.62 });
describeArming(asDesigned, { ...jumbo, gravitySI: 24.79 });
describeArming(asDesigned, { ...jumbo, groundHalfSize: 100 });
describeArming(asDesigned, { ...jumbo, groundHalfSize: 1000 });
