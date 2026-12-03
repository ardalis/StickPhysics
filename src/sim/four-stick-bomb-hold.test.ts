// #120: the 4-stick bomb arms and holds by friction alone for 5 s at play damping, on #14's five
// perturbed layouts (as designed, spacing ±0.1 mm, jitter ±1e-9), built as `DemoScene` builds it
// (`fourStickDesign`, its sticks at `fourStickDefinition`'s raised friction, loaded by
// `WeaveLoader`). Headless; sim units.
//
// Measured further (the plan, `docs/plans/2026-12-03-issue-120-four-stick-bomb.md`): of #84's 20
// layouts, 19 arm in 2.3–2.9 s with 146–157 mJ stored, and one is still settling at the bound.
import { describeArmAndHold } from './testing/woven-bomb-hold';
import { WEAVE_PERTURBATION_GROUPS, perturbedDesign } from './testing/woven-bombs';
import { energyToSim } from './units';
import { fourStickDesign } from './weave';

describeArmAndHold(WEAVE_PERTURBATION_GROUPS.hold, {
  bomb: { label: '4-stick bomb', design: (p) => perturbedDesign(fourStickDesign(), p) },
  minStored: energyToSim(0.1), // measured 146–157 mJ
  minLoadBearing: 6, // its six crossings
});
