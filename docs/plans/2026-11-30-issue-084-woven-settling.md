# Issue #84: woven bombs settle chaotically

- Issue: https://github.com/ardalis/StickPhysics/issues/84 (part of #3)
- Branch: `fix/84-woven-settling`
- Related: #13 / ADR 004 (the basket weave), #61 / #74 (the play-damping flutter), #67 / PR #91
  (`settleUntilEquilibrium`, merged), #83 / PR #88 (10 m ground, merged), #15 (`WeaveLoader`),
  #62 (twist joints by default, in progress elsewhere).

## Characterisation (headless probes, Node 24, table surface, ADR 001 world)

The failing case is the issue's: `BASKET_WEAVE` with +0.05 mm spacing and +1e-9 jitter, which
never armed in 15 s.

- **Which stick, which mode.** The "flap" is column-1 and column-3 (sticks 3 and 5) pitching as
  rigid bodies about world x. Every segment has the same ω (±0.9–1.6 rad/s), and the bend and
  twist angles stay fixed to ±0.05 mrad. The crossings move with them, so it is **the whole weave
  rocking** on its middle row's two ground contacts (row-2, segments 0 and 8), the same mode #61
  found at play damping. The free tips move most because they are farthest from that line:
  ±1 mm, 4–8 cm/s.
- **Frequency.** About 10 Hz. Each cycle ends with the column tips (segment 0) striking the
  ground at 7–8 cm/s and coming back at 4–5 cm/s.
- **Sustained, not slowly damped.** Under ζ = 0.5 the stored elastic energy creeps _up_
  (1178 → 1181.5 sim units in 7 s, with jumps of +7). Joint damping cannot touch the mode,
  because nothing bends.
- **Lowering Jolt's Baumgarte factor stops it; restitution, friction and damping do not.**
  Each setting was switched on the _same_ stuck state (snapshots at t = 4–12 s, run 4 s more),
  so the comparison is not swamped by chaos:

  | Change on a stuck state                                                                                                         | Came to rest | Stored energy afterwards   |
  | ------------------------------------------------------------------------------------------------------------------------------- | ------------ | -------------------------- |
  | none (Baumgarte 0.2)                                                                                                            | 0 of 5       | —                          |
  | restitution 0                                                                                                                   | 0 of 4       | —                          |
  | Baumgarte 0.1                                                                                                                   | 2 of 4       | unchanged                  |
  | Baumgarte 0.05                                                                                                                  | 3 of 4       | unchanged                  |
  | Baumgarte 0.02                                                                                                                  | 4 of 4       | unchanged                  |
  | penetration slop 0.001 / 0.003 cm                                                                                               | 4 of 4       | +7–9%: another equilibrium |
  | position steps 0 / 8, ζ 0.9, friction ×3 or ×0.3, 40 velocity steps, warm start off, no manifold reduction, angular damping 5/s | 0            | —                          |

  The lower the Baumgarte factor, the more often the cycle dies off, and the stored energy
  stays put. The suspected mechanism: the penetration correction at the heavily loaded crossings
  (≈ 8 N each) moves the bodies without changing their velocities, so while the weave rocks it
  can do net work on the weave. No energy budget was measured. Zero position steps (no
  correction, so penetration builds up) did not stop the cycle either, which this does not
  explain. #83's observation (the ground slab's size decides whether the bomb arms) fits a cycle
  that bit-level changes to the contacts can start or not.

- Settling procedures tried as whole-run sweeps (20 perturbations × ground sizes 2, 4, 10, 20 m;
  arm cap 15 s; then a 5 s hold at play damping):

  | Variant                                    | Armed               | Arm time max | Hold peak (rest speed 0.05)  |
  | ------------------------------------------ | ------------------- | ------------ | ---------------------------- |
  | current (Baumgarte 0.2), 2 / 4 / 10 / 20 m | 19/19/18/17         | 10.8 s       | ≤ 0.01 cm/s                  |
  | restitution 0 while loading                | worse (9/20 at 2 m) | —            | —                            |
  | stick and ground friction ×2 while loading | 19/20               | 11.9 s       | —                            |
  | body damping 20/s while loading            | 79/80               | 13.3 s       | ≤ 0.014                      |
  | body damping 50–100/s while loading        | 80/80               | 12.5 s       | **up to 9 cm/s**: false rest |
  | **Baumgarte 0.05 (model setting)**         | **80/80**           | **4.1 s**    | ≤ 0.012                      |
  | Baumgarte 0.02                             | 80/80               | 5.8 s        | up to 0.29: soft             |

  Damping while loading only hides the cycle: at 50/s and above it "arms" bombs that start
  flapping again at play. Baumgarte 0.05 stops the cycle in every whole run. Arming time is
  1.2–4.1 s on every ground and perturbation (median ≈ 3 s, up from 1.9 s): it still varies, but
  it is bounded, and every armed bomb holds.

## Decision

1. **Model fix, scoped to weaves:** a world with a weave runs at `mBaumgarte` 0.05
   (`WEAVE_PHYSICS_SETTINGS` in `weave.ts`, which `buildWeave` sets through the new
   `PhysicsWorld.setPhysicsSettings`). This applies while loading and in play. Every other world
   keeps ADR 001's settings, with `mBaumgarte = 0.2` (Jolt's default) now explicit. A penetration
   still closes within ~3 ms at 3840 Hz with 2 position steps. This is recorded as an ADR 001
   amendment, as ADR 004 did for #61. It was first made global (see "After merging main"
   below): the suite passed except for `weave.test.ts`'s 3 s settle cap, but #97's new
   `user-press-layout.test.ts` then failed.
2. **Bounded arming with a clear outcome:** `WeaveLoader` runs on #67's `SceneSettler`, so the
   woven bomb and the builder's woven Settle share one "load, then wait for rest" path. The bomb
   gives up after `WEAVE_LOAD_MAX_SECONDS` = 10 s (2.5× the slowest measured, 4.1 s); the
   builder keeps #67's 20 s for arbitrary layouts. The loader gains an `unsettled` phase: still moving when time ran out, at play
   damping, nothing saved, and the Explosion panel says so. It never waits silently.
3. No settling-only workaround (damping, restitution, friction): the measurements show those
   either do nothing or hide the cycle.

## Phases

### Phase 1: claim and characterise

- [x] Claim #84 (assignee, `agent-assigned`, comment)
- [x] Probe the failing case: stick, mode, frequency, energy (above)
- [x] Toggle experiments on stuck states; whole-run sweeps of settling procedures (above)
- [x] Merge `origin/main` (#88 10 m ground, #91 `settleUntilEquilibrium`)

### Phase 2: model fix

- [x] `PhysicsSettings.baumgarte` (default 0.2, explicit); `PhysicsWorld.setPhysicsSettings`;
      `buildWeave` sets `WEAVE_PHYSICS_SETTINGS` (0.05)
- [x] `weave.test.ts`: settle cap from the new measurement; re-run it under the perturbation set
      (#84 task 4)
- [x] ADR 001 amendment: cause, measurements, the new setting; ADR 004 cross-reference

### Phase 3: one bounded loading path

- [x] `WEAVE_TENSION_SECONDS` moves to `weave.ts` (no import cycle); re-exported where it was
- [x] `SceneSettler.onFinish(listener)`: called on the frame settling ends
- [x] `WeaveLoader` on `SceneSettler`: phases `loading | armed | unsettled`, `onArmed` kept,
      `onFinish(outcome)` added, capture/restore via the settler, save on arming, 10 s cap
- [x] Explosion panel: user friction applies once loading ends (armed _or_ unsettled); an
      `unsettled` bomb is announced in the panel's status line
- [x] Comments that call arming chaotic (`woven-scenes.ts`, `scene-settler.ts`, `demo-scene.ts`,
      tests) updated

### Phase 4: automated tests (Vitest; e2e unchanged in behaviour)

- [x] `woven-bomb-robustness.test.ts`: the five arm-and-hold cases stay (arm ≤ 8 s, then 5 s hold)
- [x] The rest of the 20-perturbation set (spacing 0, ±0.05, ±0.1 mm × jitter 0, ±1e-9, 1e-6), plus
      incidental changes (ground 2, 4, 20 m), arm-only, each ≤ 8 s, in parallel test files so
      `npm run verify` stays reasonable
- [x] `weave-loader.test.ts`: arming via the settler (save frame, Reset, resume); an `unsettled`
      outcome (a rest speed no weave reaches, short cap) fires `onFinish`, saves nothing, and
      leaves play damping
- [x] `world.test.ts`: the Baumgarte setting reaches Jolt, at creation and via `setPhysicsSettings`,
      and survives a restore; `weave.test.ts` / `woven-scene.test.ts`: only weave worlds switch
- [x] e2e: `explosion.spec.ts` arm timeout comment (≈ 3 s of sim time now)

### Phase 5: independent review

- [x] A separate agent with fresh context reviews the full diff against #84: correctness,
      missed requirements, test coverage, regressions, security, performance, accessibility
- [x] Address every significant finding, or record here why not

Review findings (fresh-context agent; it re-ran the issue's case: still loading at 8 s at
Baumgarte 0.2, armed at 3.18 s at 0.05; no state-machine bugs found). Addressed:

1. **The cause was stated more firmly than the evidence.** The ADR, the plan and the code
   comments now say that lowering `mBaumgarte` stops the cycle, and name position correction
   only as the suspected mechanism, noting that zero position steps did not help and that no
   energy budget was measured.
2. **The global change also affects joints, and that was unmeasured.** Re-measured at 0.05 vs 0.2
   (ADR 001 amendment table): three-point bend unchanged; joint gap 5× larger but ≤ 0.81 µm;
   release peak KE ÷ stored within 1.4 points; cascade peak shares 15–26% (were 22–28%).
3. **No test for the "could not settle" UI message.** It is now `wovenBombOutcomeMessage` in
   `src/ui/settle-format.ts`, unit tested, and it names the fastest stick.
4. **The message outlived a Reset.** A Reset that reloads the bomb now replaces it with "Loading
   the bomb again…".
5. **A 20 s give-up is longer than the 8–10 s asked for.** The woven bomb now gives up after 10 s
   (`WEAVE_LOAD_MAX_SECONDS`), and `weave-loader.test.ts` asserts that.
6. **"No longer chaotic" overstated it.** Now "bounded (1.2–4.1 s)".
7. **`WeaveLoaderState`'s phase names differ from the loader's.** Documented as the settler's
   state, to pass back to `restore` only.
8. Nits: the grounds test's 4 m case is now a layout that really failed there at 0.2 (the 4 m
   baseline was run for this: 19 of 20 armed, so the plan's 18 was corrected); ADR 004's 1.9 s
   now notes 3.3 s; the issue comment's plan path was corrected.

Found while checking other sticks: a jumbo-stick woven bomb never comes to rest, at either
setting (0.40 cm/s at 0.2, 0.16 cm/s at 0.05, after 15 s). It is older than this change (#14's
table had it), so it is filed as #99. With this change the panel reports it instead of loading
for ever.

After merging main (#97's `user-press-layout.test.ts`): with 0.05 in every world, its
frictionless stick, held only by a press guide (#55), slid 143–275 µm sideways during the 5 s hold
(the bound is 50 µm), with a KE burst of 4.4e-4 of the stored energy. A guide override of 8
position steps helped, but 16 was worse than 8, so it is not reliable. At 0.2, one of five
±0.1–0.2 mm press positions already failed its KE bound, so that scene is on a knife edge itself.
Turning 0.05 on only while loading and back to 0.2 at arming was measured too (40 runs): every
bomb armed, but 23 then went over the rest speed in the hold, at up to 14 cm/s. So the setting is
scoped to worlds with a weave, for play as well. ADR 001's amendment records both rejected
scopes. The re-measurement in finding 2 now explains why the setting is not global.

A second fresh-context review of the scoping commit found nothing important. Every woven path
goes through `buildWeave` before its first step; worlds are never reused; snapshots cannot cross
a settings change, because adding the weave changes the world's topology. Addressed:
`buildWeave` switches settings only after the weave is fully built, and its doc says it overrides
the world's own settings; `WEAVE_PHYSICS_SETTINGS` is exported; new tests: per-scene scoping
(`woven-scene.test.ts`) and settings surviving a restore (`world.test.ts`); the ADR's joint-drift
sentence now says it was measured on single sticks; ±0.05–0.1 mm wording. Not done: validating
`setPhysicsSettings` input (constructor overrides are not validated either; this is an internal API).

### Phase 6: verification and PR

- [ ] `npm run verify` and `npm run test:e2e` pass
- [ ] Merge `origin/main`, push, open the PR with `Closes #84` (do not merge)

## Assumptions

- #84's task "ship #14's presets" is done already: #14 closed with #15's woven bomb as the one
  preset (PR #81). The mini-stick weave is not a preset; it is measured here as an observation
  only.
- The mini-stick weave (an observation, not a test): 20 of 20 layouts armed in 1.5–2.8 s on the
  10 m ground, and each then held (peak ≤ 0.0064 cm/s).
- The robustness bound asserted in tests is 8 s (the guidance's 8–10 s); the runtime cap is #67's
  20 s, shared with the builder.
