# Issue #99: a woven bomb with jumbo sticks never comes to rest

- Issue: https://github.com/ardalis/StickPhysics/issues/99 (part of #3)
- Branch: `fix/99-jumbo-weave`
- Related: #84 / PR #102 (Baumgarte 0.05 in weave worlds, bounded `WeaveLoader`), #14 (layout
  table), ADR 002 (per-stick segment tuning), ADR 004 (twisting joints for woven sticks).

## Characterisation (headless probes, Node 24, table surface, 10 m ground, settling ζ = 0.5)

The issue's case: `buildWovenBomb` with jumbo sticks (150 × 18 × 1.8 mm, N = 9, ℓ = 16.7 mm),
crossings 3 segment lengths (50 mm) apart.

- **Which stick, which mode.** The fastest body is a column's tip segment next to an outer
  crossing (column-3/8 at Baumgarte 0.05, column-1/0 at 0.2), moving vertically (v_y 0.15 cm/s)
  while it rolls about its own long axis (ω about the column's axis 0.07 rad/s at 0.05,
  0.2 rad/s at 0.2). Bend angles swing ≤ 0.005 mrad, twist angles up to 0.024 mrad (0.053 at 0.2),
  largest at the joint next to the outer crossing. The two ground contacts under the middle row
  stay steady (N ≈ 0.09 N, utilisation 0.3). So this is **not** #84's whole-weave rocking: it is a
  local roll/twist chatter of the outer sticks at their crossings.
- **Frequency.** About 37 Hz (28 Hz at Baumgarte 0.2).
- **Energy.** Sustained, not decaying: total KE stays at 0.75–2.0 × 10⁻⁹ J for 15 s with no
  trend, and the stored energy stays at 74.70–74.71 mJ.
- **Which contacts.** The weave has 9 crossings but **20** load-bearing contacts (≥ 0.5 N), against
  9 for the standard weave. Lightly loaded slivers (0.04–0.5 N) sit at 0.65–0.9 of their friction
  limit, e.g. row-3/1–column-1/2 and row-3/6–column-3/1, next to the loaded contact of the same
  crossing on the neighbouring segment.
- **Why.** A jumbo stick is **wider (18 mm) than its own segment (16.7 mm)**. The stick that crosses
  it therefore always covers a segment joint, so every crossing splits into a loaded contact and
  slivers on the neighbouring segment at the friction limit. That is the failure `BASKET_WEAVE`'s
  doc already records for crossings straddling a joint ("the sticks' free tips chattered").
  Standard (10 mm on 12.7 mm segments, 0.79) and mini (6 mm on 9.3 mm, 0.65) fit; jumbo (1.08)
  cannot, whatever the spacing.

### Layouts tried (same probe; "util" = largest utilisation at load-bearing contacts)

| Jumbo layout                                  | Outcome                        | Stored    | Peak stress / rupture | Util     | Load-bearing contacts |
| --------------------------------------------- | ------------------------------ | --------- | --------------------- | -------- | --------------------- |
| N = 9, 3 segments (50 mm), Baumgarte 0.05     | never (15 s), 0.23 cm/s        | 75 mJ     | 0.35                  | 0.44     | 20                    |
| N = 9, 3 segments, Baumgarte 0.2              | never, 0.45 cm/s               | 75 mJ     | 0.35                  | 0.39     | 20                    |
| N = 9, 2 segments (33.3 mm)                   | 2.16 s                         | 408 mJ    | **0.97**              | **1.00** | 34                    |
| N = 9, 4 segments (66.7 mm, tip segments)     | 2.1–5.4 s                      | 27 mJ     | 0.19                  | 0.22     | 16–17                 |
| N = 9, 4 × 4, 2 segments                      | 3.68 s, then 0.12 cm/s at play | 954 mJ    | 0.89                  | **1.00** | 69                    |
| N = 7 (ℓ = 21.4 mm), 2 segments (42.9 mm)     | 1.63–2.01 s                    | 100 mJ    | 0.36                  | 0.23     | 9                     |
| **N = 7, 3 segments (64.3 mm, tip segments)** | **1.00 s**                     | **29 mJ** | **0.19**              | **0.16** | **9**                 |

(±0.1 mm spacing perturbations were run for the N = 9, 4-segment and N = 7, 2-segment layouts.)

At N = 9 the only layouts that arm are at the friction limit and near rupture (2 segments, as #14
found), or slack, with the outer crossings on the tip segments (4 segments). Weaving the jumbo
sticks on **7 segments** (21.4 mm, so an 18 mm crossing fits on one segment) gives back one
load-bearing contact per crossing, as in the standard weave.

### The whole perturbation set (#84's 20 layouts, arm ≤ 8 s, then 5 s at play damping < 0.05 cm/s)

The first implementation used N = 7 with crossings 2 segments apart (the outer crossings one
segment in from the tips, as the standard weave's are; 100 mJ). The tests then found it was not
robust, so all 20 layouts were swept for three candidates:

| Candidate                       | OK           | Failures                                                                                                                                                               |
| ------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| N = 7, 2 segments (42.9 mm)     | 17 of 20     | +0.05 mm / +1e-6 armed only at 9.07 s; ±0 / +1e-9 and −0.05 mm / +1e-6 armed, then an overhanging column tip (segment 0 or 6) struck at 0.38–0.41 cm/s during the hold |
| N = 5, 1 segment (30 mm)        | 2 of 20      | 357 mJ, armed, then 0.17–0.82 cm/s in the hold                                                                                                                         |
| **N = 7, 3 segments (64.3 mm)** | **20 of 20** | none: every one armed at 1.00 s (the shortest possible: 0.5 s ramp + 0.5 s at rest), hold peak ≤ 0.0009 cm/s                                                           |

The 2-segment failures are #84's mode in small: the weave stands on its middle row's two tips,
and with 32 mm of column overhang past the outer crossing, a column tip now and then tips down
and strikes. With crossings on the tip segments there is no overhang to strike.

The chosen layout, measured further (all in the committed tests):

- arms on wood floor and carpet, at 1.62 and 24.79 m/s², on 2 m and 20 m grounds;
- stores 28.6–28.9 mJ (standard 118 mJ), peak stress 19% of rupture, load-bearing utilisation
  ≤ 0.16 (standard 0.37);
- holds at 1.05× the stability readout's predicted friction threshold (0.063) once the friction
  change's first-frame transient (1.25e-9 J) has passed (5.6e-11 J after 0.1 s, energy unchanged);
- explodes at 0.3× it. Over all 20 perturbed layouts (`testing/woven-bomb-cascade.ts`), every
  stick keeps ≤ 0.01% of its energy, there is one explosion, peak KE is 0.366–0.403 of stored,
  and the sticks are at rest after 1.04–1.68 s. The four outer sticks fly 20.2–28.6 cm. The
  middle row and column straighten nearly in place: the column moves 4.04–4.07 mm, the row
  1.4–10.4 mm.

**CI follow-up (PR #107).** The first version of the explosion test ran one layout through
`DemoScene` and required every stick to move ≥ 2 mm. The middle row moved 2.9 mm on Windows but
1.68 mm on Linux CI, which is inside the 1.4–10.4 mm spread above: how far that row slides while
it straightens is chaotic, and nothing in the release bounds it. The test now runs #14's five
perturbed layouts and asserts what held on all 20: every stick straightened (≤ 5% of its
energy), the four outer sticks thrown ≥ 5 cm, peak KE within the budget and ≥ 0.1 of stored, one
explosion, at rest on the ground. It does not bound the middle row's displacement.

## Decision

Outcome (a): a jumbo layout that arms and holds.

1. **A woven stick's crossings must fit on one segment.** `wovenSegmentCount(definition,
crossingWidth)` (in `stick-mapping.ts`, no Jolt): the stick's default segment count, or, if
   the widest stick crossing it is not narrower than a segment, the largest count below it in
   steps of two (so a centre crossing stays on a segment centre) with ℓ > that width, down to
   `MIN_TWIST_SEGMENT_COUNT` (5; a weave needs twisting joints). If even that does not fit, the
   default stands (the bounded loader then reports a bomb that does not settle). Standard and mini
   sticks keep their counts, so every existing weave is unchanged.
2. `buildWeave` uses it for every stick unless the caller passes `sim.segmentCount`, with the
   widest stick that crosses it in the design. That covers the woven bomb and the builder's woven
   scenes alike.
3. **The woven bomb's spacing** stays 3 segments, now of the stick _as woven_
   (`wovenBombSpacing`, `wovenBombDesign`, shared by `DemoScene`, `basketWeaveDescription` and the
   test fixtures): 38.0 mm standard, 27.9 mm mini (unchanged), 64.3 mm jumbo.
4. ADR 004 amendment: the fit rule, the measurements, the jumbo layout and its tradeoffs. ADR 002
   note (woven sticks may get fewer segments than `simTuningFor` picks). The `stick-physics-domain`
   skill gets the rule.
5. No UI change is needed for outcome (a); the bounded loader's "did not come to rest" message
   stays for custom sticks that still do not settle.

## Phases

### Phase 1: claim and characterise

- [x] Claim #99 (assignee, `agent-assigned`, comment)
- [x] Probe the issue's case: stick, mode, frequency, energy, contacts (above)
- [x] Try layouts: spacing 2/3/4 segments, 4 × 4, segment counts 9 and 7 (above)

### Phase 2: the layout rule

- [x] `wovenSegmentCount` in `stick-mapping.ts`
- [x] `buildWeave` picks each stick's segment count with it (widest crossing partner)
- [x] `wovenBombDesign(definition)`; `DemoScene.buildWovenBomb` uses it
- [x] Comments that say the jumbo bomb does not settle (`weave-loader.ts`, `demo-scene.ts`,
      `woven-scenes.ts`) updated; `basketWeaveDescription` spaced by the same rule

### Phase 3: automated tests (Vitest)

- [x] Unit: `wovenSegmentCount` (standard 9, mini 7, jumbo 7, a custom stick too wide for any
      count keeps its default, a wider partner lowers it) and `wovenBombDesign` spacing
- [x] Unit: `buildWeave` builds jumbo woven sticks with 7 segments, standard with 9
- [x] Fixtures (`testing/woven-bombs.ts`) take the stick definition; the jumbo bomb runs #84's
      20-layout perturbation set (arm ≤ 8 s), the hold group also holds 5 s at play damping
      (KE, creep, utilisation ≤ 0.8, one load-bearing contact per crossing)
- [x] Jumbo on the other surfaces and gravities, and on 2 / 20 m grounds: arms
- [x] The jumbo bomb explodes when friction is lowered (released, peak KE within stored energy)
- [x] `DemoScene` `basket-weave` with jumbo arms (the app path)

### Phase 4: ADR

- [x] ADR 004 amendment (#99); ADR 002 note; ADR README if it lists amendments

### Phase 5: independent review

- [x] A separate agent with fresh context reviews the full diff against #99: correctness, missed
      requirements, test coverage, regressions, security, performance, accessibility
- [x] Address every significant finding, or record here why not

Review findings (fresh-context agent: no state bugs; renderer, replay, test hook, planner, overlap
and crossing checks all read the built stick's params, not its definition). Addressed:

1. **Important: a woven bomb that could not be built.** For custom sticks that the rule drops to 5
   segments (width between L/7 and L/5, e.g. 114 × 20 mm, 150 × 25 mm), 3 segments out is past
   the crossing sticks' ends: `DemoScene` threw "listed as crossing, but they do not cross",
   where before #99 those bombs built (and armed). Now `wovenBombSegmentCount` uses the woven
   count only from 7 segments up, otherwise the default as before, and the bomb's builders pass it
   to `buildWeave`. `woven-layout.test.ts` builds the bomb for 114 × 20, 150 × 25 and 65 × 10 mm
   sticks.
2. **Important: the "no spacing avoids it" claim overreached.** Measured five custom sticks the
   rule applies to (ADR 004's table): three never came to rest at their default count and all
   five armed and held on fewer segments; two (114 × 16, 150 × 20) armed at both. The ADR, the
   `wovenSegmentCount` doc and the domain skill now say a crossing over a joint _can_ chatter.
3. Nit: 38.1 → 38.0 mm in `wovenBombSpacing`'s doc.
4. Nit: the Stick panel's summary shows jumbo as 9 × 16.7 mm, while the woven bomb weaves it on 7. Not changed: the panel describes the stick's default tuning, which every non-woven scene
   uses. Recorded here and in the PR.
5. Nit: the fit test assumes square crossings and does not look at where a crossing falls.
   Documented in `wovenSegmentCount` and the ADR; builder weaves still go through the bounded
   Settle.
6. Nit: the jumbo hold test could not see the sliver failure (it asserted ≥ 9 load-bearing
   contacts only). It now also asserts ≤ 12 (measured 9; the old layout had 20).
7. Nits 7–9 (ground contacts near the limit are under the load-bearing threshold, crossings near
   the rounded ends, no browser test for the jumbo bomb): documented under Observations; the
   `DemoScene` path is covered headless.

### Phase 6: verification and PR

- [x] `npm run verify` passes (888 tests, after merging `origin/main` at #104) and `npm run test:e2e` (47 passed)
- [x] Merge `origin/main`, push, open the PR with `Closes #99` (do not merge)

## Observations (not fixed here; no new issues filed, per instructions)

- **A gentler bomb.** The jumbo bomb stores 29 mJ, a quarter of the standard one's 118 mJ: its
  crossings are near the tips. The stronger 2-segment layout is not robust (above).
- **Rounded ends.** The crossings sit 64.3 mm out on a 75 mm half-length. The model's box
  segments have no rounded ends; on a real jumbo stick (end radius 9 mm, from 66 mm out) the outer
  crossing stick would overlap the rounded end by about 7 mm. The mini bomb's crossings already
  sit like this.
- **Ground friction.** The weave stands on its middle row's two tips, which run at 0.98 of the
  table's friction limit (standard 0.6, the 2-segment jumbo layout 0.7–0.77), so the stability
  readout counts two contacts near slipping. They do not creep in the hold tests (< 20 µm in 5 s),
  and a sliding tip relieves the outward push.
- **Mixed weaves.** In the builder, a stick crossed by a wider stick is woven on fewer segments
  (a standard stick under jumbo ones: 5). That was not measured beyond the unit test; such weaves
  still go through the builder's bounded Settle.
- **Pre-existing:** a custom stick whose _default_ count is below 7 (a short, stiff stick that
  `simTuningFor` gives 5 or 3 segments) also puts the bomb's outer crossings 3 segments out, past
  its ends; that was so before #99 and is unchanged.
- **Coarser bending.** Woven jumbo sticks bend on 7 segments, as mini sticks always do.

## Assumptions

- The guidance's "#14's 2-segment spacing at the friction limit" is the N = 9 layout; the issue
  allows "a layout better suited to jumbo sticks", and building woven jumbo sticks with fewer
  segments is part of the layout (it is how the sim discretises the weave, ADR 002), not a change
  to jumbo sticks anywhere else: every non-woven jumbo scene keeps N = 9.
- No new issues are filed (instructions); further observations go here and in the PR.
