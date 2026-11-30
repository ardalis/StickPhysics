# Issue #63: Scale Jolt's restitution velocity threshold to the cm sim units

Issue: [#63](https://github.com/ardalis/StickPhysics/issues/63) (found while doing #13).

## Question

Jolt's `PhysicsSettings::mMinVelocityForRestitution` defaults to 1 unit/s. At the sim's 1 unit =
1 cm scale (ADR 001 §3) that is 1 cm/s, where Jolt means 1 m/s. Contacts approaching slower than
the threshold do not bounce. Which value gives physical behaviour?

## Measurements (headless probe, standard stick, e = 0.3, ground restitution 0)

A straight standard stick dropped flat onto the ground; rebound = peak height of the segment
centroid after the first impact. Expected rebound for a coefficient of restitution e is e²·h.

| Drop h  | Impact speed | Threshold 1 cm/s | 10 cm/s  | 100 cm/s | e²·h      |
| ------- | ------------ | ---------------- | -------- | -------- | --------- |
| 0.05 cm | 8.2 cm/s     | 0.0009 cm        | 0        | 0        | 0.0045 cm |
| 0.5 cm  | 28.6 cm/s    | 0.047 cm         | 0.047 cm | 0        | 0.045 cm  |
| 2 cm    | 61.3 cm/s    | 0.192 cm         | 0.192 cm | 0        | 0.180 cm  |
| 10 cm   | 139 cm/s     | 0.928 cm         | 0.928 cm | 0.928 cm | 0.900 cm  |

The 0.05 cm drop rebounds ~5× below e²·h even at 1 cm/s, although its 8.2 cm/s impact is well
above the threshold. The likely cause is that it starts inside the 0.1 cm speculative contact
distance, so the contact exists before the impact; it is not the threshold (10 and 100 cm/s
remove the bounce entirely, 1 cm/s does not).

Resting and settling (5 s runs):

| Case                             | 1 cm/s             | 10 cm/s | 100 cm/s |
| -------------------------------- | ------------------ | ------- | -------- |
| Stick laid flat on the ground    | max vy 1.3e-9 cm/s | same    | same     |
| Stick dropped 2 cm at a 10° tilt | settles in 0.12 s  | 0.11 s  | 0.10 s   |

## Finding

The issue's guess (scale it to 100 cm/s) is **not** physical for this sim. Jolt's 1 m/s is a
game-scale heuristic that stops resting metre-sized objects jittering; at 100 cm/s every drop
below ~5 cm (impact < 1 m/s) would land dead, while a real birch stick (e ≈ 0.3) dropped 2 cm
visibly bounces ~1.8 mm. The current 1 cm/s is the right order:

- It is above the approach speed a resting contact picks up from gravity in one substep,
  g·dt = 981/3840 ≈ 0.26 cm/s (0.51 cm/s at the 1920 Hz large-scene fallback), so resting
  contacts do not bounce (measured: no difference between thresholds).
- The bounces it suppresses are invisible: rebound height ≤ e²·v²/(2g) ≈ 0.5 µm at v = 1 cm/s.

Decision: **keep 1 cm/s, but set it explicitly** in `DEFAULT_PHYSICS_SETTINGS` with the reasoning,
so it no longer relies on a Jolt default whose meaning depends on the unit scale.

## Other Jolt defaults reviewed for the same scale bug

Defaults read from `PhysicsSettings` in jolt-physics 1.1.2:

| Setting                                                                                                                    | Default       | Meaning at cm scale | Verdict                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------- | ------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mPenetrationSlop`, `mSpeculativeContactDistance`, `mLinearCastThreshold`, `mManifoldTolerance`, `mMaxPenetrationDistance` | —             | —                   | Already set by ADR 001                                                                                                                                                                  |
| `mBaumgarte`                                                                                                               | 0.2           | unitless            | n/a                                                                                                                                                                                     |
| `mLinearCastMaxPenetration`                                                                                                | 0.25          | fraction of shape   | n/a                                                                                                                                                                                     |
| `mContactNormalCosMaxDeltaRotation`, `mBodyPairCacheCosMaxDeltaRotationDiv2`                                               | cos of angles | angle               | n/a                                                                                                                                                                                     |
| `mBodyPairCacheMaxDeltaPositionSq`                                                                                         | 1e-6 (1 mm)²  | (0.01 mm)²          | Stricter than intended: Jolt reuses cached pair results less often. Costs a little performance, never accuracy. Leave.                                                                  |
| `mContactPointPreserveLambdaMaxDistSq`                                                                                     | 1e-4 (1 cm)²  | (0.1 mm)²           | Stricter: a contact point that moves > 0.1 mm starts without its warm-start impulse. Held bombs do not move that far, and the existing friction-hold tests pass. Leave; note in the PR. |
| `mInternalEdgeRemovalVertexToleranceSq`                                                                                    | 1e-6 (1 mm)²  | (0.01 mm)²          | Mesh shapes only; the sim uses boxes. n/a                                                                                                                                               |
| `mPointVelocitySleepThreshold`                                                                                             | 0.03 m/s      | 0.03 cm/s           | Sleeping is off (ADR 001). Must be scaled if sleeping is ever enabled; note in the code comment.                                                                                        |
| `mTimeBeforeSleep`                                                                                                         | 0.5 s         | time is SI          | n/a                                                                                                                                                                                     |
| Narrow-phase `CollideShapeSettings` `mCollisionTolerance`, `mPenetrationTolerance`                                         | 1e-4 (0.1 mm) | 1 µm                | Not settable through `PhysicsSettings`; stricter only costs a few extra iterations, never accuracy. Leave.                                                                              |
| Shape convex radius                                                                                                        | 0.05 (5 cm)   | —                   | Always set explicitly (`stick-body.ts`, `world.ts` `addBox`)                                                                                                                            |
| Body `mMaxLinearVelocity`, damping, density                                                                                | —             | —                   | Already handled (`BODY_DEFAULTS`, explicit masses)                                                                                                                                      |

## Phases

### 1. Setting

- [x] Measure the drop and resting cases at 1, 10 and 100 cm/s (above)
- [x] Add `minVelocityForRestitution: 1` to `PhysicsSettings` / `DEFAULT_PHYSICS_SETTINGS` and
      apply it in the `PhysicsWorld` constructor, with a comment recording the finding and the
      reviewed defaults

### 2. Tests (Vitest, `src/sim/restitution.test.ts`, plus `world.test.ts`)

- [x] `world.test.ts`: the config test asserts `mMinVelocityForRestitution` is 1
- [x] A stick dropped 2 cm (impact ≈ 60 cm/s, below Jolt's intended 1 m/s) rebounds to e²·h
      for e = 0.3 (+6.7%) and e = 0.5 (+2.1%), 10% named tolerance; e = 0 does not bounce; with
      the threshold at 100 cm/s it does not bounce either (pins why the default is 1 cm/s).
      (A rebound _speed_ ratio was tried first: the per-frame peak velocity reads 0.26 for
      e = 0.3 because the segments flex through the impact, so the height is the robust measure.)
- [x] A stick at e = 0.9 resting on the ground for 5 s stays put (speed < 0.01 cm/s,
      displacement < 10 µm). Measured: this also passes with the threshold at 0, so it guards
      resting contacts in general rather than the threshold's value.

### 3. Docs

- [x] ADR 001 §4 settings list gains `mMinVelocityForRestitution = 1` cm/s with the reason

### 4. Independent review

- [x] Fresh-context agent reviews the full diff (correctness, test value, security, performance,
      accessibility). No significant findings; no security, performance or accessibility issues.
      Its probe confirmed the g·dt reasoning: on a resting e = 0.9 stick, peak speed steps from
      1.4e-9 to 1.4e-7 cm/s once the threshold drops below ~0.26 cm/s (3840 Hz) / ~0.51 cm/s
      (1920 Hz), still invisible.
- [x] Nits addressed: override pass-through test in `world.test.ts` (the default equals Jolt's,
      so the config assertion alone cannot tell "applied" from "left at default"); the resting
      test moved to its own `describe`; plan table completed (rotation-cache angle, narrow-phase
      tolerances, convex radius); the 0.05 cm row explained. Skipped: running the resting test at
      8 substeps as well — the effect there is ~1e-7 cm/s, far below anything a test should pin.

### 5. Verification

- [x] `npm run verify` passes
- [ ] Merge origin/main, re-verify, push, open PR with `Closes #63`
