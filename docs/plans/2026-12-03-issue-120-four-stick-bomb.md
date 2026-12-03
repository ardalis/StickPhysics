# Issue #120: 4-stick bomb (from the owner's photo)

Issue: [#120](https://github.com/ardalis/StickPhysics/issues/120), story #3. Branch
`feat/120-four-stick-photo-bomb`, from `main` at b458516.

> Show a pre-made 4-stick bomb as a scene option.

Later, the owner posted a photo of a real one
([comment](https://github.com/ardalis/StickPhysics/issues/120#issuecomment-7387935017)): "It's not
bent much or anything too exciting. Can we adjust the settings to make it work in the
simulation?" The owner chose option 1 below: ship the scene with raised friction on its own
sticks. Follow-ups: #163 (the model change that would let it hold at wood's μ) and #164 (raising
the default friction: recorded with its impact, not to be done here).

## The real bomb

Four sticks, A–D, read from the photo (close crops checked at every crossing). Every pair touches:
A over B, B over C, C over A, A over D, D over B, D over C. Each stick is held in a three-point
bend: a contact near each tip and one near its middle.

Three of the six contacts are tip on tip. In plan view, with the photo's perspective undone
(x × 1.396, so all four sticks measure 11.4 cm ± 2.5%):

| Pair | Centrelines cross                            | Angle |
| ---- | -------------------------------------------- | ----- |
| A–B  | 0.5 cm inside A's end, 1.0 cm inside B's     | 31°   |
| B–C  | middle of B, 0.4 cm inside C's end           | 84°   |
| A–C  | 1 cm and 2 cm from the centres               | 65°   |
| A–D  | 1.1 cm inside A's end, middle of D           | 88°   |
| B–D  | 0.7 cm past B's end                          | 62°   |
| C–D  | 1.2–1.7 cm past both ends (the tips overlap) | 22°   |

`planWeave` refuses this exactly as photographed: B–D and C–D do not cross within both sticks.
The previous search (#120's second comment) required crossings ≥ 1.2 cm from an end at ≥ 30°,
which excludes this family entirely.

## Measurements (headless, standard sticks, table, `loadWovenBomb`)

- Photo-like layouts (centres ±1 cm, headings ±0.15 rad of the photo), every crossing ≥ 0.4 cm
  inside both sticks, planned under 30°: 400 found. 12 simulated at μ 0.4: all relax to 0 mJ.
- Gravity 50 m/s² (3 layouts): still 0 mJ. Friction is the lever.
- 7 layouts × μ 0.4–1.0: none holds at 0.4; 6 of 7 hold at some μ ≥ 0.5 (71–168 mJ), not
  monotonically in μ (one holds at 0.5 and relaxes at 0.8).
- Layout search for a robust preset: see "Layout" below.

## Layout

Search: 80 plannable layouts near the photo (seeded; centres ±1 cm, headings ±0.15 rad, every
crossing ≥ 0.4 cm inside both sticks). Each was loaded at μ 0.8 and 1.0. Those that armed were
then loaded on the four non-trivial hold perturbations (±0.1 mm spacing, ±1e-9 jitter).

- 51 of the 160 (layout, μ) runs armed. 18 of those also armed in 4 of 4 perturbations; four
  layouts did so at both μ (#1, #7, #43, #79).
- Over #84's 20 perturbations at μ 0.8, and at lower μ:

| Layout  | Arms (of 20) | Arm time  | Stored     | Lowest μ it arms at |
| ------- | ------------ | --------- | ---------- | ------------------- |
| #1      | 20           | 2.9–4.7 s | 106–129 mJ | 0.7                 |
| #7      | 18           | 3.0–7.9 s | 98–112 mJ  | 0.5                 |
| **#43** | **19**       | 2.3–2.9 s | 146–157 mJ | **0.5**             |
| #79     | 20           | 2.7–6.7 s | 80–114 mJ  | 0.7                 |

**Shipped: #43** (`FOUR_STICK_LAYOUT`, rounded to 4 decimals of L). It arms fastest and most
consistently, stores the most, and keeps the widest friction margin (arms at μ 0.5 with 0.8
shipped). Its one miss over the 20 (layout 13) is still settling at the 8 s bound with 131 mJ
stored. As designed it arms at 2.73 s with 148.9 mJ stored, at a peak stress of 0.68 of birch's
modulus of rupture. Its steepest planned bend is 14°. Its crossings, on the standard stick:

| Pair                    | From each stick's nearer end | Angle |
| ----------------------- | ---------------------------- | ----- |
| falling over top-bar    | 0.84 / 1.35 cm               | 30°   |
| top-bar over rising     | middle / 1.55 cm             | 85°   |
| rising over falling     | 4.2 / 5.1 cm (near middles)  | 56°   |
| falling over bottom-bar | 2.5 cm / middle              | 89°   |
| bottom-bar over top-bar | 1.2 / 0.88 cm                | 61°   |
| bottom-bar over rising  | 1.68 / 2.34 cm               | 33°   |

Further measurements on the shipped layout:

- **Friction factor 2** (μ 0.8 on the standard stick), kept: #43 holds from μ 0.5, so 0.8 has
  margin, and "twice wood" is easy to explain.
- **Holding threshold** (stability readout, hold set): μ 0.32–0.40. Held at 1.05× it, two layouts
  creep (peak stick KE 2–15 µJ, 5–7 % energy lost). At 1.2× the peak KE is ≤ 1.4e-8 J; at 1.5×
  every layout is still (≤ 2.5e-12 J). The cascade test holds at 1.5×. Once armed, it would nearly
  hold at wood's μ; loading needs the grip.
- **Hold** (5 s, hold set): passes the woven bomb's default checks, including ≤ 0.8 of μ at every
  load-bearing contact.
- **Release** at 0.05× the threshold: every stick lets go, in every layout of the hold set.
- **Poke** (10 mN·s straight down at each segment centre, naturally armed): goes off at `top-bar`
  segments 0, 4, 8, `rising` segments 0, 7, 8 and `bottom-bar` segment 1. Elsewhere it keeps
  0.78–1.02 of its energy. At 30 mN·s, more segments set it off.
- **Float-level noise** (gravity × (1 ± 1e-7 … 3e-5), 11 runs): all arm (2.45–3.02 s), energy within
  0.96 %, positions within 0.61 mm. The guard gets `FOUR_STICK_ENERGY_TOLERANCE` (3 %, 3× the
  spread, as for the Arrowhead) and keeps the 2.5 mm layout tolerance.
- **Guard sensitivity** (shipped state restored into changed physics, peak speed over 1 s): 0.0036
  cm/s as shipped, 0.91 with E −1 %, 96 with E +1 % (it comes apart), 92 with E +5 %, 0.011 with
  density +1 %.
- **Ground**: solved against μ 0.8, it is 0.153, so the stick–table pair stays at 0.35.
- `npm run bake:settled` added the 4-stick state; the other shipped states are unchanged.

## Decisions

- New preset `four-stick` ("4-stick bomb"), a woven preset loaded by `WeaveLoader` and shipped
  settled for the standard stick, like the Arrowhead and the X-Wing. Layout as fractions of the
  stick length, so it scales with the Stick panel's stick.
- **Raised friction on this bomb's sticks only**: its sticks are the Stick panel's stick with μs
  and μk multiplied by `FOUR_STICK_FRICTION_FACTOR` (capped at the definition's limit, 2). It is
  the model's stand-in for the tip and face grip it leaves out (#163). The trigger panel reads
  each stick's own μ, so its slider starts at the raised value and Restore returns to it.
  `DemoScene` solves the ground's coefficient against the raised μ, so the table still grips at
  its surface value.
- No change to the default stick, other bombs or the builder (#164 covers the default).

## Phases

### Phase 1: Plan

- [x] Read the issue, comments and photo; measure the photo layout (above)
- [x] File #163 (model change) and #164 (default friction, with impact)
- [x] Search for a robust layout and friction; record it above
- [x] Write this plan

### Phase 2: Simulation

- [x] `fourStickDesign(definition)`, `FOUR_STICK_LAYOUT`, `FOUR_STICK_FRICTION_FACTOR` in `weave.ts`
- [x] `four-stick` in `SCENE_PRESETS` and `WOVEN_PRESETS`; `DemoScene` builds it and solves the
      ground against its sticks' μ
- [x] `BAKED_BOMBS` gains the standard 4-stick bomb; `npm run bake:settled`
- [x] Mode hint; comments and doc lists that name the woven presets

### Phase 3: Tests

- [x] Vitest: `fourStickDesign` geometry (the photo's over/under order, tips crossing near the
      ends, raised friction, scales with the stick)
- [x] Vitest: arms in the app, stores energy, under the modulus of rupture; the ground pair keeps
      the surface's value
- [x] Vitest: arms and holds 5 s on #14's hold set
- [x] Vitest: friction cascade (holds above the predicted threshold, releases well below it)
- [x] Vitest: poke on the shipped state (one place that sets it off, one that holds)
- [x] Vitest: the shipped state matches a fresh settle (`settled-states.test.ts`)
- [x] Vitest: scene-file preset list
- [x] Playwright: selecting the 4-stick bomb loads it armed and frozen, and a poke sets it off
- [x] Vitest: relaxes to straight at plain wood's μ (why the friction is raised)
- [x] ADR 004 amendment: the 4-stick bomb with raised friction

### Phase 4: Review

- [x] Independent review of the full diff by a separate agent (fresh context): correctness,
      requirements, tests, security, performance, accessibility
- [x] Address all significant findings (or record why not, below)

### Phase 5: Verification

- [x] `npm run verify` passes (1183 tests)
- [x] `npm run test:e2e` passes (132 passed)
- [ ] PR opened (`Closes #120`)

## Review findings

An independent review (fresh agent) found no correctness bugs in the main paths: the raised μ reaches
every stick, stick–ground pairs keep the surface's value, the trigger's Restore returns to 0.8, and
every list of woven presets is updated. It also checked that jumbo arms and mini relaxes (reported
as `relaxed`, as for the Arrowhead's limits). Addressed:

- **Medium:** the settled-state key held the Stick panel's μ 0.4, so changing
  `FOUR_STICK_FRICTION_FACTOR` without a re-bake passed every guard (1.75× or 2.5× stayed within
  3 % energy and 0.7 mm). The key now holds the μ the sticks are built with
  (`fourStickDefinition`, moved to the Jolt-free `four-stick-friction.ts`), with a test. Re-baked.
- The cascade test is named for what it checks: it holds at 1.5× the predicted threshold.
- `fourStickDesign` joins #162's lap guard in `weave.test.ts` (every stick preset and perturbation).
- Docs: `woven-scenes.ts` lists the new bomb; the near-tip crossing range in `fourStickDesign`'s
  comment corrected to 0.8–2.4 cm.
- Mode hint: "This bomb's sticks grip twice as hard as the Stick panel's". A UI test ties
  "twice" to `FOUR_STICK_FRICTION_FACTOR`.

Not changed:

- The trigger panel's "starts to slip below" readout is 5–20 % optimistic for this bomb (it creeps
  at 1.05× the prediction). That is the generic stability readout, measured and recorded above,
  and is not specific to this change.
- The label "4-stick bomb" keeps the issue's name instead of "Name bomb (N sticks)".
- The Stick panel still shows the stick's own μ 0.4 while this bomb runs at 0.8: by design (raised
  on this bomb only). The hint and the friction slider show it.
