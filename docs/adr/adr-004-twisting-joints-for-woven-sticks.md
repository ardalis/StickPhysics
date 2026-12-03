---
title: ADR 004 - Twisting Joints for Woven Sticks, Read Friction From Jolt's Contact Cache
weight: 4
---

- **Date:** 2026-11-29
- **Status:** Proposed
- **Amended:** 2026-11-29, [#61](https://github.com/ardalis/StickPhysics/issues/61): the hold is
  proven at the play damping ratio (see [Amendment](#amendment-hold-at-play-damping-61))
- **Amended:** 2026-11-30, [#99](https://github.com/ardalis/StickPhysics/issues/99): a woven
  stick's crossings must fit on one segment, so jumbo sticks are woven on 7 segments (see
  [Amendment](#amendment-crossings-fit-on-one-segment-99))
- **Amended:** 2026-11-30, [#120](https://github.com/ardalis/StickPhysics/issues/120) and
  [#121](https://github.com/ardalis/StickPhysics/issues/121): which diagonal bombs can hold, and
  the five-stick Arrowhead that does (see [Amendment](#amendment-diagonal-bombs-120-121))
- **Amended:** 2026-11-30, [#122](https://github.com/ardalis/StickPhysics/issues/122): the
  five-stick X-Wing holds by the same rule (see [Amendment](#the-x-wing-122))
- **Amended:** 2026-12-03, [#120](https://github.com/ardalis/StickPhysics/issues/120): a real
  4-stick bomb holds in this model only with its sticks gripping 2× harder, which it ships with
  (see [Amendment](#amendment-the-4-stick-bomb-with-raised-friction-120))

## Context

[#13](https://github.com/ardalis/StickPhysics/issues/13) asks for proof that the engine can hold a
**multi-stick tensioned weave** in place by friction alone, plus equilibrium detection, a
per-contact friction readout and a tension visualization. [ADR 001](adr-001-jolt-segmented-stick-bending.md)
showed static friction holding **one** bent stick between press points (0.000 mm creep at 0.9×
μ·ΣN). Nothing had yet been woven.

ADR 001 §2 builds a stick from N box segments joined by `HingeConstraint`s about the width axis.
The hinge "leaves bending as the only free rotation; twist and the stiff width-wise bending are
locked. That is fine, since the stick is ~25× stiffer across its width." Twist was not measured.

The weave builder (`src/sim/weave.ts`, `buildWeave`) plans each stick's bent centreline so every
crossing has a 0.1 mm clearance at its closest corner, places the sticks bent with that shape as
their **rest** shape (so they start stress-free), and then ramps the rest shapes back to straight
over 0.5 s (`Weave.tension`). The sticks press on each other as they try to straighten, as when a
bomb is woven by hand. No kinematic bodies, pins or sleeping are involved. Every measurement below
ran headless in Vitest at the ADR 001 world settings (3840 Hz, 20 velocity steps), on the ground
slab with the table surface, standard sticks.

### Measurements

**Weaves with ADR 001's hinges (twist locked)**, ζ = 0.5, sticks μ = 0.4:

| Weave                                                 | Sticks | Result after loading                         |
| ----------------------------------------------------- | ------ | -------------------------------------------- |
| 4 lines, each stick crossing the other 3, alternating | 4      | relaxed to straight sticks stacked at a tilt |
| Pentagram, alternating                                | 5      | flew apart at 0.5 s                          |
| Hexagram (triaxial), alternating                      | 6      | domed up and flew apart at ≈ 1 s             |
| 3 × 3 basket weave, crossings 35 mm apart             | 6      | rolled apart within 3.5 s                    |
| Hexagram, μ = 1.0 and μ = 3.0                         | 6      | flew apart (not friction-limited)            |

Sloped planks that cannot twist meet **edge to face** where they cross: a sloping stick's
underside and the sloping top of the stick under it are not parallel, so they touch at a corner of
their overlap. An edge contact has no restoring moment against rolling, and the weave rolls and
tilts apart. More friction does not help, so this is geometry, not friction.

**The same weaves with twisting joints** (bend and twist springs, below):

| Weave                        | Result                                                                  |
| ---------------------------- | ----------------------------------------------------------------------- |
| 4 lines / pentagram          | relaxed to straight, tilted sticks (no stored energy)                   |
| 3 × 3 basket, 35 mm          | **held**: 146 mJ, KE 1e-11 J, µm-level motion (ζ = 0.5)                 |
| 3 × 3 basket, 38 mm (chosen) | **held for 5 s**: 117.9 mJ, KE ≤ 1.8e-11 J, 6.6 µm in-plane, 22 µm down |

The diagonal weaves relax even with twist because, with three or more directions, tilted straight
sticks can satisfy every crossing. A basket weave has only two directions: tilting a stick along
its length or rolling it about its axis does not move one of its crossings relative to the
others, so a checkerboard of three crossings per stick has no straight solution.

**Crossings on segment centres.** At 40 mm spacing (outer crossings 0.4 cm from a joint) each
crossing that straddled a joint split into a loaded contact and a lightly loaded sliver at the
friction limit, and the free tips chattered at ≈ 4 cm/s. At 38 mm (3 segment lengths) every
crossing sits on the middle of a segment of both sticks and the weave comes to rest.

**Twist inertia.** With the twist joint's long-axis inertia scaled only as far as the joint
frequency ceiling needs (× 3.5 for the standard stick), the weave kept moving at millimetre scale.
With × 10, the same floor ADR 002 uses for bending, it came to rest.

**Damping during the hold** (3 × 3 basket, 38 mm, joints' damping ratio after settling):

| ζ during the hold            | 5 s hold                                                        |
| ---------------------------- | --------------------------------------------------------------- |
| 0.5 (settling ratio)         | held: KE ≤ 1.8e-11 J, 6.6 µm in-plane, 22 µm vertical           |
| 0.3, 0.15, 0.05 (play)       | free tips start a growing flutter after 1–2 s (×1.17 per frame) |
| 0.05, 32 substeps (7680 Hz)  | never settled; mm-scale oscillation                             |
| 0.05, bend inertia × 15/× 20 | flutter starts later (≈ 2–5 s)                                  |
| twist ζ 0.5, bend ζ 0.05     | flutter; bend ζ 0.5, twist ζ 0.05: held                         |

The fluttering segments are the free tips beyond the outer crossings, and they touch nothing; the
weave stays tensioned (stored energy within 0.1%) while they flap. A single twisting-joint stick
held by three press points is stable at ζ = 0.05, so the joint alone is not unstable. The cause,
found later, was Jolt skipping slow rotations; with that fixed the weave holds at ζ = 0.05 (see
the [Amendment](#amendment-hold-at-play-damping-61)).

**Friction readout.** Jolt 1.1.2's contact cache keeps, per manifold, the solver's accumulated
non-penetration impulse per point and the linear and angular friction impulses, and
`PhysicsSystem::SaveState(…, EStateRecorderState_Contacts)` writes them. Parsed through a
`StateRecorderJS`, they reproduce statics exactly: a resting box gives ΣF_n = m·g, a box held on a
15° incline gives F_t / (μ·F_n) = tan θ / μ (within 1%), and a sliding box reads 1.00
(`src/sim/contact-forces.test.ts`). In the held weave the nine crossings carry 6.5–26 N each at
≤ 0.37 of their friction limit.

## Problem Statement

What stick joint lets a woven stick bomb hold its tension in the simulation, which weave is the
smallest that does, and how do we read each contact's friction use without a second contact
listener?

## Decision

1. **Twisting joints, opt in.** `StickSimOptions.torsion` (`src/sim/stick-mapping.ts`) builds each
   joint as a `SixDOFConstraint` (`createTwistJoint` in `src/sim/stick-body.ts`): all translation
   and the width-wise bend (y) locked; position motors with `StiffnessAndDamping` springs on z
   (bend, k = EI/ℓ, as before) and x (twist, k_t = GJ/ℓ). G = E/16 (`STICK_TORSION`, birch
   G_LT/E_L ≈ 1/16) and J is the Saint-Venant constant of the w × t rectangle
   (`torsionConstant`). Each segment's long-axis inertia is scaled by
   max(10, what the joint frequency ceiling needs) (`twistInertiaScale`). Bend energy, stress and
   angles use the swing part of a swing-twist split (`src/sim/tension.ts`), which equals the old
   hinge angle when there is no twist. Hinges stay the default: the presets, ADR 002's rule and
   every validated test are unchanged.
2. **Weaves use twisting joints.** `buildWeave` sets `torsion: true` unless told otherwise.
3. **The smallest weave is the 3 × 3 basket weave** (`BASKET_WEAVE`): six sticks, crossings three
   segment lengths apart, so each lands on a segment centre.
4. **The headline hold settles at the settling damping ratio** (ζ = 0.5, `STICK_SIM_TUNING`), as
   `SceneSettler` does, **and holds at the play ratio** (ζ = 0.05, `DEFAULT_STICK.dampingRatio`).
   Joint damping only resists joints bending relative to each other; it cannot hold a stick
   against sliding, so friction is what holds the weave. (As first written, the hold also ran at
   ζ = 0.5; amended for #61.)
5. **Friction is read from Jolt's contact cache** (`readContacts` in
   `src/sim/contact-forces.ts`), not from a contact listener. `ContactCounter` keeps the one
   listener Jolt allows.

## Options Considered

### Option 1: Keep twist-locked hinges and find a weave that holds

**Rejected because:** every weave tried came apart, including at μ = 3 (table above). Rolling on
edge contacts is geometric, so no friction value or weave layout we found fixes it.

### Option 2: Twisting joints for every stick (change the default)

**Rejected for now because:** it changes the model behind every validated preset (ADR 001's
release numbers, ADR 002's rule, #9's and #21's tests). Making it the default needs those
re-measured: #62. (Re-measured in [ADR 005](adr-005-hinges-stay-the-default-joint.md): still
rejected, since twist joints twist a planar bend, change #70's off-centre mechanics and slow a
stick's roll, for no gain to sticks that do not cross. When this was written the play-damping
flutter was not yet understood either; it is now, see the Amendment.)

### Option 3: A `SwingTwistConstraint` per joint

**Not used:** its swing is a cone (both bending axes limited together), whereas a stick needs one
bending axis free on a spring and the other locked. The six-DOF constraint expresses exactly that.

### Option 4: Estimate contact forces from each body's force balance

**Rejected because:** with several contacts on one segment, the split between them is
indeterminate, and it needs the hinges' internal impulses in their own axes. The contact cache has
Jolt's own numbers.

### Option 5: A contact listener hub for the friction readout

**Rejected because:** `OnContactAdded`/`OnContactPersisted` run before the solver, so they carry
the manifold but no impulses. They cannot give friction use.

### Option 6: Opt-in twisting joints, basket weave, contact-cache readout (chosen)

As in the Decision. It proves the weave holds without changing any existing stick.

## Rationale

The torsion measurements isolate the cause: the same 3 × 3 basket weave rolled apart with hinges
and held with twist joints, with nothing else changed. A real popsicle stick twists easily
(GJ ≈ 0.22·EI), and woven sticks visibly do, so the twist DOF is physical. Reading the solver's own
impulses gives a utilization that is exact by construction and needs no listener, which keeps
#11's contact counter working as it is.

## Consequences

### Positive

- `src/sim/weave.test.ts` proves it: `BASKET_WEAVE` settles within 2 s of starting to load
  (1.9 s with #74; about 3.3 s since #84's Baumgarte change, in a weave's world), then holds for 5 s at the play damping ratio with KE ≤ 3.5e-13 J, 0.02 µm
  in-plane and 0.3 µm vertical movement, 117.9 mJ stored (stable within 0.001%), peak stress 62%
  of birch's modulus of rupture, every load-bearing contact at ≤ 0.37 of μ. (As first written:
  ζ = 0.5, 1.5 s, 1.8e-11 J, 6.6 µm and 22 µm.) With stick friction lowered to 0.02 the same
  weave springs apart, so friction is what holds it.
- #14 has a working bomb to build presets from, and `buildWeave` builds any over/under design.
- The friction readout is exact and costs one state save per read.

### Negative

- ~~**The hold is proven at ζ = 0.5, not the play ratio 0.05.**~~ Resolved by #34's fix
  ([PR #74](https://github.com/ardalis/StickPhysics/pull/74)): the hold now runs at ζ = 0.05 (see
  the [Amendment](#amendment-hold-at-play-damping-61)).
- **The readout depends on Jolt's binary state layout.** A Jolt upgrade could change it.
  Mitigation: the parser bounds-checks, and the statics tests fail loudly if the layout moves.
- **Statically indeterminate contacts read high.** A stick lying on the ground can sit at a
  friction ratio of 1 without moving: it landed slightly bent and friction holds that residual
  bend. The overlay's "near slip" count therefore means "at the limit", not "moving". Contacts under
  1% of the largest contact force are left out of the summary (`LOAD_BEARING_SHARE`).
- **Twisting joints cost more** (a six-DOF constraint per joint) and add × 10 long-axis inertia,
  which slows a woven stick's roll after release, as × 10 bend inertia already slows its spin.
- **Diagonal weaves still do not hold** (the classic 4- and 5-stick bombs). A tilted straight-stick
  solution exists for them in this model; real ones may rely on effects not modelled here
  (width-wise bending, stick-end shape). (Partly resolved: a diagonal bomb whose bars each cross
  three sticks can hold, and the Arrowhead ships; see the
  [Amendment](#amendment-diagonal-bombs-120-121).)

## Open Issues

- ~~The play-damping tip flutter~~: resolved, see the
  [Amendment](#amendment-hold-at-play-damping-61) ([#61](https://github.com/ardalis/StickPhysics/issues/61)).
- ~~Whether twisting joints should become the default for all sticks (Option 2)~~: no, see
  [ADR 005](adr-005-hinges-stay-the-default-joint.md)
  ([#62](https://github.com/ardalis/StickPhysics/issues/62)).
- ~~Stiff N = 3 sticks lose most of their release energy on twisting joints:
  [#86](https://github.com/ardalis/StickPhysics/issues/86).~~ Resolved: sticks with fewer than 5
  segments get hinges (`MIN_TWIST_SEGMENT_COUNT`, see
  [ADR 005's amendment](adr-005-hinges-stay-the-default-joint.md#amendment-twisting-joints-need-five-segments-86)).

## Future Considerations

- Re-run `weave.test.ts` when Jolt or the world settings change; it is the regression test for
  weaves.
- If diagonal bombs are wanted (#14), revisit with width-wise bending free on a stiff spring.

## Amendment: Hold at Play Damping (#61)

**Cause.** The flutter was not in the twist joints, the contacts or the damping. Jolt skips a
body's rotation step when |ω|·h ≤ 1e-6 rad (`Body::AddRotationStep`), but it still integrates the
linear velocity. At 3840 Hz that drops every spin under 3.84 mrad/s. A resting weave's segments
turn about that slowly, so their joints open a little every substep and the position solve
closes them again. That limit cycle was the energy source, and at ζ ≤ 0.3 the joint damping no
longer absorbed it. This explains the measurements above: 7680 Hz was worse because the cutoff
in ω doubles, and more bend inertia only slowed the cycle down. #34 found the cause in a jittering
cantilever, and [PR #74](https://github.com/ardalis/StickPhysics/pull/74) fixes it in
`PhysicsWorld.step`, which now applies the skipped rotation (`JOLT_MIN_ROTATION_STEP`). ADR 001's
"Jolt drops slow rotations" consequence records that change. No damping, inertia or contact setting changed for weaves.

What #61's own probes showed before the cause was known (headless, settle at ζ = 0.5, hold at
0.05): the "tip flutter" was the whole weave rocking as one rigid body about the world x axis on
the middle row's two ground contacts. The column tips moved most because they are farthest from
that axis, and the total energy (kinetic + gravity + elastic) rose during each burst. Friction
(μ 0.4 to 2), restitution, ground friction and zero position steps did not change it.
`mManifoldTolerance` 0.01–0.1 cm cut the bursts about 2000× but did not cure them, and it made
the stored energy creep up by 0.5% in 5 s. It was a symptom, so it stays at 0.001 cm.

**Measurements with #74** (3 × 3 basket, 38 mm, settled at ζ = 0.5, then held at the play ratio
0.05 for 5 s; `src/sim/weave.test.ts`):

| Quantity                          | Held at ζ = 0.5 (before #74) | Held at ζ = 0.05 (with #74) |
| --------------------------------- | ---------------------------- | --------------------------- |
| Largest stick KE                  | 1.8e-11 J                    | 3.5e-13 J                   |
| In-plane movement                 | 6.6 µm                       | 0.02 µm                     |
| Vertical movement                 | 22 µm                        | 0.3 µm                      |
| Stored energy (drift)             | 117.9 mJ (< 0.1%)            | 117.9 mJ (0.001%)           |
| Load-bearing contacts, max μ used | 9, ≤ 0.37                    | 9, ≤ 0.37                   |
| Light contacts at the limit       | 1                            | 0                           |

Without #74, the same hold at ζ = 0.05 reaches 8e-7 J. **Released at play damping** (stick
friction dropped to 0.02 straight after the 5 s hold), the weave is still at rest when let go
(KE under 1e-9 J), so #15's explosions start from a clean state rather than a fluttering one. It
springs apart within a few frames, and its energy (elastic + kinetic + gravity) never rises above
its value at release. About 74% of it is gone after 3 frames, taken by the collisions between
the sticks, and the largest stick KE is about 7% of what was stored. That energy check only
catches gross gains: a ~1e-6 J flutter would hide under the collision losses. The KE at release
is what rules the flutter out.

## Amendment: Settling Time (#84)

How long the basket weave took to come to rest was chaotic under tiny layout changes (1.3 s to
never), as the weave kept rocking on its middle row. Lowering Jolt's `mBaumgarte` stops that, not
the twist joints or the layout: ADR 001's
[amendment](adr-001-jolt-segmented-stick-bending.md#amendment-softer-position-correction-in-woven-scenes-84)
runs every world with a weave at 0.05 (`WEAVE_PHYSICS_SETTINGS`). `BASKET_WEAVE` now settles in about 3.3 s (it was 1.9 s) and holds
as before.

## Amendment: Crossings Fit on One Segment (#99)

The woven bomb with jumbo sticks (150 × 18 × 1.8 mm) never came to rest, at either Baumgarte
setting: 0.23 cm/s after 15 s at 0.05 and 0.45 cm/s at 0.2, against a rest speed of 0.05 cm/s.
Every measurement below is headless, on the table surface and the 10 m ground, at the settling
ratio. The plan,
[`docs/plans/2026-11-30-issue-099-jumbo-weave.md`](../plans/2026-11-30-issue-099-jumbo-weave.md),
has the full tables.

**What moves.** The outer columns' tip segments, next to an outer crossing, move up and down
(0.15 cm/s) and roll about their own long axis at about 37 Hz (28 Hz at 0.2). The twist angles
change by up to 0.024 mrad and the bend angles by no more than 0.005 mrad. The middle row's ground
contacts stay steady, so this is not #84's whole-weave rocking. Kinetic energy stays at
0.75–2 × 10⁻⁹ J for 15 s with no trend, and the stored energy stays put.

**Why.** A jumbo stick is wider (18 mm) than its own segments (150 / 9 = 16.7 mm). The stick
that crosses it therefore always covers a joint. Here each crossing splits into a loaded contact
and lightly loaded slivers (0.04–0.5 N) on the next segment, at 0.65–0.9 of their friction limit:
20 load-bearing contacts for 9 crossings. `BASKET_WEAVE`'s spacing rule exists to avoid this
failure ("a crossing straddling a joint ... the free tips chattered"), and when the crossing is
wider than a segment, spacing alone cannot keep it off a joint. Standard (10 mm on 12.7 mm
segments) and mini (6 mm on 9.3 mm) sticks fit; jumbo does not. A crossing over a joint does not
always chatter, though. On custom sticks, with the bomb as designed (one layout each, arm cap
10 s, then 5 s at play damping):

| Stick (L × w × t, mm) | At its default N             | On fewer segments (the rule's N) |
| --------------------- | ---------------------------- | -------------------------------- |
| 150 × 18 × 1.8, jumbo | N = 9: never at rest         | N = 7: arms at 1.0 s, holds      |
| 150 × 18 × 2.2        | N = 9: never at rest         | N = 7: arms at 1.25 s, holds     |
| 114 × 14 × 2          | N = 9: never at rest         | N = 7: arms at 1.19 s, holds     |
| 114 × 16 × 2          | N = 9: arms at 1.77 s, holds | N = 7: arms at 1.13 s, holds     |
| 150 × 20 × 1.8        | N = 9: arms at 1.35 s, holds | N = 7: arms at 1.00 s, holds     |
| 114 × 25 × 2          | N = 9: arms, then 0.23 cm/s  | (nothing narrower fits)          |

None did worse on fewer segments, and three of five came to rest only there.

**Decision.** `wovenSegmentCount` (`stick-mapping.ts`) gives a woven stick its default segment
count (ADR 002) if the widest stick that crosses it fits on one segment. If not, it gives the
largest count below that, in steps of two, that it fits on, but no fewer than
`MIN_TWIST_SEGMENT_COUNT` (5). If even that does not fit, the stick keeps its default count.
`buildWeave` applies this to every stick unless the caller passes a segment count. The width is
compared as for a square crossing, and the rule does not check where a crossing falls along the
stick: a builder weave at an angle, or with crossings off segment centres, can still put a
crossing over a joint. The woven bomb builds its sticks on `wovenBombSegmentCount`, which is that
count if its outer crossings, 3 segments out, still land on the sticks (7 segments or more). If
not, it uses the default count, as before #99: at 5 segments, 3 segments out is past the sticks'
ends, and the bomb could not be built. It spaces its crossings 3 of those segments apart
(`wovenBombSpacing`). Standard and mini sticks keep 9 and 7 segments at 38.0 mm and 27.9 mm, so
nothing measured before changes. Jumbo sticks are woven on 7 segments (21.4 mm) at 64.3 mm. Only
woven sticks change: every other jumbo scene keeps N = 9.

| Jumbo bomb layout (20 perturbations: spacing 0, ±0.05, ±0.1 mm × jitter 0, ±1e-9, 1e-6) | Armed ≤ 8 s, then still for 5 s   | Stored    | Peak stress / rupture |
| --------------------------------------------------------------------------------------- | --------------------------------- | --------- | --------------------- |
| N = 9, 3 segments (50 mm), the old layout, as designed only                             | 0 (never at rest)                 | 75 mJ     | 0.35                  |
| N = 9, 2 segments (33.3 mm), as designed only                                           | arms, at the friction limit (#14) | 408 mJ    | 0.97                  |
| N = 7, 2 segments (42.9 mm)                                                             | 17 of 20                          | 100 mJ    | 0.36                  |
| N = 5, 1 segment (30 mm)                                                                | 2 of 20                           | 357 mJ    | —                     |
| **N = 7, 3 segments (64.3 mm), chosen**                                                 | **20 of 20 (all at 1.0 s)**       | **29 mJ** | **0.19**              |

The 2-segment N = 7 layout stores more, but three of its twenty layouts fail. One arms only after
9.1 s, and in two the overhanging column tips strike at about 0.4 cm/s during the hold. The chosen
layout also arms on wood floor and carpet, at 1.62 and 24.79 m/s², and on 2 m and 20 m grounds.
It releases at 0.3× the predicted holding threshold, and its peak KE is 37–40% of what it stores
over the 20 layouts (the standard bomb's is 23–27%). Its tradeoffs:

- It is a gentler bomb than the standard one: 29 mJ against 118 mJ. Its crossings sit 64.3 mm from
  the centre, 10.7 mm from the end. The box segments have no rounded ends, so in the model the
  crossing stick lies wholly on the stick. A real jumbo stick's rounded end starts 66 mm out, so
  the outer 18 mm crossings would overlap it by about 7 mm. The mini bomb's crossings already sit
  like this.
- The weave stands on its middle row's two tips, as the standard one does. Those ground contacts
  run at 0.98 of the table's friction limit (standard: 0.6), so the stability readout lists two
  contacts near slipping. A ground contact that slides relieves the outward push, and the hold
  tests show no creep (< 20 µm in 5 s).
- A woven stick with fewer segments bends more coarsely. Mini sticks already use N = 7.

## Amendment: Diagonal Bombs (#120, #121)

**Which weaves can hold.** A straight stick's height along its length has two free parameters, and
tilting the whole weave as one plane changes no crossing. So n straight sticks have 2n − 3 height
parameters that matter, and each crossing fixes one height difference. A weave needs bent sticks
only if no straight placement satisfies its over/under order. In this model that has to stay
true after the sticks slide a few millimetres in plan, which friction (μ 0.4) does not stop while
the weave loads. A stick with only two crossings can always tilt to satisfy them. A stick that
crosses three sticks in a row, over-under-over, cannot, unless its neighbours tilt to suit it.

- **Four sticks** have five such parameters and at most six crossings. #120 measured every layout
  family it could build (headless, standard sticks, loaded like the woven bomb). A cross with a bar
  across each end: 2 angles × all 32 orders, all 0.00 mJ stored. Four sticks tangent to a circle:
  3 radii × 64 orders; 173 are refused by `planWeave` (#129's 30° limit), and the other 19 store
  0.00 mJ. 21 random arrangements where all six pairs cross, × 64 orders: of the 376 plans that
  need a gentle bend, the 60 strongest all relax to 0.00 mJ. In the strongest (planned 400 mJ),
  one stick slides 4.1 mm and lifts 8 mm, and the four end as a tilted straight stack. The
  measurements are on
  [#120](https://github.com/ardalis/StickPhysics/issues/120#issuecomment-7289030081). That search
  missed the real bomb's shape (crossings near the tips, some at under 30°); see
  [the 4-stick amendment](#amendment-the-4-stick-bomb-with-raised-friction-120), which ships one
  with raised friction.
- **The Arrowhead** (#121, `arrowheadDesign` in `weave.ts`): three sticks fanned from one apex,
  the centre one on top there, with a bar across the middle (under the outer sticks, over the
  centre one) and a bar across the bottom (the reverse). Each bar crosses three sticks. With
  straight sticks, the centre stick would have to be at least 1.5 thicknesses above the outer
  sticks' average and two below it at once, and no small slide changes that. The other bar order
  relaxes to 0 mJ.

**Measurements** (standard sticks, table, 10 m ground; the plan,
[`docs/plans/2026-11-30-issue-121-arrowhead-bomb.md`](../plans/2026-11-30-issue-121-arrowhead-bomb.md),
has the screens):

| Arrowhead, as shipped (apex 4.1 cm out, bottom bar 3.2 cm below the middles) | Result                                                        |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------- |
| As designed                                                                  | arms at 3.2 s, 222 mJ, peak stress 0.88 of rupture            |
| #14's hold set (as designed, ±0.1 mm, ±1e-9)                                 | 5 of 5 arm and hold 5 s at play damping (≤ 0.01 cm/s)         |
| #84's 20 layouts                                                             | 14 hold; 4 (1e-6 jitter) refused by `planWeave`; 2 come apart |
| Float-level noise (gravity × 1 ± 1e-7…3e-5, 11 runs)                         | all arm, energy ±0.48 %, positions ±0.25 mm                   |
| Table, wood floor, carpet; 1, 2, 10 m grounds; gravity 24.79 m/s²            | arm and hold                                                  |
| Gravity 7 and 8.5 m/s²                                                       | arm (hold not measured)                                       |
| Gravity 5, 3.71, 1.62 m/s²                                                   | comes apart (0 mJ)                                            |
| Friction trigger at 0.3× the predicted threshold                             | releases fully; peak KE 9–24 % of what it stores              |

**Tradeoffs.**

- The Arrowhead holds with some load-bearing contact near its friction limit: 0.74 as designed,
  up to 1.0 over the perturbations, most often at the apex, where three sticks cross at 36° and a
  10 mm crossing spans two segments. It does not move, but the stability readout lists contacts
  near slipping and predicts a holding threshold close to the sticks' μ. Its hold test therefore
  checks motion, creep and energy drift, not a utilization margin.
- All three fan sticks cross at one point. `planWeave` plans that, but a 1e-6 cm change splits it
  into three crossings a hair apart, and the corner correction diverges. Moving the centre stick
  sideways by 5 mm does the same; by 2.5 mm, it plans with the left stick over the right but not
  the reverse, and then holds no better.
- Gravity helps hold it: below about 7 m/s² it comes apart while loading, and the loader still
  reports it armed at rest with nothing stored ([#143](https://github.com/ardalis/StickPhysics/issues/143)).
- Jumbo and mini sticks do not make a working Arrowhead (jumbo lets go of about half its energy
  when triggered; mini comes apart; [#142](https://github.com/ardalis/StickPhysics/issues/142)). Only the standard Arrowhead's settled state ships.

### The X-Wing (#122)

`xWingDesign` in `weave.ts`: three sticks crossing at their midpoints, two at ±36° to the vertical
one, which lies on top, with a bar across all three tops and another across all three bottoms.
Each bar crosses three sticks and goes under the X sticks and over the centre stick. With
straight sticks the centre stick would have to lie above both X sticks in the middle and two
thicknesses below their average at both bars. With the bars over the X sticks instead, all 12
geometries tried relax to 0 mJ. Narrow X's (10–20° to the vertical) are mostly refused by `planWeave`:
the bars' crossings are too close together for a gentle bend.

The angle and bar position were picked from about 40 geometries (25–40° × bars 3.8–4.9 cm out, plus
neighbours). At 36° with the bars 4.4 cm out (2.6 mm from the X sticks' ends), measured as for the
Arrowhead:

| X-Wing, as shipped                                | Result                                                        |
| ------------------------------------------------- | ------------------------------------------------------------- |
| As designed                                       | arms at 3.3 s, 117 mJ, peak stress 0.62 of rupture            |
| #14's hold set                                    | 5 of 5 hold 5 s (≤ 0.0072 cm/s), every contact ≤ 0.77 of μ    |
| #84's 20 layouts                                  | 19 arm; 15 hold still; in 4 a contact slips once (12–18 cm/s) |
| Float-level noise (11 runs)                       | all arm, energy ±0.063 %, positions ±1.6 mm                   |
| Carpet; 1, 2 m grounds; gravity 7 and 24.79 m/s²  | arm and hold                                                  |
| Wood floor                                        | arms; peaks at 0.23 cm/s once in the hold                     |
| Gravity 3.71, 1.62 m/s²                           | not at rest within 8 s                                        |
| Friction trigger at 0.05× the predicted threshold | releases fully; peak KE 29–33 % of what it stores             |

- It catches again on the way down. At 0.3× the threshold (the woven bombs' release), 6 of the
  19 layouts that arm slip into a second held state with every stick still bent and about 72 mJ stored.
  At 0.05× (μ ≈ 0.02) all go off. Its release test uses 0.05×.
- It is hard to set off with a poke: 10 mN·s straight down sets it off only at the centre
  crossing (30 mN·s also at one X stick's top end).
- Jumbo sticks arm and release but do not hold still; mini sticks come apart (#142). Only the
  standard X-Wing's settled state ships.

## Amendment: The 4-Stick Bomb With Raised Friction (#120)

The owner photographed a real 4-stick bomb
([#120](https://github.com/ardalis/StickPhysics/issues/120#issuecomment-7387935017)): every pair
of sticks crosses, and each stick is in a three-point bend, held near both tips and near its
middle. Three of its six contacts are tips resting on tips. Two of those cross past the sticks'
ends in plan, which `planWeave` cannot plan, and two pairs meet at 22° and 31°. The earlier search
required crossings ≥ 1.2 cm from an end at ≥ 30°, so it never tried this shape.

Measured (headless, standard sticks, table, loaded like the woven bomb; the plan,
[`docs/plans/2026-12-03-issue-120-four-stick-bomb.md`](../plans/2026-12-03-issue-120-four-stick-bomb.md),
has the details):

- Layouts near the photo with every crossing moved just inside both sticks are plannable (bends
  under 30°). At μ 0.4 every one simulated relaxes to 0 mJ, and gravity at 50 m/s² does not help.
- Raising the sticks' μ makes them hold: of 80 such layouts at μ 0.8 and 1.0, the one shipped
  (`fourStickDesign`) arms in 2.3–2.9 s with 146–157 mJ in 19 of #84's 20 layouts (one is still
  settling at the bound). It still arms at μ 0.5, but not at 0.4.
- Once armed it needs much less: the stability readout's holding threshold is μ 0.32–0.40, and it
  holds still at 1.5× that. Loading is what needs the grip: as the tension ramps, the sticks slide
  and tilt towards a straight stack unless friction stops them early.

**Decision.** The 4-stick bomb ships with its sticks' μs and μk at
`FOUR_STICK_FRICTION_FACTOR` (2) times the Stick panel stick's (`fourStickDefinition`), on that bomb
only. The default stick, the other bombs and the builder keep wood's 0.4. The raised μ stands in for
what the model leaves out and the real bomb likely relies on: tips resting on a neighbour's face,
and the sticks' width resisting tilt. `DemoScene` solves the ground's coefficient against the raised
μ, so stick–ground pairs keep the surface's value, and the friction trigger starts from it.

Alternatives: raising the default friction (#164) changes every bomb and its shipped state, and 0.8
is high for dry wood; modelling tip contacts and face contact (#163) is the real fix but a model
change of its own. Not shipping (the earlier outcome) leaves a bomb people build by hand out of the
simulator.

**Consequences.** The bomb is not a pure prediction of the model at wood's friction; the mode hint
says its sticks grip twice as hard. When #163 lands, the factor should drop to 1 and its settled
state be baked again. A 10 mN·s poke sets it off at the top bar's middle and at several tips.

## Related Links

- Issues [#120](https://github.com/ardalis/StickPhysics/issues/120) (4-stick bomb, shipped with
  raised friction; plan
  [`docs/plans/2026-12-03-issue-120-four-stick-bomb.md`](../plans/2026-12-03-issue-120-four-stick-bomb.md);
  follow-ups [#163](https://github.com/ardalis/StickPhysics/issues/163) and
  [#164](https://github.com/ardalis/StickPhysics/issues/164)) and [#121](https://github.com/ardalis/StickPhysics/issues/121) (Arrowhead), plan
  [`docs/plans/2026-11-30-issue-121-arrowhead-bomb.md`](../plans/2026-11-30-issue-121-arrowhead-bomb.md)
- Issue [#99](https://github.com/ardalis/StickPhysics/issues/99) (jumbo weave), plan
  [`docs/plans/2026-11-30-issue-099-jumbo-weave.md`](../plans/2026-11-30-issue-099-jumbo-weave.md)

- Issue [#61](https://github.com/ardalis/StickPhysics/issues/61) (play-damping hold), plan
  [`docs/plans/2026-11-29-issue-061-woven-tip-flutter.md`](../plans/2026-11-29-issue-061-woven-tip-flutter.md);
  [#34](https://github.com/ardalis/StickPhysics/issues/34) /
  [PR #74](https://github.com/ardalis/StickPhysics/pull/74) (the root-cause fix)
- Issue [#13](https://github.com/ardalis/StickPhysics/issues/13), plan
  [`docs/plans/2026-11-29-issue-013-stability.md`](../plans/2026-11-29-issue-013-stability.md)
- [ADR 001](adr-001-jolt-segmented-stick-bending.md) (§2 hinge model, extended here),
  [ADR 002](adr-002-per-stick-segment-tuning.md) (joint frequency ceiling)
- Jolt `ContactConstraintManager.cpp` (`CachedManifold::SaveState`,
  `CachedContactPoint::SaveState`)
