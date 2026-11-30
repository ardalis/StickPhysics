# Issue #122: 5-stick "X-Wing" bomb

Issue: [#122](https://github.com/ardalis/StickPhysics/issues/122), story #3. Branch
`feat/122-x-wing-bomb`, from `main` after the Arrowhead (#121, PR #145) merged.

> Have a scene with a pre-set X-Wing bomb, which is: 3 sticks stacked, intersecting at their
> midpoints. Bottom two sticks angle to form a tall "X". The topmost stick is vertical. Weave a
> stick between the tops of all 3. Weave a stick between the bottoms of all 3.

## Context

The Arrowhead (#121, ADR 004's amendment "Diagonal Bombs") showed what makes a diagonal bomb hold
in this model. Each bar has to cross three sticks, with an over/under order that straight sticks
cannot satisfy. The X-Wing has that shape. The bars go under both X sticks and over the vertical
centre stick, so the centre stick is above the X in the middle and below it at both ends. The
same plumbing ships it: a woven preset, `WeaveLoader`, a shipped settled state, freezing.

## Layout (measured; headless, standard sticks, table, 10 m ground, 8 s arming cap)

| Parameter                         | Value                                                   |
| --------------------------------- | ------------------------------------------------------- |
| X sticks' angle to the vertical   | 36° (a 72° X: 9.2 cm tall, 6.7 cm wide)                 |
| Bars                              | 4.4 cm from the centre along the centre stick (0.386 L) |
| Where the bars cross the X sticks | 5.44 cm out, 2.6 mm from their ends                     |
| Middle                            | centre stick over `x-right`, over `x-left`              |
| Bars                              | under both X sticks, over the centre stick              |

Screens:

- 4 angles (10–25°) × 3 bar positions × both bar orders. Bars over the X sticks: all 12 relax to
  0 mJ. Bars under the X sticks: 10–20° is mostly refused by `planWeave` (bend over 30°); 25°
  arms.
- 25–40° × bars 3.8–4.8 cm × which X stick is on top (24), then the five hold perturbations on 17
  candidates. Two arm, hold below the 0.05 cm/s rest speed and release fully (at 0.3×) in all
  five: 25° with bars at 4.8 cm (peak hold speed 0.040 cm/s, contacts up to 0.96 of μ) and 36°
  with bars at 4.4 cm (≤ 0.0072 cm/s, ≤ 0.77 of μ). The second has far more margin and ships.
  Its neighbours (36° at 4.3 and 4.5 cm, 37° at 4.3 and 4.4 cm) each slip in the hold or only
  part-release in some layouts.
- The chosen layout over #84's 20 perturbations: 19 arm (2.0–7.0 s). 15 hold still, and in 4 a
  contact slips once (12–18 cm/s) and catches again. At 0.3× the predicted threshold, 13 of 19
  release fully. The other 6 slip into a second held state with every stick still bent (about 72
  mJ). At 0.05× every layout tried releases fully (5 of 5, including 4 that had caught at 0.3×).
- Float-level noise (gravity × (1 ± 1e-7 … 3e-5), 11 runs): all arm (2.47–4.06 s), stored
  116.67–116.80 mJ (±0.063%), positions within 1.62 mm. The guard's existing tolerances (0.5%
  energy, 2.5 mm) fit.
- Guard sensitivity (shipped state restored into changed physics, peak speed over 1 s): 0.0062
  cm/s as shipped, 0.81–0.94 with E ±1%, 14 with E +5%, 0.012 with density +1%.
- Surfaces and grounds: carpet, 1 m and 2 m grounds, and gravity 7 and 24.79 m/s² arm and hold.
  On the wood floor it arms but peaks at 0.23 cm/s once in the hold. At 3.71 and 1.62 m/s² it is
  not at rest within 8 s.
- Poke (10 mN·s straight down, every segment of every stick): it goes off only at the centre
  crossing (`centre` segment 4). At 30 mN·s, one more segment (`x-left` segment 0) sets it off.
- Jumbo sticks (scaled): arm (about 80 mJ) and release, but one of 3 layouts slips at 5 cm/s in
  the hold. Mini sticks come apart. Added to #142.

## Decisions

- New preset `x-wing` ("X-Wing bomb (5 sticks)"), loaded like the other woven bombs, built from the
  Stick panel's stick, with its layout scaled by stick length. Only the standard stick's settled
  state ships.
- The friction-trigger test releases at 0.05× the predicted threshold, not 0.3×, because of the
  second held state above. The hold test keeps the woven bomb's 0.8 utilization margin.

## Phases

### Phase 1: Plan

- [x] Measure layouts and pick one (above)
- [x] Write this plan

### Phase 2: Simulation

- [x] `xWingDesign(definition)` and `X_WING_LAYOUT` in `weave.ts`
- [x] `x-wing` in `SCENE_PRESETS` and `WOVEN_PRESETS`; `DemoScene` builds it
- [x] `BAKED_BOMBS` gains the standard X-Wing; `npm run bake:settled`
- [x] Mode hint; comments that list the woven presets

### Phase 3: Tests

- [x] Vitest: `xWingDesign` geometry (the issue's description)
- [x] Vitest: arms in the app, under the modulus of rupture
- [x] Vitest: arms and holds 5 s on #14's hold set, with the 0.8 utilization margin
- [x] Vitest: friction cascade (hold at 1.05×, full release at 0.05×, peak KE ≤ stored + gravity)
- [x] Vitest: a poke at the centre crossing sets off the shipped state
- [x] Vitest: the shipped X-Wing state matches a fresh settle (`settled-states.test.ts`)
- [x] Playwright: selecting the X-Wing loads it armed and frozen, and a poke sets it off

### Phase 4: Review

- [x] Independent review of the full diff by a separate agent (fresh context)
- [x] Address all significant findings (or record why not, below)

### Phase 5: Verification

- [x] `npm run verify` passes
- [x] `npm run test:e2e -- --workers=2` passes (109 passed)
- [ ] PR opened, CI green

## Review findings

An independent review (fresh agent) found nothing blocking. Addressed:

- The guard's 2.5 mm layout tolerance is only 1.5× the X-Wing's 1.62 mm spread: it gets its own,
  3.3 mm (2×).
- The mode hint said "click where sticks cross"; only the centre crossing sets it off at the
  default poke, so it says so.
- "7 of 20" release counts corrected to 6 of the 19 layouts that arm, everywhere.
- The settled-state key test covers every woven preset.
- A negative poke test (the top bar's middle holds at 10 mN·s), so the poke map's claim is tested
  on both sides.
- Stale or over-long comments (`woven-scenes.ts`, `demo-scene.ts`).

Not changed: the bar-crossing test checks "in the sticks' outer halves", not the 2.6 mm end
margin. That margin is a measured result, not a requirement.

## Follow-ups

- #142 (now also the X-Wing): jumbo and mini sticks.
- #143: the loader reports "armed" for a weave that came apart (applies here at low gravity too,
  where it does not come to rest instead).
