# Issue #119: the app crashed while rotating a builder stick across another

<https://github.com/ardalis/StickPhysics/issues/119>

## Findings

The issue's screenshot shows the console:
`NonFiniteBodyStateError: PhysicsWorld.step: stick 1 segment 0 … has a non-finite position
(-1.2e-15, Infinity, 0) after frame 1`, with five held standard sticks in the builder, weaving on,
Stick 4 turned to 23°, and crossings Stick 4 over Stick 3 and Stick 5 over Stick 4.

Reproduced headless (scratch sweep): sticks 1–5 added at their default places (z = 0, 2, 4, 6,
8 cm), Stick 5 turned 90° and moved to (4, 4) cm so it crosses all the others, then Stick 4 turned
to 24–29° → the world throws `NonFiniteBodyStateError` on frame 1. Other placements of Stick 5
fail at 31–37° and 53–54°.

**Root cause: `planWeave` diverges and nothing checks it.** Turning Stick 4 makes it cross
Stick 3 at a shallow angle (~25°), within about 1 cm of where Stick 3 and Stick 4 each cross
Stick 5, and in a cycle: 3 over 5, 5 over 4, 4 over 3. The three crossings' overlaps almost sit
on top of each other. The base least-squares profile solve already plans Stick 3's end about
9.5 cm up. The corner-correction iteration then multiplies every crossing's offset by about 10
per round (0.35 → 3.7 → 36 → … → 2.5e10 cm by round 10). When the 50 rounds run out without
converging, `planWeave` returns the last profiles anyway, with heights around 1e30–1e49 cm.
`buildWeave` places the segments there; in float32 that is `Infinity`, and the first step's check
throws. At other angles (30°) the plan is ~1e32 cm but finite: no crash, but the sticks are
built absurdly far away.

Not converging is not itself the problem: many valid weaves in the suite (the woven bombs,
basket weave) never reach the 1e-5 cm tolerance in 50 rounds but settle at bounded offsets.

Measured (the suite's weaves vs 4000 random 3–6 stick builder layouts):

|                                                   | planned heights                         | steepest planned slope |
| ------------------------------------------------- | --------------------------------------- | ---------------------- |
| every weave in the unit suite                     | ≤ 1.53 cm                               | ≤ 16.6°                |
| random layouts, runaway plans (> 100 cm)          | 1e2–1e49 cm                             | all > 30°              |
| random layouts, plans that pass a 30° slope limit | ≤ 5.1 cm (a straight stick tilted ~22°) | ≤ 30°                  |

## Decision

`planWeave` refuses (throws a `RangeError`) a plan whose profiles are not finite or slope more
than `MAX_BEND_SLOPE` (30°) anywhere along a stick: the same limit the builder already puts on a
stick's own bend (`bendErrors`), for the same reason (the planned shape is a height over the
straight stick, a fair picture only while it stays fairly flat). The message names the stick and
says what to do. The rupture-stress limit is **not** applied: the suite's valid weaves plan up to
~1.1× the rupture strain at the built shape, so it would refuse working bombs.

The app already handles a load the worker cannot build: `sim-host` reports `loadFailed`, and the
builder takes the edit back and shows "Not applied: …" (ADR 006's path for "a weave the worker
cannot plan"). So the crash becomes a refused edit with an explanation, and the last good scene
keeps running.

Out of scope (#126): `failPhysics` still ends the page ("Reload the page to try again") for
any other error in the worker or physics, including a scene file or share link that fails on
first load. Recovering from that (restart the worker, reload the last good scene) is a broader
change.

## Phase 1: Reproduce

- [x] Headless sweep reproduces the `NonFiniteBodyStateError` (scratch, not committed).
- [x] Unit test: `planWeave` on the issue's layout is refused (fails before the fix: it returns
      non-finite / huge profiles).
- [x] Unit test: building the issue's layout as a builder `DemoScene` throws a `RangeError` at
      build time, never a non-finite body on step (fails before the fix).
- [x] e2e: import the five-stick weave, type Turn 25° for Stick 4 → before the fix the page shows
      "Sorry, the simulation stopped after an error".

## Phase 2: Fix

- [x] `planWeave`: check the solved profiles (finite, slope ≤ `MAX_BEND_SLOPE`) and throw a
      `RangeError` naming the stick.
- [x] Builder e2e: the refused turn shows "Not applied: …", the turn reverts, physics stays
      `ready` and the scene keeps running.

## Phase 3: Tests

- [x] Unit (`src/sim/weave.test.ts`): the issue layout is refused with a message naming the
      stick; existing weaves still plan (the suite).
- [x] Unit (`src/sim/builder-scene.test.ts`): no turn of Stick 4 from 0° to 60° yields a world
      that steps to a non-finite state; each either builds and steps finite or is refused at build.
- [x] e2e (`e2e/builder.spec.ts`): the repro above.

## Phase 4: Review

- [x] Independent review of the full diff by a separate agent (correctness, regressions, test
      gaps, security, performance, accessibility); address significant findings.

Review outcome (no blocking findings; it confirmed the diagnosis, that every weave path goes
through `planWeave`, and that 64 samples of a quartic slope miss nothing — 20,000-point checks
on 1,500 random layouts found none):

- **Fixed:** the unit test samples the slope 1000 times, independent of the code's 64; the
  existing diagonal-layout test also asserts that the old tight triangle is refused; the message
  ends with a full stop (`notBuilt` adds none); `steepestPlanned` renamed `steepestStick`, sample
  position computed once; import order; the doc comment says the check bounds the shape, not the
  fit, and that the stick named is the steepest, not necessarily the one moved.
- **Deferred to #128:** (1) a custom woven bomb of 114 × 30 × 2 mm sticks planned at 33.7° and
  armed before; it is now refused, and on the woven presets the stick panel's Apply fails
  silently. Worker-side load failures outside the builder were already silent before this change
  (`onLoadFailed` only logs them); this adds one extreme custom stick (3× the standard width) to
  them. The 30° limit stays: it is the builder's own limit for a bent stick, and the 150 × 30 ×
  5 mm bomb that planned at 31.8° fell through the ground. (2) A file import the worker refuses
  leaves the panels out of step (pre-existing).
- **Not changed:** non-converged corner corrections (up to ~0.5 mm) still pass; a valid bomb
  that arms also ends there, so a convergence check would refuse working weaves.

## Phase 5: Verify

- [x] `npm run verify` passes.
- [x] `npm run test:e2e` passes.
- [x] File the out-of-scope recovery issue: #126.
