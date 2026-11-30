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
- **Energy source: Jolt's position correction (Baumgarte), not restitution or friction.**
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

  How likely the cycle is to die off rises steadily as the Baumgarte factor drops, and the
  stored energy stays put. The penetration correction at the heavily loaded crossings (≈ 8 N
  each) moves the bodies without any matching velocity change. While the weave rocks, that does
  net work on the weave. #83's observation (the ground slab's size decides whether the bomb arms)
  fits this: any bit-level change to the contacts picks whether the cycle starts.

- Settling procedures tried as whole-run sweeps (20 perturbations × ground sizes 2, 4, 10, 20 m;
  arm cap 15 s; then a 5 s hold at play damping):

  | Variant                                    | Armed               | Arm time max | Hold peak (rest speed 0.05)  |
  | ------------------------------------------ | ------------------- | ------------ | ---------------------------- |
  | current (Baumgarte 0.2), 2 / 4 / 10 / 20 m | 19/18/18/17         | 10.8 s       | ≤ 0.01 cm/s                  |
  | restitution 0 while loading                | worse (9/20 at 2 m) | —            | —                            |
  | stick and ground friction ×2 while loading | 19/20               | 11.9 s       | —                            |
  | body damping 20/s while loading            | 79/80               | 13.3 s       | ≤ 0.014                      |
  | body damping 50–100/s while loading        | 80/80               | 12.5 s       | **up to 9 cm/s**: false rest |
  | **Baumgarte 0.05 (model setting)**         | **80/80**           | **4.1 s**    | ≤ 0.012                      |
  | Baumgarte 0.02                             | 80/80               | 5.8 s        | up to 0.29: soft             |

  Damping while loading only hides the cycle: at 50/s and above it "arms" bombs that start
  flapping again at play. Baumgarte 0.05 removes the source. Arming time is 1.2–4.1 s on every
  ground and perturbation (median ≈ 3 s, up from 1.9 s), so it is no longer chaotic, and every
  armed bomb holds.

## Decision

1. **Model fix:** `DEFAULT_PHYSICS_SETTINGS.baumgarte = 0.05` (Jolt's `mBaumgarte`, default 0.2),
   applied to every world. A penetration still closes within ~3 ms at 3840 Hz with 2 position
   steps. The whole suite (622 tests: three-point bend, release energy, explosions, presets,
   ground, weaves) was run with it. Only `weave.test.ts`'s 3 s settle cap failed, because loading
   now takes ≈ 3 s. Recorded as an ADR 001 amendment (§4's settings), as ADR 004 did for #61.
2. **Bounded arming with a clear outcome:** `WeaveLoader` runs on #67's `SceneSettler`, so the
   woven bomb and the builder's woven Settle share one "load, then wait for rest" path, with
   #67's 20 s cap. The loader gains an `unsettled` phase: still moving when time ran out, at play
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

- [x] `PhysicsSettings.baumgarte` (default 0.05), applied in `PhysicsWorld`
- [ ] `weave.test.ts`: settle cap from the new measurement; re-run it under the perturbation set
      (#84 task 4)
- [ ] ADR 001 amendment: cause, measurements, the new setting; ADR 004 cross-reference

### Phase 3: one bounded loading path

- [ ] `WEAVE_TENSION_SECONDS` moves to `weave.ts` (no import cycle); re-exported where it was
- [ ] `SceneSettler.onFinish(listener)`: called on the frame settling ends
- [ ] `WeaveLoader` on `SceneSettler`: phases `loading | armed | unsettled`, `onArmed` kept,
      `onFinish(outcome)` added, capture/restore via the settler, save on arming, 20 s cap
- [ ] Explosion panel: user friction applies once loading ends (armed _or_ unsettled); an
      `unsettled` bomb is announced in the panel's status line
- [ ] Comments that call arming chaotic (`woven-scenes.ts`, `scene-settler.ts`, `demo-scene.ts`,
      tests) updated

### Phase 4: automated tests (Vitest; e2e unchanged in behaviour)

- [ ] `woven-bomb-robustness.test.ts`: the five arm-and-hold cases stay (arm ≤ 8 s, then 5 s hold)
- [ ] The rest of the 20-perturbation set (spacing 0, ±0.05, ±0.1 mm × jitter 0, ±1e-9, 1e-6), plus
      incidental changes (ground 2, 4, 20 m), arm-only, each ≤ 8 s, in parallel test files so
      `npm run verify` stays reasonable
- [ ] `weave-loader.test.ts`: arming via the settler (save frame, Reset, resume); an `unsettled`
      outcome (a rest speed no weave reaches, short cap) fires `onFinish`, saves nothing, and
      leaves play damping
- [ ] `world.test.ts`: the Baumgarte setting reaches Jolt
- [ ] e2e: `explosion.spec.ts` arm timeout comment (≈ 3 s of sim time now)

### Phase 5: independent review

- [ ] A separate agent with fresh context reviews the full diff against #84: correctness,
      missed requirements, test coverage, regressions, security, performance, accessibility
- [ ] Address every significant finding, or record here why not

### Phase 6: verification and PR

- [ ] `npm run verify` and `npm run test:e2e` pass
- [ ] Merge `origin/main`, push, open the PR with `Closes #84` (do not merge)

## Assumptions

- #84's task "ship #14's presets" is done already: #14 closed with #15's woven bomb as the one
  preset (PR #81). The mini-stick weave is not a preset; it is measured here as an observation
  only.
- The robustness bound asserted in tests is 8 s (the guidance's 8–10 s); the runtime cap is #67's
  20 s, shared with the builder.
