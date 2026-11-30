# Issue #14: Preset stick bomb configurations

Issue: [#14](https://github.com/ardalis/StickPhysics/issues/14) (story [#3](https://github.com/ardalis/StickPhysics/issues/3)).
Branch: `feat/14-bomb-presets`.

## Unified with #15's woven bomb (latest)

#15 (PR #85) merged a woven bomb scene (`'basket-weave'`, "Woven bomb (3 × 3)"): the same
basket weave layout, loaded live by `WeaveLoader` (tension at ζ = 0.5, wait until it is at rest
with no time limit, arm at play damping, save a snapshot so Reset returns to the armed bomb).
This branch ships no preset of its own, so the Scene dropdown has that one bomb and no
duplicate. Unification:

- #15's arm-then-snapshot flow is the cleaner one, because it never switches to play damping
  while the weave still moves. The builder's woven Settle now works the same way. It uses #15's
  resumable `Weave.tension(seconds, elapsed)` (a save records how far the ramp had got, and Reset
  resumes it there), it ends only once the weave is at rest (no 4 s cap; the progress bar stops
  at 99% until then), and it then switches to play damping. My own per-substep listener and
  `STICK_SIM_TUNING.weaveTensionSeconds` are gone in favour of #15's `WEAVE_TENSION_SECONDS`.
- `basketWeaveDescription` (the builder's woven description) is now derived from `weave.ts`'s
  `basketWeave`, the layout #15's bomb uses, so the layout exists once.
- `DemoScene.weave` stays #15's `WeaveLoader`; the builder's woven weave is
  `DemoScene.builderWeave`.

**Perturbation check of #15's preset flow** (Node 24, the version CI pins since #82; table
surface; `WeaveLoader` as `DemoScene` builds it; arming waits up to 15 s, then a 5 s hold at play
damping):

| Spacing change | jitter 0     | +1e-9           | −1e-9  | +1e-6   |
| -------------- | ------------ | --------------- | ------ | ------- |
| 0              | armed 1.94 s | 4.50 s          | 1.80 s | 10.84 s |
| +0.1 mm        | 3.20 s       | 2.55 s          | 5.67 s | 3.54 s  |
| −0.1 mm        | 2.22 s       | 1.63 s          | 8.09 s | 3.49 s  |
| +0.05 mm       | 2.87 s       | **not in 15 s** | 5.62 s | 4.52 s  |
| −0.05 mm       | 4.63 s       | 2.01 s          | 1.30 s | 4.38 s  |

All 19 runs that armed then held for 5 s, with peak point speed 0.0040–0.0095 cm/s (the rest
speed is 0.05). The builder's woven Settle gave the same times on the same cases (same
dynamics). `src/sim/woven-bomb-robustness.test.ts` asserts the requested set (as designed,
±0.1 mm spacing, ±1e-9 jitter: armed in 1.8–4.5 s): each arms within 8 s and then holds for 5 s
(peak speed below the rest speed, KE < 1e-9 J, < 20 µm creep, energy drift < 0.1%, nine
load-bearing contacts below 0.8 μ). `woven-scene.test.ts` runs the builder's Settle on the same
set. The one case that did not arm within 15 s is #84: arming time is chaotic, and some float
paths keep a cm/s flap under the settling ratio for a long time. The preset never arms while
moving, so it never holds a moving bomb at play damping. On such a path it simply keeps loading.

## Earlier outcome: this branch's own presets were dropped (perturbation check, after CI)

The two presets below (basket weave, mini basket weave) were shipped in PR #81 at head
`c19e4ea` and then **removed**. CI (Linux, Node 22) failed the mini weave: it never came to rest,
peaking at 5.7 cm/s in the hold, where the same test passed on Windows with Node 24. Reproduced
locally under Node 22. A perturbation check then showed that **both** presets are on a knife
edge. In the table, spacing perturbations are added to every crossing offset, and jitter is a
relative change of each stick's x, z and yaw. Settle time is sim time to the equilibrium
detector, at settling damping, with the cap in brackets. "Hold" is the peak point speed over a
5 s hold at play damping afterwards.

| Weave, ramp, settling ζ            | Node | Came to rest in time    | Did not (hold peak 4.5–14 cm/s) |
| ---------------------------------- | ---- | ----------------------- | ------------------------------- |
| basket, 0.5 s, 0.5 (shipped) [3 s] | 22   | 5 of 7 (1.47–2.21 s)    | 2 (+0.1 mm; 1e-6)               |
| basket, 0.5 s, 0.5 [3 s]           | 24   | 4 of 7 (1.79–2.87 s)    | 3 (one came to rest just after) |
| mini, 0.5 s, 0.5 (shipped) [3 s]   | 22   | 4 of 7                  | 3 (incl. the unperturbed one)   |
| mini, 0.5 s, 0.5 [3 s]             | 24   | 6 of 7                  | 1 (+0.05 mm)                    |
| basket, 0.5 s, 0.5 [8 s]           | 24   | 8 of 10 (1.7–4.6 s)     | 2 never                         |
| basket, other ramps / ζ 0.7 [8 s]  | 24   | 6–9 of 10 (up to 7.5 s) | 1–4 never                       |
| mini, 1 s, 0.7 (best) [3 s]        | 24   | 14 of 20 (1.49–2.14 s)  | 6                               |
| mini, 1 s, 0.7 (best) [3 s]        | 22   | 15 of 20                | 5                               |

Every run that came to rest held for 5 s at play damping (peak ≤ 0.0074 cm/s). Every run still
moving at the switch kept a cm/s flap, mostly in the free tips, with the stored energy
unchanged. So a woven bomb holds once at rest, but **whether** it comes to rest depends on the
exact float sequence. Neither preset passes "holds under ±0.1 mm or ±1e-9 perturbation", so
neither ships. The cause is filed as [#84](https://github.com/ardalis/StickPhysics/issues/84)
(physics, sub-issue of #3), which blocks #14. PR #81 no longer closes #14.

What stays in the PR (all independent of how long a weave takes to rest):

- woven scene descriptions (`crossings`), their validation and edits;
- building a woven description as a weave in the builder, and the builder refusing height,
  tilt and bend edits on woven sticks;
- Settle loading a weave (per-substep ramp, deterministic across Reset), ending at rest or at a
  4 s cap;
- file format version 3 with crossings;
- `basketWeaveDescription` (`src/sim/woven-scenes.ts`), used by the tests and ready for presets
  once #84 is fixed.

Removed: the Scene dropdown entries, the settle at load in `DemoScene`, Edit in builder, the
`main.ts` and stick-panel changes, `bomb-presets.test.ts` and the e2e spec. The woven tests now
assert only outcomes that hold on every float path: loading, determinism of Reset, the stored
energy staying put. They no longer assert "comes to rest within the cap".

The sections below are the history of the work up to that point.

## Context

#13 (ADR 004) left a proven bomb, `BASKET_WEAVE` (`src/sim/weave.ts`): a 3 × 3 basket weave of
six standard sticks that holds by friction for 5 s at the settling damping ratio ζ = 0.5. The
classic diagonal 4- and 5-stick bombs relax to straight, tilted sticks in this model (ADR 004).
At the play ratio the free tips fluttered (#61). #61 merged while this was in progress (PR #77,
the cause was Jolt skipping slow rotations, fixed by #34 / PR #74), so after merging `main` the
presets settle at ζ = 0.5 and then hold at the play ratio, ζ = 0.05, as `weave.test.ts` now does.

The issue's task list asked for a basic 4-stick bomb, a 5-stick star, and a cobra weave (stretch).
The first two are known not to hold (ADR 004); this plan ships the weaves that do and updates the
task list to match.

## Layouts measured (headless, Vitest, ADR 001 world settings, table surface, ζ = 0.5, 0.5 s tension ramp)

Measured before #74 merged; the two shipped presets were re-measured after it (below).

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

**The shipped presets after merging #74/#77**, through `DemoScene` (settle at ζ = 0.5, then a
5 s hold at the play ratio ζ = 0.05; `bomb-presets.test.ts`):

| Preset            | Settled | Stored | Hold KE   | Moved (in-plane / vertical) | Peak speed | Utilization | Stress |
| ----------------- | ------- | ------ | --------- | --------------------------- | ---------- | ----------- | ------ |
| basket-weave      | 1.93 s  | 118 mJ | 3.5e-13 J | 0.002 µm / 0.3 µm           | 0.005 cm/s | 0.37        | 0.62   |
| mini-basket-weave | 1.34 s  | 39 mJ  | 3.6e-13 J | 0.2 µm / 0.3 µm             | 0.006 cm/s | 0.34        | 0.64   |

## Loading "already settled"

**Settle at load time.** A pre-settled pose was measured first: the standard weave's settled
segment poses (rounded to 0.01 µm / 1e-9) loaded into a fresh world, rest angles straight, did
**not** come back to rest (it moved 3.5 mm, KE 5.5e-6 J; contacts start cold, without the
solver's warm-start impulses). The mini weave re-settled within 0.8 s after moving 0.35 mm. So
`DemoScene` builds the preset stress-free, tensions it (0.5 s ramp) under ζ = 0.5 and steps until
the equilibrium detector says it has settled (≤ 3 s of sim time), then sets the play ratio,
before the scene is handed to the app. The controller's initial snapshot is therefore the settled weave, and Reset returns to
it. Cost: 1.3–1.9 s of sim time stepped synchronously when the preset is chosen, measured in
Chromium (Playwright, this machine) at about **4.5 s** of wall time for the basket weave and
**2.5 s** for the mini one (after #74; 3.2 s and 2.2 s before it, when the basket weave settled
in 1.49 s). The Scene dropdown shows "Settling the bomb…" first and waits 200 ms (so
arrowing through the list does not build every bomb on the way).

Settling at other settings (sim time from the start of loading until the detector says at rest;
the cap is 3 s, after which the scene loads where it got to, `DemoScene.bombSettleSeconds` is
`Infinity` and the app warns on the console):

| Preset            | table (default) | carpet | wood floor | 0 g            | 2 g    | 50 m/s² |
| ----------------- | --------------- | ------ | ---------- | -------------- | ------ | ------- |
| basket-weave      | 1.93 s          | > 3 s  | 2.68 s     | never (drifts) | 1.30 s | 1.34 s  |
| mini-basket-weave | 1.34 s          | 1.10 s | > 3 s      | never (drifts) | 1.10 s | 1.06 s  |

(After merging #74.) Before #74, the over-cap cases were a free tip fluttering at ζ = 0.5
(peaks ≈ 6–8 cm/s, no contact on it) for a few seconds before it came to rest, with the stored
energy kept. At 0 g nothing presses the weave onto the ground and it drifts off. The hold is
proven at the default table surface and standard gravity.

## Design

- `src/sim/scene-description.ts`: an optional **`crossings`** list on `SceneDescription`
  (`{ a, b, over }` stick ids). A description with crossings is a **woven** scene. Validation:
  ids exist, `a ≠ b`, `over` is `a` or `b`, each pair once. `removeStick` drops the removed
  stick's crossings. Geometry (whether listed pairs really cross) is checked when the weave is
  planned, so the builder reports it as a build error, naming stick ids.
- `src/sim/bomb-presets.ts` (no Jolt): `BOMB_PRESETS` (`basket-weave`, `mini-basket-weave`), each
  a woven `SceneDescription` (`basketWeaveDescription`); labels live in `scene-presets.ts`. Every stick is held, so the builder
  shows the weave as built until Settle.
- `src/sim/scene-presets.ts`: the two bomb presets join the Scene dropdown.
- `src/sim/weave.ts`: `Weave.setTension(fraction)` (deterministic loading, for the settler and
  snapshots) and `weaveDesignFromDescription`; `planWeave` errors name sticks by name;
  `settleWeave` (tension + step to equilibrium).
- `src/sim/demo-scene.ts`: a woven builder description is built with `buildWeave` (sticks at
  their x, z and yaw; height and tilt come from the weave), held as described. A bomb preset is
  built from its description, released, and settled at load at ζ = 0.5. `DemoScene.weave`.
- `src/sim/scene-settler.ts`: optional weave tension (in a woven scene it replaces #47's ramp
  for held bent sticks). Settle ramps the rest shapes to straight
  every substep (as a function of the frame's sim time and the substep index since Settle
  started, so a Reset re-applies it exactly), ends once the weave is loaded and at rest (the
  equilibrium detector, at most `WEAVE_SETTLE_SECONDS` = 4 s), then returns to play damping.
- `src/sim/scene-file.ts`: format version 3 writes `scene.crossings` (#47 took version 2 for a
  stick's pre-bend and merged first); a migration gives version 2 files an empty list, and a
  missing list reads as none. Crossing ids are renumbered with the
  sticks.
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

- [x] `Weave.setTension`, `settleWeave`, `weaveDesignFromDescription`, named `planWeave` errors
      (a `setPoses` for the pre-settled pose was tried and dropped, see above)
- [x] `crossings` in the scene description, validation, `removeStick` cleanup
- [x] `bomb-presets.ts`; Scene dropdown entries
- [x] `DemoScene`: woven builder scenes; bomb presets settled at load
- [x] `SceneSettler`: weave tension, longer settle, hold damping
- [x] Save/load format v2 with crossings and a v1 migration

### Phase 3: UI

- [x] Edit in builder button (scene controls, `index.html`, `main.ts`)
- [x] Builder passes the weave to the settler

### Phase 4: Tests

- [x] Vitest `bomb-presets.test.ts`: each preset, built through `DemoScene`, has settled at load
      and stays put for 5 s (KE, in-plane creep, vertical settling, stored energy within 0.1%),
      load-bearing contacts below 0.8 of μ (so below 1), stress below the modulus of rupture;
      `SimController.reset()` returns to the settled state
- [x] Vitest: preset descriptions are valid; the standard one is `BASKET_WEAVE`'s layout
- [x] Vitest: description crossings validation, `removeStick`, woven builder scene build errors
- [x] Vitest: `SceneSettler` with a weave tensions, settles, and Reset to building / settled
      re-applies the tension
- [x] Vitest: scene file round-trips crossings, v1 files migrate, bad crossings are refused
- [x] Playwright (lean, one spec): choose the basket weave, it is tensioned and settled; Reset
      keeps it; Edit in builder shows its six sticks

### Phase 5: Independent review

- [x] Separate agent reviews the full diff against #14 (correctness, missed requirements, tests,
      regressions, security of the file format, performance, accessibility)
- [x] Address all significant findings (or record why not, below)

### Phase 6: Verification and PR

- [x] `npm run verify` and `npm run test:e2e` pass
- [x] Merge `origin/main`, push, open the PR (`Closes #14`)
- [x] Merge `origin/main` (#61 merged meanwhile): switch presets and woven Settle to play damping
      after settling, re-measure
- [x] Merge `origin/main` again (#47 merged): file format version 3; the settler's woven loading
      replaces #47's held-bent-stick ramp in a woven scene (both would set the rest angles)
- [x] Update #14's task list; comment on #15 (presets hold at play damping, ready for explosion
      triggers) and on #47 (woven sticks ignore pose fields other than x, z, yaw)

## Assumptions

- "Basic 4-stick bomb" and "5-stick star" are replaced by what holds (ADR 004); the cobra weave
  stays a stretch goal, not done here.
- Bomb presets use their own sticks (standard or mini), not the Stick panel's applied stick.
- Editing which stick goes over at a crossing has no UI yet: filed as
  [#78](https://github.com/ardalis/StickPhysics/issues/78) (story #3's "which side of a
  neighbour" criterion). Moving or turning a woven stick works while its crossings stay the same
  pairs; Add stick and Duplicate in a woven scene fail with a message naming the new crossing.

## Review findings

A separate agent reviewed the full diff. Addressed:

1. **#47 also claims file format version 2.** #47 merged first, so this branch writes version 3,
   with a 2 → 3 migration after #47's 1 → 2; a missing `crossings` list also reads as none.
   Woven sticks ignore #47's pre-bend (the weave sets the shape), and the builder refuses
   height, tilt and bend edits on them.
2. **Stick panel Apply on a bomb preset re-ran the settle for nothing** (bombs use their own
   sticks): `main.ts` no longer rebuilds a bomb preset on Apply.
3. **A bomb that does not settle by the cap was loaded silently:** `DemoScene.bombSettleSeconds`
   reports the settling time (`Infinity` past the cap) and `main.ts` warns on the console.
   Measured at other surfaces and gravities (table above); kept the 3 s cap rather than freezing
   the page longer.
4. **Height and tilt edits did nothing on woven sticks:** the builder now refuses them with a
   status message ("In a woven bomb the weave sets each stick's height and tilt"). Crossing
   editing is #78.
5. **Pre-bend (#47) on woven sticks:** documented on `SceneDescription.crossings`: woven sticks
   ignore every pose field except x, z and yaw.
6. **The status live region appeared with its text:** `#bomb-status` is now always rendered,
   outside the hidden section (it takes no room when empty).
7. **Edit in builder dropped focus** (the button hides): focus moves to the Scene select.
8. **Arrowing through the Scene list built every bomb on the way:** the bomb build waits 200 ms
   and only the latest choice runs; loading a configuration cancels a pending one.
9. **The builder's woven Settle had a fixed length.** After merging #74 it mattered: the
   builder's Settle of the basket weave never came to rest. Two causes, both fixed: the settler
   stepped the loading ramp once a frame (sim time only advances per frame), and that stepped
   ramp left the tips in a flutter that never died down (the same build with `Weave.tension`'s
   per-substep ramp settles in 1.93 s), so the ramp now advances every substep; and a weave's
   Settle now ends on the equilibrium detector (capped at 4 s) instead of a fixed time, so it
   switches to play damping only once at rest. Plain builder scenes keep #12's fixed 1 s.
10. Nits: the settler's substep listener now sets the tension only when it changes (and its
    comment is fixed); the crossing-count cap uses the file's stick count; plan text corrected.

Not changed, with reasons:

- **Import or share link of a bomb preset settles synchronously without the status:** rare,
  and routing `applyConfiguration` through the deferred path would mean more `main.ts` changes
  while other branches touch it. The page still loads the bomb settled.
- **A loaded file can carry crossings whose geometry fails** only when the builder builds it:
  the builder then shows the error and keeps the running scene, as for any build error.
