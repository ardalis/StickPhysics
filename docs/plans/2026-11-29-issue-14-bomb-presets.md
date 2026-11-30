# Issue #14: Preset stick bomb configurations

Issue: [#14](https://github.com/ardalis/StickPhysics/issues/14) (story [#3](https://github.com/ardalis/StickPhysics/issues/3)).
Branch: `feat/14-bomb-presets`.

## Context

#13 (ADR 004) left a proven bomb, `BASKET_WEAVE` (`src/sim/weave.ts`): a 3 × 3 basket weave of
six standard sticks that holds by friction for 5 s at the settling damping ratio ζ = 0.5. The
classic diagonal 4- and 5-stick bombs relax to straight, tilted sticks in this model (ADR 004).
At the play ratio the free tips flutter (#61, being fixed in parallel), so presets keep ζ = 0.5
after they settle until #61 lands.

The issue's task list asked for a basic 4-stick bomb, a 5-stick star, and a cobra weave (stretch).
The first two are known not to hold (ADR 004); this plan ships the weaves that do and updates the
task list to match.

## Layouts measured (headless, Vitest, ADR 001 world settings, table surface, ζ = 0.5, 0.5 s tension ramp)

"Settled" = the equilibrium detector (0.05 cm/s for 0.5 s) within 4–6 s of starting to load;
the hold is 5 s after that. Utilization = the largest |F_t|/(μ·F_n) of contacts carrying ≥ 0.5 N.
Stress = peak bending stress / birch's modulus of rupture.

| Layout (spacing)                     | Settled | Stored   | Hold KE   | Moved   | Utilization | Stress | Verdict                                  |
| ------------------------------------ | ------- | -------- | --------- | ------- | ----------- | ------ | ---------------------------------------- |
| 3 × 3 standard (3 segments, 38 mm)   | 1.48 s  | 118 mJ   | 2e-11 J   | 7 µm    | 0.37        | 0.62   | **ships** (`basket-weave`)               |
| 3 × 3 mini (3 segments, 27.9 mm)     | 1.29 s  | 39 mJ    | 4e-14 J   | 14 µm   | 0.34        | 0.64   | **ships** (`mini-basket-weave`)          |
| 4 × 4 standard (2 segments, 25.4 mm) | 1.48 s  | 853 mJ   | 2.6e-9 J  | 48 µm   | 0.79        | 1.33   | holds, but a real stick would snap       |
| 4 × 4 jumbo (2 segments, 33.3 mm)    | 2.47 s  | 954 mJ   | 3e-13 J   | 4 µm    | 0.998       | 0.89   | holds only at the friction limit         |
| 4 × 4 jumbo, ramp 0.25 / 1 / 2 s     | 1.9–2.5 | 0.88–1 J | ≤ 4e-11 J | ≤ 10 µm | 0.99–1.00   | ≈ 0.9  | at the limit whatever the ramp           |
| 3 × 3 jumbo (3 segments, 50 mm)      | never   | 75 mJ    | 1.1e-7 J  | 77 µm   | 0.76        | 0.35   | tips keep vibrating (0.5 cm/s), no rest  |
| 3 × 3 jumbo (2 segments, 33.3 mm)    | 1.55 s  | 410 mJ   | 2.6e-9 J  | 35 µm   | 1.00        | 0.97   | at the friction limit, near rupture      |
| 3 × 3 standard (2 segments, 25.4 mm) | never   | 413 mJ   | 4.8e-5 J  | 18 mm   | 0.46        | 1.21   | creeps apart, would snap                 |
| 3 × 3 mini (2 segments, 18.6 mm)     | never   | —        | 1.1 J     | flew    | —           | —      | flew apart during loading                |
| 2 × 2 standard, 2 × 3 standard       | ≈ 1 s   | < 2 µJ   | —         | —       | —           | —      | relax: a straight tilted solution exists |

So the second layout that holds is the same basket weave with mini sticks; the larger 4 × 4
basket weave holds but is over the modulus of rupture with standard sticks and at the friction
limit with jumbo ones, so it is not shipped.

## Loading "already settled"

**Settle at load time.** A pre-settled pose was measured first: the standard weave's settled
segment poses (rounded to 0.01 µm / 1e-9) loaded into a fresh world, rest angles straight, did
**not** come back to rest (it moved 3.5 mm, KE 5.5e-6 J; contacts start cold, without the
solver's warm-start impulses). The mini weave re-settled within 0.8 s after moving 0.35 mm. So
`DemoScene` builds the preset stress-free, tensions it (0.5 s ramp) under ζ = 0.5 and steps until
the equilibrium detector says it has settled (≤ 3 s of sim time) before the scene is handed to
the app. The controller's initial snapshot is therefore the settled weave, and Reset returns to
it. Cost: about 1.5 s of sim time stepped synchronously when the preset is chosen (a few seconds
of wall time; measured in the e2e run and reported in the PR).

## Design

- `src/sim/scene-description.ts`: an optional **`crossings`** list on `SceneDescription`
  (`{ a, b, over }` stick ids). A description with crossings is a **woven** scene. Validation:
  ids exist, `a ≠ b`, `over` is `a` or `b`, each pair once. `removeStick` drops the removed
  stick's crossings. Geometry (whether listed pairs really cross) is checked when the weave is
  planned, so the builder reports it as a build error, naming stick ids.
- `src/sim/bomb-presets.ts` (no Jolt): `BOMB_PRESETS` (`basket-weave`, `mini-basket-weave`), each
  a label and a woven `SceneDescription` (`bombDescription`). Every stick is held, so the builder
  shows the weave as built until Settle.
- `src/sim/scene-presets.ts`: the two bomb presets join the Scene dropdown.
- `src/sim/weave.ts`: `Weave.setTension(fraction)` (deterministic loading, for the settler and
  snapshots) and `weaveDesignFromDescription`; `planWeave` errors name sticks by name;
  `settleWeave` (tension + step to equilibrium).
- `src/sim/demo-scene.ts`: a woven builder description is built with `buildWeave` (sticks at
  their x, z and yaw; height and tilt come from the weave), held as described. A bomb preset is
  built from its description, released, and settled at load at ζ = 0.5. `DemoScene.weave`.
- `src/sim/scene-settler.ts`: optional weave tension. Settle ramps the rest shapes to straight
  (as a function of sim time since Settle started, so a Reset re-applies it exactly), runs
  longer for a weave (`WEAVE_SETTLE_SECONDS`), and keeps ζ = 0.5 afterwards (#61).
- `src/sim/scene-file.ts`: format version 2 writes `scene.crossings`; a migration gives version 1
  files an empty list. Crossing ids are renumbered with the sticks.
- `src/ui/scene-controls.ts` + `index.html`: an **Edit in builder** button shown for bomb
  presets; `src/main.ts` loads the preset's description into the builder through the existing
  `applyConfiguration` (a few lines).
- `src/ui/builder.ts`: passes the weave to the settler.

## Phases

### Phase 1: Plan and claim

- [x] Claim #14 (assignee, `agent-assigned`, comment)
- [x] Measure candidate layouts and the pre-settled pose (above)
- [x] Write this plan

### Phase 2: Simulation

- [ ] `Weave.setTension`, `Weave.setPoses` (kept for tests/tools), `settleWeave`, `weaveDesignFromDescription`, named planWeave errors
- [ ] `crossings` in the scene description, validation, `removeStick` cleanup
- [ ] `bomb-presets.ts`; Scene dropdown entries
- [ ] `DemoScene`: woven builder scenes; bomb presets settled at load
- [ ] `SceneSettler`: weave tension, longer settle, hold damping
- [ ] Save/load format v2 with crossings and a v1 migration

### Phase 3: UI

- [ ] Edit in builder button (scene controls, `index.html`, `main.ts`)
- [ ] Builder passes the weave to the settler

### Phase 4: Tests

- [ ] Vitest `bomb-presets.test.ts`: each preset, built through `DemoScene`, has settled at load
      and stays put for 5 s (KE, in-plane creep, vertical settling, stored energy within 0.1%),
      load-bearing contacts below 0.8 of μ (so below 1), stress below the modulus of rupture;
      `SimController.reset()` returns to the settled state
- [ ] Vitest: preset descriptions are valid; the standard one is `BASKET_WEAVE`'s layout
- [ ] Vitest: description crossings validation, `removeStick`, woven builder scene build errors
- [ ] Vitest: `SceneSettler` with a weave tensions, settles, and Reset to building / settled
      re-applies the tension
- [ ] Vitest: scene file round-trips crossings, v1 files migrate, bad crossings are refused
- [ ] Playwright (lean, one spec): choose the basket weave, it is tensioned and settled; Reset
      keeps it; Edit in builder shows its six sticks

### Phase 5: Independent review

- [ ] Separate agent reviews the full diff against #14 (correctness, missed requirements, tests,
      regressions, security of the file format, performance, accessibility)
- [ ] Address all significant findings (or record why not, below)

### Phase 6: Verification and PR

- [ ] `npm run verify` and `npm run test:e2e` pass
- [ ] Merge `origin/main`, push, open the PR (`Closes #14`)
- [ ] Update #14's task list; comment on #61 and #15 (presets hold at ζ = 0.5 for now)

## Assumptions

- "Basic 4-stick bomb" and "5-stick star" are replaced by what holds (ADR 004); the cobra weave
  stays a stretch goal, not done here.
- Bomb presets use their own sticks (standard or mini), not the Stick panel's applied stick.
- Editing which stick goes over at a crossing has no UI yet; that belongs with #47 (pre-bent
  sticks woven over and under). Moving or turning a woven stick works while its crossings stay
  the same pairs.

## Review findings

(filled in after the review)
