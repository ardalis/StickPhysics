# Issue #41: Bound custom stick values to what the simulation can run stably

Issue: <https://github.com/ardalis/StickPhysics/issues/41> (part of story #1; found in #24).
Branch: `feat/41-stick-value-bounds`.

## Problem

`stickDefinitionErrors` only checks signs and a few relations. Since #24 a user can type any
custom stick (length `1e9` mm, E `1e9` GPa, 0.01 mm thick) and it goes straight to Jolt. A
stick the fixed 3840 Hz substep (ADR 001) cannot resolve makes the simulation blow up and the
app stops in `failPhysics`.

## Evidence (headless probe, 3840 Hz, 20 velocity steps)

A temporary probe (not committed) ran each candidate through the validation suite's two
scenarios: a tilted drop from 10 cm, 2 s to settle, then 5 s at rest; and the release (press
mid-span down 5% of a 0.88 L span, hold, remove one roller, peak KE minus gravity's work vs.
the stored Σ½kθ²). Pass: rest drift < 1 µm, speed < 10 µm/s; release peak ≤ 1.05× stored.

**Stiffness is the numerical limit.** `simTuningFor` (ADR 002) keeps every stick's joints at
or below ω_max by adding segments-then-inertia. Past N = 3 × 20 it falls back to N = 3 with
whatever scale it takes. Short, thick, stiff, light sticks (40 × 30 mm, E = 30 GPa, ρ = 100):

| Thickness | N × scale | Rest                          | Release peak / stored |
| --------- | --------- | ----------------------------- | --------------------- |
| 0.77 mm   | 3 × 20    | settled                       | 0.39                  |
| 1.09 mm   | 3 × 40    | settled                       | 0.63                  |
| 1.55 mm   | 3 × 80    | settled                       | **1.40** (gains)      |
| 2.2 mm    | 3 × 160   | settled                       | **1.77**              |
| 5 mm      | 3 × 743   | **2.3 mm off flat, 4.8 cm/s** | **2.6**               |

So the fallback is where custom sticks break. The bound is ADR 002's own cap: a valid stick
must reach the ceiling within N ≥ 3 at scale ≤ 20 (`maxBendInertiaScale`), the regime ADR 002
validated (mini at 7 × 19.45), with about 2× margin before the first failure (× 80).

**Field corners** (each settled and released at ≤ 0.78× unless noted):

| Case                                                   | Result                                                      |
| ------------------------------------------------------ | ----------------------------------------------------------- |
| 300 × 30 × 5 mm, E 30, ρ 1200 (54 g)                   | ok, N = 9 × 10                                              |
| 300 × 10 × 0.5, E 2, ρ 1200 (soft)                     | ok                                                          |
| 300 × 3 × 0.5, E 1, ρ 1500                             | flops during the hold (held KE 460× stored): too soft/heavy |
| 300 × 3 × 0.5, E 1, ρ 650 / E 3, ρ 1500                | ok                                                          |
| 40 × 3 × 0.5, ρ 100 (6 mg)                             | ok, N = 3 × 10                                              |
| 40 × 3 × 0.5, E 2, ρ 1200                              | ok                                                          |
| standard, ζ = 0 / ζ = 10 / μ = 2                       | ok                                                          |
| standard, restitution 1 with ζ = 0 or 10               | **never settles** (90 cm/s after 7 s)                       |
| standard, restitution 0.9 with ζ = 0 or 10 (and μ = 2) | ok                                                          |

Narrow sticks (w/t ≤ 3) sometimes land on their edge; that is physical, not instability.

## Decision: the bounds

| Field               | Range                 | Why                                                                    |
| ------------------- | --------------------- | ---------------------------------------------------------------------- |
| Length              | 40–300 mm             | mini is 65, jumbo 150; 300 is a ruler. Shorter sticks get N = 3 anyway |
| Width               | 3–30 mm               | stirrer to tongue-depressor-and-then-some; ω does not depend on width  |
| Thickness           | 0.5–5 mm, ≤ width     | 0.5 mm = 5× the 0.1 mm penetration slop                                |
| End radius          | 0 to width/2          | unchanged                                                              |
| Density             | 100–1200 kg/m³        | balsa ~150 to dense hardwoods and plastics                             |
| Young's modulus     | 2–30 GPa              | balsa ~3, birch 12, bamboo ~20; E = 1 with ρ = 1500 flopped            |
| Damping ratio ζ     | 0–10                  | unchanged; 0 and 10 both settle                                        |
| Static friction μs  | 0–2                   | was 0–10; rubber on rubber is ~1–2                                     |
| Kinetic friction μk | 0 to μs               | unchanged                                                              |
| Restitution         | 0–0.9                 | was 0–1; 1 never settles (birch ≈ 0.3)                                 |
| Stiffness           | needs N ≥ 3 at ≤ × 20 | the measured numerical limit; message gives the thickest allowed       |

The field ranges go in `stickDefinitionErrors` (`STICK_LIMITS` in `stick-definition.ts`). The
stiffness rule depends on the simulation tuning, so it lives in `stick-mapping.ts`
(`stickSimulationErrors`, = definition errors + stiffness), which the panel uses. `simTuningFor`
throws instead of falling back, so a too-stiff stick can never reach Jolt by another path
(defense in depth; the app's apply path already reports a `RangeError`). ADR 003 records the
decision and replaces ADR 002's rule 3.

## Phases

### 1. Limits in the definition

- [x] `STICK_LIMITS` (min/max per numeric field) in `src/sim/stick-definition.ts`; messages name
      the limits with units (`lengthMm must be between 40 and 300 mm (got …)`).
- [x] `MAX_DAMPING_RATIO` kept as an alias of the limit (mapping uses it).
- [x] Unit tests (`stick-definition.test.ts`): every bound accepted at min and max, rejected
      just outside; presets valid; message wording.

### 2. Stiffness rule in the mapping

- [x] `maxThicknessFor(def)` (thickest the tuning can run for the other values) and
      `stickSimulationErrors(def)` in `src/sim/stick-mapping.ts`.
- [x] `simTuningFor` throws a `RangeError` instead of the N = 3 fallback.
- [x] Unit tests (`stick-mapping.test.ts`): edge stick at × 20 accepted and ≈ 20; just over
      rejected with the message; `maxThicknessFor` agrees with `bendInertiaScaleFor`; presets
      clean; the old fallback test replaced.

### 3. Physics at the bounds

- [x] `src/sim/stick-bounds.test.ts`: at 3840 Hz, each edge stick (stiffest allowed at 3 × 20,
      long soft heavy, tiny light, big heavy stiff, contact extremes ζ/μ/e) settles from a drop
      and holds still for 5 s; the bending ones release without gaining energy.

### 4. Stick panel

- [x] `StickField` gets `min`/`max` from `STICK_LIMITS`; inputs carry them (`novalidate` keeps
      the panel's own messages).
- [x] `readStickForm` uses `stickSimulationErrors`; `humanizeError` keeps units.
- [x] Unit tests (`stick-form.test.ts`): limits in messages, stiffness message on the edited
      field, min/max match the limits.
- [x] E2E (`e2e/stick-panel.spec.ts`): inputs expose min/max; an out-of-range and a too-stiff
      stick are refused with the limit shown.

### 5. Docs

- [x] ADR 003 (limits and the stiffness ceiling; replaces ADR 002 rule 3), indexed in `docs/adr/README.md`.

### 6. Independent review

- [x] Fresh-context agent reviewed the full diff against the issue (correctness, missed
      requirements, coverage, regressions, security, performance, accessibility). Nothing high.
- [x] Findings addressed:
  - Medium: the app's three-point-bend scene presses to a fixed strain, too deep for the longest,
    thinnest sticks. Out of scope (`demo-scene.ts`): filed as #50 (sub-issue of #1), and ADR 003
    now says the bound tests cover the drop and 5%-press scenarios.
  - An out-of-range width or μs no longer adds a second error on the end radius or μk; a
    followed round end stays within 15 mm; relations are checked only once both fields are in
    range.
  - The stiffness error now shows alongside errors in unrelated fields.
  - The end-radius and μk inputs' `max` follows the width and μs (`fieldMax`).
  - The offered thickness is rounded down to the input's 0.1 mm step, less a rounding error.
  - ADR 002 rule 3 now points to ADR 003; ADR 003 notes that an explicit `segmentCount`
    bypasses the ceiling (relevant to #17).
  - Skipped: the "ends longer than the stick" case can now fail only below the length limit.
    The test now expects the length error, and the relation stays as a guard.

### 7. Verification

- [x] `npm run verify` clean (323 unit tests); `npm run test:e2e` passes (20/20) after merging
      `main` (#48).

## Out of scope

- Shipping the soft/flop regime as a "may be unstable" warning instead of an error.
- `largeSceneSegmentCount` at 1920 Hz (#17) would need its own ceiling.
