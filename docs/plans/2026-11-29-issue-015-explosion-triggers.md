# Issue #15: Explosion triggers — friction reduction and the poke tool

Issue: https://github.com/ardalis/StickPhysics/issues/15 (part of story #4, which it completes
together with #11 and #17). Branch: `feat/15-explosion-triggers`.

## Context gathered

- Story #4 acceptance: lowering friction past a threshold explodes a stable bomb; clicking or
  dragging a stick at a joint applies a configurable impulse that can trigger it; all sticks
  release in a cascade (not removed one by one); sticks collide with the ground and each other
  and settle; slow motion (0.1×–1×) and reset/replay exist (#11 already shipped those).
- #13's note on the issue: `readContacts` gives each contact's utilization |F_t| / (μ·F_n); the
  weave's crossings sit at ≤ 0.37, so friction would have to drop below ≈ 0.37·μ before they
  slide. With friction 0.02 `BASKET_WEAVE` comes apart. Auto slow motion could reuse
  `EquilibriumDetector`'s speeds; stability tracking is on only while the overlay is shown.
- #34 / PR #74 (merged) and #61 / PR #77 (merged): the weave settles at ζ = 0.5 and then holds
  for 5 s at the play ratio ζ = 0.05, and a released weave does not gain energy. So the
  explosion runs at play damping without a damping switch at the trigger moment.
- `SimBody.friction` already sets Jolt's per-body coefficient on a live body. Jolt recomputes a
  pair's combined friction √(μ₁μ₂) whenever it builds the contact constraints, every step, so
  the new value applies on the next step. (The weave release test relies on this.)
- Jolt `BodyInterface.AddImpulse(id, impulse, point)` changes velocity at once, so a poke while
  paused shows up on the next Step.
- The app has no bomb scene: #14 (presets) and #47 (pre-bent builder sticks) are in progress on
  other branches, with nothing pushed for #14. The e2e test needs a bomb, so this PR adds one
  minimal scene preset, `basket-weave`, built from `BASKET_WEAVE` (see Assumptions).

## Probe measurements (headless, `BASKET_WEAVE`, table ground, standard sticks μ = 0.4)

- Loading: tension 0.5 s at ζ = 0.5, settled at 1.93 s sim time, 2.8 s wall in Node
  (≈ 8.4 ms per frame for the 54 segments).
- Holding threshold the readout predicts: every load-bearing contact is a stick–stick crossing,
  and the largest |F_t|/F_n is 0.149 (utilization 0.371 × μ 0.4). Sweeping all sticks' μ from a
  settled snapshot, 1 s each (first probe, with the ground's coefficient left alone):
  - μ ≥ 0.149 (1.0× the prediction): nothing moves (peak stick KE ≈ 5e-13 J);
  - μ = 0.141 (0.95×): slip starts (peak stick KE 2e-6 J); the weave slides a little and
    catches again, keeping its stored energy;
  - μ 0.097–0.134: the same, partial slips that re-lock as forces redistribute;
  - μ = 0.089 (0.6×): loses 20%; μ ≤ 0.082 (0.55×): the whole weave springs apart, and at 0.074
    a stick slid off the 2 m ground slab and fell forever (the stick–ground pair had dropped too).
- So the trigger now keeps the stick–ground pair at the surface's value (see Assumptions).
  Measured again that way (`explosion.test.ts`): slip still starts just below 1.0×; at 0.5× the
  weave shifts and catches again, each stick keeping about half its energy; at 0.4×, 0.3× and
  0.2× it lets go completely and settles flat on the ground within 1.6–1.9 s (peak KE 23–24% of
  stored). At 0.1× (μ ≈ 0.015) one stick slips out with nearly all its energy, jumps ~47 cm and
  leaves the slab: filed as #83.
  So slip starts within 5% of the predicted threshold, and a full release needs 0.4–0.5× of it.
- Pokes: the weave is robust. Single-segment impulses of up to 5 mN·s at most crossings, in any
  direction, do not set it off. A 10 mN·s push down on the centre crossing does (as does 3 mN·s,
  though 5 and 7 mN·s do not: whether a poke trips it depends on where the struck stick lands).
  A finger push of 1 N for 10 ms is 10 mN·s, so a 10 mN·s default is plausible.
- After a poke cascade, KE is back at rest about 2.2 s later. Sticks end up on the ground or lying on each
  other; all of them have straightened (stored energy → 0).

## Assumptions / decisions

- **Global friction = stick μ**, an absolute coefficient, not a multiplier (slider 0.005–2).
  Unset, every stick keeps its own definition's μ. A per-stick override wins over the global
  value. The trigger is the friction **between sticks**: setting the global value re-solves the
  ground's coefficient for it (`DemoScene.friction` → `applySurface`), so a stick–ground pair
  keeps the surface's value. A stick with an override meets the ground at √(μ_ground·μ_override).
  While the woven bomb is loading, the user's values wait: it tensions at its own μ, and they
  apply once it arms (otherwise a lowered μ collapses it while loading, and that pile would become
  the Reset target). Friction is a user setting,
  like gravity: Jolt snapshots do not hold it, so Reset keeps the current values. Resetting a
  bomb at lowered friction therefore sets it off again, which works as a replay.
- **Predicted holding threshold** (`FrictionSummary.holdingFriction`): the smallest common stick
  μ at which every load-bearing contact still holds under the current forces. For each contact,
  stick–stick needs μ ≥ |F_t|/F_n, and stick–kinematic body (coefficient c) needs
  √(c·μ) ≥ |F_t|/F_n, so μ ≥ (|F_t|/F_n)²/c. Contacts with static bodies (the ground) are left
  out, since their pair is kept. Forces redistribute once something slips, so it predicts where
  slip starts, not where the whole bomb lets go; the panel says so ("Starts to slip below about
  μ X; a woven bomb lets go fully near half that") and shows it only while the scene is at rest.
  Limits: assumes one common stick μ, treats a held (kinematic) stick as fixed, linear friction
  only.
- **Poke**: an impulse (UI: mN·s, default 10, range 1–50) at the hit point on the hit segment
  (`pokeStick`). A click pushes along the view ray (into the stick as seen). A drag that starts on
  a stick pushes in the drag direction, in the plane facing the camera through the hit point. The
  magnitude is always the set value. While the poke tool is on, a drag that starts on a stick
  does not rotate the camera. The work a poke does is reported as the KE it gives the struck
  segment, p²/(2m) plus the cross term with its current velocity. That is an upper bound: the
  joints share and partly absorb it within the step.
- **Explosion detection** (`ExplosionDetector`): when the scene is quiet (KE ≤ 1 µJ), it
  records the stored elastic energy E₀, and arms if E₀ ≥ 5 mJ. It fires when the KE reaches 1% of E₀
  **and** the elastic energy has fallen 10% below E₀. The second condition keeps a poke that does
  not trip the bomb, or loading, from counting. It then waits for quiet again. When it fires and
  "Slow motion on explosion" is on (default), the time scale drops to 0.1×, and Reset brings
  back the earlier speed. The check samples once per new simulated frame (an idle paused page
  samples nothing).
- **Bomb scene** `basket-weave` ("Woven bomb (3 × 3)"): built bent and stress-free at ζ = 0.5,
  tensioned live (0.5 s ramp), and armed once the equilibrium detector says it has settled: play
  damping (each definition's ζ), then the controller saves the state, so Reset returns to the
  armed bomb. Live rather than synchronous loading keeps the page responsive (the load is
  about 3 s of wall time) and shows the bomb being loaded. A `WeaveLoader` records its phase with
  every save and re-applies it after a reset, as `SceneSettler` does for the builder.
  #14 can absorb or replace this preset.
- `src/main.ts` changes stay small: build the triggers panel, attach it and the loader in
  `loadScene`, call `update()` per frame, and the hook entries.

## Phase 1 — Headless trigger API

- [x] `units.ts`: `impulseToSim` / `impulseFromSim` (N·s ↔ kg·cm/s)
- [x] `src/sim/friction-control.ts`: `StickFriction` (global value, per-stick overrides, live
      apply, `effective(name)`)
- [x] `src/sim/poke.ts`: `pokeStick(stick, point, impulse)` (nearest segment, `AddImpulse` at the
      point, returns segment and work)
- [x] `contact-forces.ts`: `holdingFriction` in `FrictionSummary` (+ overlay line)
- [x] `src/sim/explosion.ts`: `ExplosionDetector`
- [x] Unit tests: friction control on live bodies, poke momentum (Δp = impulse, angular part
      r × p), the holding-friction formula on synthetic readings, the detector on number sequences

## Phase 2 — Bomb scene

- [x] `Weave.tension(seconds, elapsed?)` to resume a ramp
- [x] `src/sim/weave-loader.ts` + `basket-weave` preset in `scene-presets.ts` / `demo-scene.ts`
- [x] Tests: loads, arms at play damping, Reset → armed / initial restarts loading

## Phase 3 — Explosion physics tests (`src/sim/explosion.test.ts`, woven bomb fixture)

- [x] Fixture: the `basket-weave` DemoScene, stepped until armed, snapshot shared by the tests
- [x] Friction trigger: predicted threshold reported (≈ 0.15); 1.05× → nothing slips; 0.9× →
      slip starts; 0.3× → full cascade (0.5× only shifts the weave; see the probe)
- [x] Poke trigger at the centre crossing → full cascade
- [x] Cascade checks (both triggers): runs at play damping; every stick straightens (elastic
      < 5% of its own) and moves; peak KE ≤ stored + poke work + gravity's work; settles on
      the ground within 5 s (equilibrium detector), every stick lying low
- [x] The detector fires in the cascade, not during loading, the hold, or a poke that does not
      trip the bomb
- [x] Solver settings check: cascades at the ADR 001 settings (20 velocity steps, 16 substeps);
      noted in the PR

## Phase 4 — UI

- [x] `index.html` + `src/ui/trigger-panel.ts`: friction slider with target (all sticks / one
      stick), restore, predicted threshold, poke tool toggle and magnitude, auto slow motion
- [x] `render/scene.ts`: poke mode (click / drag on a stick → hit point and direction), and
      `project()` for the e2e hook
- [x] `main.ts` wiring (minimal) and test hook (`triggers`)
- [x] e2e (`e2e/explosion.spec.ts`): load the bomb, wait until armed, pause, poke through the hook,
      step, play, sticks moved and energy released; and one click-on-canvas poke

## Phase 5 — Review

- [x] Independent review by a fresh-context agent of the whole diff against the issue and story #4
      (correctness, missed requirements, tests, security, performance, accessibility)
- [x] Address all significant findings (record skipped ones here)

Review findings and what was done:

- Fixed: poke stuck after releasing outside the canvas (pointer capture, `lostpointercapture`);
  per-frame detector work on an idle page (samples only new frames); the readout's wording (slip
  onset, not full release) and the plan's stale numbers; an e2e that lowers the slider until the
  bomb lets go; user friction collapsing a loading bomb (applies once armed); a poke landing off a
  moving stick (hit point kept in the nearest segment's frame and moved with it); slider range
  (0.005–2, so μ = 0 cannot drop the ground pair and μ > 1 is not clamped); the hint now says a
  single stick's value changes its ground grip; a keyboard route to poke ("Poke selected stick");
  Reset restores the speed slow motion replaced; the readout hidden while things move; the target
  select no longer rebuilt when the stick names are unchanged; e2e resets to the armed snapshot
  before poking (no flake from extra frames); tests now also require a real release (peak KE ≥
  10% of stored), sticks on the slab (y > 0, inside its edges), a small poke that does not set it
  off on the real weave, and a bit-exact replay of a resumed loading ramp.
- Not changed, with reasons: `holdingFriction` next to held builder sticks (they are kinematic
  only before Settle, where nothing is meant to explode; documented as a limit); twisting
  friction not in the prediction (documented); arming replaces a Save made while loading
  (arming is the state users want to return to); the poke tool checkbox without WebGL (the page
  shows a WebGL error then); two raycasts per hover with the poke tool on (cheap at this scene
  size); friction changes do not wake sleeping bodies (sleeping is off, ADR 001; noted for #13/#17).
- Filed: #83 (a stick that leaves the ground slab falls forever). Not filed (PR notes): friction
  settings are not saved in scene files or share links.

## Phase 6 — Verification

- [x] Merge origin/main
- [x] `npm run verify` clean
- [x] `npm run test:e2e` clean
