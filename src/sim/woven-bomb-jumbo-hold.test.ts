// #99: the woven bomb with jumbo sticks (150 × 18 × 1.8 mm). On the standard layout (9 segments,
// crossings 50 mm apart) it never came to rest: each 18 mm crossing covered a joint of the other
// stick's 16.7 mm segments, and the slivers of contact past the joint chattered at the friction
// limit (≈ 37 Hz, the outer sticks' tips rolling). Woven on 7 segments (21.4 mm) with crossings
// 3 segments (64.3 mm) apart (`wovenSegmentCount`, `wovenBombSpacing`), it must arm and hold under
// #14's requested perturbations, as the standard bomb does (`woven-bomb-robustness.test.ts`).
import { STICK_PRESETS } from './stick-definition';
import { describeArmAndHold } from './testing/woven-bomb-hold';
import { JUMBO_MIN_STORED, WEAVE_PERTURBATION_GROUPS } from './testing/woven-bombs';

describeArmAndHold(WEAVE_PERTURBATION_GROUPS.hold, {
  definition: STICK_PRESETS.jumbo,
  minStored: JUMBO_MIN_STORED,
  // One per crossing (measured 9); the old layout's split crossings had 20.
  maxLoadBearing: 12,
});
