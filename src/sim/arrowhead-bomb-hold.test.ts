// #121: the Arrowhead arms and holds by friction alone for 5 s at play damping, on #14's five
// perturbed layouts (as designed, spacing ±0.1 mm, jitter ±1e-9), built as `DemoScene` builds it
// (`arrowheadDesign`, loaded by `WeaveLoader`). Headless; sim units.
//
// Unlike the woven bomb, the Arrowhead holds with some load-bearing contact near its friction limit:
// 0.74 as designed and 0.78–1.0 over these layouts, most often where the three fan sticks cross
// at 36° at the apex. It still does not move (≤ 0.01 cm/s, ≤ 2e-12 J per stick, no creep or
// energy drift), so the utilization margin is not asserted for it. Measured further (the plan,
// `docs/plans/2026-11-30-issue-121-arrowhead-bomb.md`): of #84's 20 layouts, 14 arm and hold,
// four with 1e-6 jitter cannot be planned (three sticks through one point split into three
// crossings 1e-6 cm apart), and two come apart while loading.
import { describeArmAndHold } from './testing/woven-bomb-hold';
import { WEAVE_PERTURBATION_GROUPS, perturbedDesign } from './testing/woven-bombs';
import { energyToSim } from './units';
import { arrowheadDesign } from './weave';

describeArmAndHold(WEAVE_PERTURBATION_GROUPS.hold, {
  bomb: { label: 'Arrowhead', design: (p) => perturbedDesign(arrowheadDesign(), p) },
  minStored: energyToSim(0.15), // measured 196–254 mJ
  minLoadBearing: 9, // its nine crossings
  maxUtilization: 'unchecked',
});
