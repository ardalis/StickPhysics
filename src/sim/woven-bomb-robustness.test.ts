// #14's robustness check for the woven bomb preset (#15's `'basket-weave'`, loaded by
// `WeaveLoader`): a preset must not hold only for one exact float sequence. The basket weave is
// rebuilt as `DemoScene` builds it, with its crossing spacing moved by ±0.1 mm or every stick's
// x, z and yaw jittered by ±1e-9 (relative), and each one must arm (come to rest under the
// settling damping ratio) within a bound and then hold for 5 s at play damping, held by friction
// alone.
//
// Until #84 how long arming took was chaotic: 1.3–10.8 s or never, depending on the float path,
// as the weave kept rocking on its middle row. Lowering Jolt's Baumgarte factor (ADR 001's
// amendment) stops that. The rest of #84's 20-layout set, and other
// ground sizes, are armed in `woven-bomb-arming*.test.ts` (split so the files run in parallel).
import { describeArmAndHold } from './testing/woven-bomb-hold';
import { WEAVE_PERTURBATION_GROUPS } from './testing/woven-bombs';

/** The requested set (#14): as designed, ±0.1 mm spacing, ±1e-9 jitter. */
describeArmAndHold(WEAVE_PERTURBATION_GROUPS.hold);
