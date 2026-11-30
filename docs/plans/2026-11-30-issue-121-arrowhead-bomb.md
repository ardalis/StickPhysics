# Issue #121: 5-stick "Arrowhead" bomb

Issue: [#121](https://github.com/ardalis/StickPhysics/issues/121), story #3. Branch
`feat/121-arrowhead-bomb`.

> Create a scene to show a pre-made 5 stick "Arrowhead" bomb which is composed of 3 sticks all
> coming together at the top, fanned out so the left-most and right-most sticks are 1 stick-length
> apart at the bottom. The center stick must be on top of the other two at the top. Next another
> stick is woven horizontally at the midpoint of these 3 sticks. Finally, the last stick is woven
> horizontally at the bottom of the original 3 sticks.

## Context and prior work

- ADR 004: diagonal weaves (4 lines, pentagram, hexagram) relaxed to straight, tilted sticks. Only
  the 3 × 3 basket weave ships.
- #120 (4-stick bomb) was attempted first and **not shipped**. Every 4-stick layout relaxes to
  0 mJ. The measurements are in the
  [issue comment](https://github.com/ardalis/StickPhysics/issues/120#issuecomment-7289030081).
- Why the Arrowhead can hold where those could not: each bar crosses three sticks. With the bars
  under the outer sticks and over the centre stick at the middle (the reverse at the bottom),
  straight sticks would need the centre stick both ≥ 1.5 thicknesses above and ≥ 2 thicknesses
  below the outer sticks' average. That contradiction survives small slides, as the basket
  weave's does.

## Layout (measured; headless, standard sticks, table, 10 m ground)

Apex at the origin, the fan pointing down the screen (+z). Sticks: `left`, `centre`, `right`, `middle-bar`,
`bottom-bar`.

| Parameter                                  | Value (standard stick)                                                                             | Rule (scales with the stick length L)                        |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Apex distance from each fan stick's centre | 4.1 cm                                                                                             | 0.36 L                                                       |
| Half-angle of the fan                      | 35.6°                                                                                              | outer sticks' bottom ends L apart: sin φ = (L/2) / (a + L/2) |
| Middle bar                                 | through the centre stick's midpoint (z = a)                                                        |                                                              |
| Bottom bar                                 | 3.2 cm below the fan sticks' midpoints                                                             | 0.28 L                                                       |
| Apex order                                 | centre over both, left over right                                                                  | issue: centre on top                                         |
| Bars                                       | middle bar under left and right, over the centre; bottom bar over left and right, under the centre | the alternating order (each stick goes over-under-over)      |

Screens (all in the PR):

- 36 geometries (apex 3.8/4.4 cm, fan angle ±4°, three middle-bar heights, two bottom-bar
  heights) × 4 orders (left or right over at the apex × the two bar orders): only the
  alternating bar order stores energy (150–275 mJ). The other bar order relaxes to 0 mJ.
- 48 geometries (apex 3.8–4.7 cm, the centre stick's apex ±0.6 cm, middle bar at C's or L/R's
  midpoint, bottom bar 3.2/3.8 cm): most arm and hold. The largest load-bearing utilization is 0.74–1.0;
  the chosen layout is the one at 0.74 as designed.
- Chosen layout over #84's 20 perturbations: 14 arm and hold 5 s. Four (+1e-6 jitter) are refused
  by `planWeave`: three fan sticks through one point is a degenerate plan, and 1e-6 jitter splits it
  into three crossings 1e-6 cm apart. Two collapse (−0.05 mm spacing with −1e-9 or +1e-6
  jitter). #14's hold set (as designed, ±0.1 mm, ±1e-9) all hold.
- Float-level noise (gravity × (1 ± 1e-7 … 3e-5), 12 runs): all arm at 2.98–3.51 s, stored
  221.3–222.9 mJ (±0.5%), positions within 0.25 mm.
- Surfaces (table, wood floor, carpet), grounds (1, 2, 10 m), gravity 24.79: arm and hold. Gravity
  7 and 8.5 m/s² arm; 5, 3.71 and 1.62 m/s² fall apart (0 mJ).
- Jumbo sticks arm but the explosion releases only about half; mini sticks fall apart. Filed as a
  follow-up, not fixed here.

## Decisions

- The Arrowhead is a new scene preset `arrowhead` ("Arrowhead bomb (5 sticks)"), loaded exactly
  like the woven bomb: `WeaveLoader`, shipped settled state for the standard stick, frozen once
  armed (ADR 007). It is built from the Stick panel's stick, like the woven bomb. Its geometry
  scales with the stick length.
- The bar crossings do not land on segment centres (the fan's angles make that impossible for all
  of them at once). The measurements above are with that layout as built.
- Some load-bearing contact usually sits near its friction limit (0.74–1.0 over the perturbations;
  0.74 as designed). The hold test asserts no motion, no creep and no energy drift instead of a
  utilization margin, and says why.
- The guard test's energy tolerance becomes per bomb: 1.5% for the Arrowhead (3× its 0.48% float-noise
  spread), 0.5% for the woven bombs as before.

## Phases

### Phase 1: Plan

- [x] Read CLAUDE.md, the project skills, ADRs 001–007, the weave planner, builder and loader
- [x] Measure layouts and pick one (above)
- [x] Write this plan

### Phase 2: Simulation

- [ ] `arrowheadDesign(definition)` in `src/sim/weave.ts` (layout above, scaled by stick length)
- [ ] `arrowhead` preset in `scene-presets.ts`. `DemoScene` builds woven presets through one
      `buildWovenPreset(preset, …)`. `isWovenPreset(preset)` helper
- [ ] `settledStateKey` covers every woven preset
- [ ] Bake: the shipped states list (preset, stick) pairs: basket standard + jumbo, arrowhead
      standard. `npm run bake:settled`
- [ ] UI: mode hint for the new preset (`first-visit.ts`), comments that say `basket-weave` only

### Phase 3: Tests

- [ ] Vitest: `arrowheadDesign` geometry (the issue's description: centre over both at the apex,
      outer bottoms one stick length apart, middle bar at the midpoint, every stick alternates)
- [ ] Vitest: the Arrowhead arms and holds 5 s at play damping over #14's hold perturbations
      (generalize `describeArmAndHold` to a design factory)
- [ ] Vitest: friction cascade: holds above the predicted threshold, releases below it, peak KE ≤
      stored energy (generalize `measureFrictionCascade`)
- [ ] Vitest: the shipped Arrowhead state matches a fresh settle (`settled-states.test.ts`)
- [ ] Playwright: selecting the Arrowhead loads it armed and frozen, and a poke sets it off

### Phase 4: Review

- [ ] Independent review of the full diff by a separate agent (fresh context): correctness,
      requirements, test gaps, regressions, security, performance, accessibility
- [ ] Address all significant findings (or record why not, below)

### Phase 5: Verification

- [ ] `npm run verify` passes
- [ ] `npm run test:e2e -- --workers=2` passes
- [ ] PR opened, CI green

## Follow-ups (new issues)

- #142: the Arrowhead with jumbo and mini sticks (jumbo releases about half, mini falls apart).
- #143: `WeaveLoader` reports "armed" for a weave that has relaxed to zero stored energy (low
  gravity, mini sticks, or a custom stick).
