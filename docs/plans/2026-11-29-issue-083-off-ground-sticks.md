# Issue #83: Sticks that leave the 2 m ground slab fall forever

Issue: [#83](https://github.com/ardalis/StickPhysics/issues/83) (part of story #4; found while
implementing #15).

## Problem

The ground was a static 200 × 200 cm box. An explosion at low stick friction throws sticks past
its edge; they fall forever, the overlay's energies grow without bound, and the equilibrium
detector never reports the scene as settled.

## Reproduction (headless probe, `basket-weave` scene, armed, friction lowered to a share of the predicted holding threshold, 20 s)

| share | μ      | 2 m slab                         | 10 m ground                    |
| ----- | ------ | -------------------------------- | ------------------------------ |
| 0.1×  | 0.0149 | never settles, a stick at −107 m | settles in 1.77 s, reach 2.2 m |
| 0.05× | 0.0074 | never settles, a stick at −108 m | settles in 1.53 s, reach 1.7 m |
| 0.02× | 0.0030 | never settles, a stick at −107 m | settles in 1.68 s, reach 2.3 m |

"Reach" is the farthest any segment got from the centre along x or z: past the old slab's 1 m.

## Decision

1. **A larger ground**: a 10 × 10 m static box (`GROUND_HALF_SIZE = 500` cm), drawn at the same
   size, so the visible ground is what the sticks stand on. A floor that size is physically
   honest (a room), and it changes nothing for sticks that stay near the centre. Measured reach
   is ≤ 2.3 m at 0.02–0.1× the threshold (2.2 m at 0.1×); the issue's worst estimate (5 m/s, sliding 3.6 m) still fits inside 5 m.
2. **Out of the world**: a body below `OUT_OF_WORLD_HEIGHT` (−100 cm, a metre under the floor)
   has left the world. The equilibrium detector and the kinetic energy readouts (`SimController`
   stats) leave it out, so a scene can still settle if something does get past the edge (e.g.
   at very low gravity). Stateless: nothing is frozen or removed, so Jolt snapshots, reset and
   the renderer need no changes; the body keeps falling out of view.

Rejected:

- **A Jolt `PlaneShape` ground** (exact contacts at any size). It changes the box–ground contact
  enough that the woven bomb, tuned on the box, no longer settles or arms (4 weave tests fail
  even at 2 m). Not worth retuning the weave for.
- **Edge rails**: a table with a lip still bounces fast sticks over it, and draws a wall the
  user did not ask for.
- **A kill plane that freezes/removes bodies**: removing a body invalidates every snapshot
  (reset would fall back to rebuilding the initial state), and freezing (kinematic or
  deactivated) is state Jolt snapshots do not record, so reset would need extra bookkeeping.
  The stateless "ignore below depth" gets the settling without either.

Observation (pre-existing, reported in the PR): the woven bomb's settling and arming is
sensitive to bit-level contact differences. The ground box's size alone flips it: 2, 6, 8 and
10 m pass all weave/explosion tests; 4 and 20 m make the bomb never settle or arm. This is
open issue #84 (woven bombs settle chaotically).

## Phases

### 1. Ground

- [x] `ground.ts`: replace `GROUND_HALF_EXTENTS` with `GROUND_HALF_SIZE` (500 cm) and an
      `addGround(world)` helper; add `OUT_OF_WORLD_HEIGHT` and `isInWorld(body)`.
- [x] `DemoScene` and every test that built its own ground box use `addGround`.
- [x] Renderer draws the ground plane at `GROUND_HALF_SIZE` (grid stays 2 m around the work area).

### 2. Leaving the world

- [x] `EquilibriumDetector` ignores bodies that are not `isInWorld`.
- [x] `SimController.stats().kineticEnergy` sums only bodies in the world.

### 3. Tests (Vitest, headless)

- [x] `explosion.test.ts`: the #83 reproduction: friction 0.1× the predicted threshold
      (μ ≈ 0.015) explodes, settles, and every stick ends at rest on the ground.
- [x] `ground.test.ts`: a stick launched past the ground's edge falls, leaves the world, and the
      equilibrium detector still settles on the stick at rest; `isInWorld` boundary.
- [x] `ground.test.ts` (same test): `SimController` stats and stability leave out the fallen stick.
- [x] Existing weave/explosion/stick tests still pass on the larger ground.

### 4. Independent review

- [x] A separate agent reviews the full diff (correctness, tests, regressions, security,
      performance, accessibility); significant findings addressed or recorded here.

### 5. Verification

- [x] `npm run verify` passes.
- [x] `npm run test:e2e` passes (38 passed).

## Review findings

An independent review found nothing significant. Nits addressed: linked #84 where the weave's
sensitivity is recorded, made the measured reach consistent, reflowed `explosion.ts`'s doc
line, updated `friction-control.ts`'s "2 m slab" remark and the `physics-testing` skill's
kinetic-energy helper note. Not changed:

- No test at exactly y = −100 cm: the boundary is a plain `>=`, and the tests cover ±1 cm.
- Sticks thrown 1–2.3 m out land outside the ±0.4 m shadow area and the 2 m grid. That is
  cosmetic, and the shadow area is the software-WebGL budget from #57.
