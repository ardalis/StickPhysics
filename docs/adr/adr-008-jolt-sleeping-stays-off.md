---
title: ADR 008 - Jolt Sleeping Stays Off While the Skipped-Rotation Pass Keeps Every Body Awake
weight: 8
---

- **Date:** 2026-12-10
- **Status:** Proposed

## Context

Jolt can put bodies to sleep: an island whose bodies have all stayed nearly still for
`mTimeBeforeSleep` is no longer stepped until something wakes it. StickPhysics has had sleeping off
since ADR 001 (`BODY_DEFAULTS.allowSleeping = false`, `src/sim/world.ts`), so a scene at rest is
stepped forever. [#133](https://github.com/ardalis/StickPhysics/issues/133) asks for a spike: turn
sleeping on with thresholds scaled to the sim's units (1 unit = 1 cm, `units.ts`), measure the
step cost after an explosion, check that a weave under load does not sleep in an unbalanced state,
and record go or no-go.

Jolt's sleep test, per body: three points on the body (the centre of mass and two extremes) must
stay within a sphere of radius `mPointVelocitySleepThreshold · mTimeBeforeSleep` for
`mTimeBeforeSleep`. Jolt's defaults (0.03 and 0.5 s) are meant in m/s; read in cm they ask for
0.03 cm/s. A whole island sleeps together, and Jolt zeroes the velocities of a body it puts to
sleep.

Two things already in place shape the answer:

- **The app freezes a scene at rest (ADR 007).** The worker stops stepping once the equilibrium
  detector reports rest (0.05 cm/s for 0.5 s): after a bomb arms, after Settle, and again after
  an explosion's sticks have stopped. So sleeping can only save steps between a release and that
  freeze, or in a scene where part never stops moving.
- **The skipped-rotation pass (#34, ADR 001).** Jolt skips a body's rotation step when
  |ω|·h ≤ 1e-6 rad. `PhysicsWorld.integrateSkippedRotations` applies that rotation itself, every
  substep, through `BodyInterface.SetRotation`. Without it long sticks never come to rest.

The spike added the settings and measured them. The plan has the details:
[2026-12-10-issue-133-jolt-sleeping.md](../plans/2026-12-10-issue-133-jolt-sleeping.md).

## Problem Statement

Does turning on Jolt sleeping, with thresholds scaled to cm, make the sim cheaper without hiding
creep or letting a loaded weave sleep in an unbalanced state?

## Decision

**No-go for now. Sleeping stays off.** The spike's settings stay in the code, off, so the
measurement can be repeated and a later change has a seam:

- `PhysicsSettings.allowSleeping` (default `false`), `pointVelocitySleepThreshold` (cm/s, default
  0.01, written as `velocityToSim(1e-4)` from `units.ts`) and `timeBeforeSleep` (s, default 0.5),
  applied to Jolt's physics settings and to every non-static body. Bodies added later follow the
  world's setting. (A static body has no motion properties, so its sleep flag is never touched.)
- `PhysicsWorld.wakeAll()` (every non-static body) and `activeBodyCount`. With sleeping on, `restoreState`,
  `restoreSerializedState` and `setGravity` wake every body, since Jolt's saved state does not
  record which bodies sleep and gravity does not wake them. Turning sleeping off wakes them too.
- `npm run bench:sleep` (`src/bench/sleeping.bench.ts`) measures it. `src/sim/sleeping.test.ts`
  covers the settings, the wake paths and the blocker below.

The reason is a blocker, not a measured loss: **with the skipped-rotation pass running, no body
ever falls asleep.** Jolt's `BodyInterface::SetRotation` resets the body's sleep timer, and the
pass calls it every substep for every slowly turning body (0 < |ω|·h ≤ 1e-6 rad), which a resting
stick's jittering segments always are. `sleeping.test.ts` shows both sides: a stick lying on the
ground is fully asleep after 2 s with the pass replaced by a no-op, and fully awake with it, even
at 3 cm/s. Sleeping would need that pass reworked first. The measured win is modest given ADR 007's freeze, so it does not justify doing
that now.

### Measurements

`npm run bench:sleep`, Node, single-threaded, this machine. Sim times are deterministic. Wall
times are not. Each bomb was loaded with sleeping off, released by the friction trigger at 0.05×
its predicted holding friction, stepped until the equilibrium detector reported rest, then for
2 s more.

| Scene                    | Variant                             | Rest after (sim s) | Wall to rest (s) | Awake at rest | 2 s tail wall (s) |
| ------------------------ | ----------------------------------- | ------------------ | ---------------- | ------------- | ----------------- |
| Woven bomb (54 segments) | off (shipped)                       | 1.37               | 2.11             | 54            | 2.91              |
|                          | on, 0.01 cm/s                       | 1.37               | 2.13             | 54            | 2.95              |
|                          | on, 3 cm/s (Jolt's 0.03 m/s scaled) | 1.37               | 2.09             | 54            | 2.90              |
|                          | on, 0.01 cm/s, **no rotation pass** | 1.37               | **1.44**         | **0**         | **0.005**         |
| Arrowhead (45)           | off (shipped)                       | 2.02               | 2.66             | 45            | 2.56              |
|                          | on, 0.01 cm/s                       | 2.02               | 2.73             | 45            | 2.55              |
|                          | on, 0.01 cm/s, **no rotation pass** | 2.02               | **1.84**         | **0**         | **0.004**         |
| X-Wing (45)              | off (shipped)                       | 1.84               | 2.17             | 45            | 2.19              |
|                          | on, 0.01 cm/s                       | 1.84               | 2.18             | 45            | 2.27              |
|                          | on, 0.01 cm/s, **no rotation pass** | 1.84               | **1.40**         | **0**         | **0.004**         |

100 standard sticks lying crossed on the ground (#17's scaling scene), stepped 2 s: 92.5 ms per
frame off, 92.0 with sleeping on (900 of 900 bodies awake), 28.3 with sleeping on and no rotation
pass (all 900 asleep after the first 0.5 s). Between the shipped rows and the "on, with the pass"
rows, wall times differ by 1–3%, which is run-to-run noise (the first variant also runs cold):
"changes nothing" rests on the awake counts, not on those times. Thresholds of 0.003 and 0.05 cm/s gave the same
"never sleeps" result as 0.01 and 3 cm/s.

What the numbers say:

- **As shipped, sleeping changes nothing.** Every body stays awake at every threshold, up to
  Jolt's own default read as 3 cm/s. Step cost, energies and rest poses are identical.
- **Without the pass, sleeping is a real win, but mostly where ADR 007 already freezes.** After a
  release, every body was asleep before the equilibrium detector reported rest, so the wall time
  to rest fell 31–36% (sticks that land early stop costing anything while the last ones slide).
  The 2 s tail fell to almost nothing, but the app freezes at rest and never runs that tail. A
  field of resting sticks steps 3.3× faster, but a resting scene in the app is frozen too.
- The peak kinetic energy after a release did not change (0.195, 0.233, 0.294 of stored for the
  three bombs). Dropping the pass moved the X-Wing's rest pose by 0.75 mm: a different float path
  through a cascade, not sleeping (the same move with sleeping off). The detector's rest time stays
  on the same frame because it waits out its 0.5 s window either way.

**The test suite with sleeping on and the pass off** (a local experiment, not committed): 102 of
1326 tests failed, in 24 of 97 files. A few only pin today's defaults (`world.test.ts`,
`world-step-passes.test.ts`, `weave.test.ts`, `sleeping.test.ts`). Most are physics: the bomb hold
and friction-trigger tests for every bomb (woven, jumbo, Arrowhead, X-Wing, 4-stick), the
explosion tests, `settled-states.test.ts`, `stick-validation.test.ts` (#34's cantilever),
`bend-limits.test.ts`, `stick-bounds.test.ts` and the worker host's builder cache. They were not
diagnosed one by one. The likely cause for many: they lower the friction of a bomb that has fallen
asleep, nothing wakes it, and it goes off late or not at all.
So "every existing physics test passes unchanged" is far from true for a go, before even counting
wake paths that the tests do not reach.

### What a go would need

1. A skipped-rotation pass that lets bodies sleep. For example: stop applying it to a body once
   it has been slower than the sleep threshold for a while, and accept #34's micro-motion for the
   remaining `timeBeforeSleep` before Jolt puts it to sleep. That needs #34's measurements re-run
   (the zero-g jumbo cantilever, `stick-validation.test.ts`).
2. Wake calls wherever something Jolt cannot see changes: stick friction (`StickFriction`), a
   joint's target or spring (`Weave.tension`, the loader's damping switch), a press point released
   (`PressPoints` switches constraints off), the ground's surface. A poke already wakes its body:
   `BodyInterface::AddImpulse` activates (tested).
3. A check that a weave under load does not sleep mid-load. Jolt only puts a whole island to sleep,
   and a weave is one island through its contacts. At a threshold of 0.01 cm/s, a fifth of the
   0.05 cm/s rest speed that the hold tests judge creep by, a weave creeping fast enough to fail
   them stays awake. The hold tests would also have to pass unchanged.
4. Re-baking the shipped settled states (`npm run bake:settled`) if sleeping changes how they
   settle.

## Options Considered

### Option 1: Keep sleeping off, keep the settings and the benchmark (chosen)

No behaviour changes. The settings, wake paths, benchmark and a test pinning the blocker stay, so
the measurement can be repeated and a follow-up can start from them. The cost is about 50 lines of
unused-by-default code in `world.ts`.

### Option 2: Turn sleeping on as it is

**Rejected because:** it does nothing. The skipped-rotation pass resets every resting body's sleep
timer every substep. Measured: 0 bodies asleep in every scene at every threshold tried.

### Option 3: Drop the skipped-rotation pass and turn sleeping on

**Rejected because:** the pass fixes #34's non-decaying limit cycle on long sticks (ADR 001). Without
it, those sticks would only stop because Jolt zeroes their velocities when they fall asleep. A
loaded weave that is creeping slower than the threshold would then be stopped by sleeping rather
than by friction, which is the "sleeps in an unbalanced state, then snaps when woken" risk #133
names. And the win is mostly in phases the app already freezes (ADR 007).

### Option 4: A sleep-compatible rotation pass, then sleeping on

**Deferred** (see "What a go would need"). It is the route to the measured savings, but it
touches #34's fix, every wake path above and possibly the shipped settled states. That is a
physics change of its own. #133 itself ranks it below freeze-when-settled (#131), which has
shipped.

### Option 5: Remove the spike's code

**Rejected because:** the benchmark and its numbers are the evidence for this decision, and a
follow-up needs the same settings. The settings default to off and are tested.

## Rationale

The spike was to turn sleeping on "if it pays off". As the code stands it cannot pay off: no body
sleeps. Making it work means reworking a physics fix (#34), adding wake calls in several places,
and possibly re-baking the shipped states. All that buys a 31–36% shorter wall time between a
release and the freeze, plus faster scenes that never come fully to rest. ADR 007 already removed
the larger cost, the idle scene. The settings stay so the next attempt starts with numbers.

## Consequences

### Positive

- No behaviour change: the shipped default is off, and every existing test passes unchanged.
- The blocker is pinned by a test (`sleeping.test.ts`): if a Jolt upgrade or a change to the pass
  lets bodies sleep, it fails and points here.
- `npm run bench:sleep` gives before-and-after numbers for any future attempt.
- `wakeAll` and `activeBodyCount` are ready for a follow-up.

### Negative

- Bodies at rest are still stepped until ADR 007 freezes the scene. A scene where one stick never
  stops (a slow slide) keeps the whole scene stepping.
- About 50 lines in `world.ts` that the app does not use yet. Mitigation: the tests cover them,
  and the follow-up issue links here.
- The wake paths cover only what `PhysicsWorld` sees (restore, gravity, the setting itself).
  Turning sleeping on still needs the wake calls listed above.
- The benchmark replaces a private method of `PhysicsWorld` to measure the upper bound. If that
  method is renamed, the bench's "no rotation pass" rows silently match the shipped rows. The bench
  is outside `verify`, so read its numbers with that in mind.

### Against #133's acceptance criteria

- **Benchmark before and after:** met (`npm run bench:sleep`, the table above).
- **ADR with go or no-go and numbers:** met (this ADR).
- **Every existing physics test passes unchanged:** met for what ships (sleeping off). It is not
  met with sleeping on: 102 tests fail when the pass is removed so that bodies can actually sleep.
- **A sleeping stick wakes on contact or a friction change, and a loaded weave does not sleep
  before it settles:** only partly. Waking on contact and on a poke is tested. Waking on a friction
  change is not, because nothing wakes a body on a friction change yet; that belongs to a go
  ([#188](https://github.com/ardalis/StickPhysics/issues/188), item 2). A loaded weave cannot
  sleep while the pass runs, which `sleeping.test.ts` pins. Whether it would sleep without the
  pass is item 3 of the follow-up.

## Open Issues

- Whether Jolt keeps a sleeping pair's contact impulses, so a woken weave resumes without a snap,
  was not measured. Nothing loaded was put to sleep.

## Future Considerations

- Revisit with Option 4 when post-release performance matters: larger scenes, mobile, or a scene
  type that never comes fully to rest.
  [#188](https://github.com/ardalis/StickPhysics/issues/188) holds the plan.
- Re-check after a `jolt-physics` upgrade: a `SetRotation` that no longer resets the sleep timer
  would remove the blocker (the pinning test fails then).

## Related Links

- [#133](https://github.com/ardalis/StickPhysics/issues/133): this spike;
  [plan](../plans/2026-12-10-issue-133-jolt-sleeping.md)
- [#188](https://github.com/ardalis/StickPhysics/issues/188): follow-up, a sleep-compatible pass
  and then sleeping on
- [#34](https://github.com/ardalis/StickPhysics/issues/34): the skipped-rotation pass
- [ADR 001](adr-001-jolt-segmented-stick-bending.md): sleeping off, the pass (Negative consequences)
- [ADR 007](adr-007-freeze-settled-scenes.md): freezing settled scenes, Option 2 (sleeping)
