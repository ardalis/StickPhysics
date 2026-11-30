// #122: the X-Wing arms and holds by friction alone for 5 s at play damping, on #14's five
// perturbed layouts (as designed, spacing ±0.1 mm, jitter ±1e-9), built as `DemoScene` builds it
// (`xWingDesign`, loaded by `WeaveLoader`). Headless; sim units.
//
// Measured further (the plan, `docs/plans/2026-11-30-issue-122-x-wing-bomb.md`): of #84's 20
// layouts, 19 arm; 15 of those hold still, and in 4 a contact slips once during the hold
// (12–18 cm/s) and catches again. Every load-bearing contact uses ≤ 0.77 of its friction, under
// the woven bomb's 0.8 margin, which is checked here as for the woven bomb.
import { describeArmAndHold } from './testing/woven-bomb-hold';
import { WEAVE_PERTURBATION_GROUPS, perturbedDesign } from './testing/woven-bombs';
import { energyToSim } from './units';
import { xWingDesign } from './weave';

describeArmAndHold(WEAVE_PERTURBATION_GROUPS.hold, {
  bomb: { label: 'X-Wing', design: (p) => perturbedDesign(xWingDesign(), p) },
  minStored: energyToSim(0.08), // measured 106–172 mJ
  minLoadBearing: 9, // its nine crossings
});
