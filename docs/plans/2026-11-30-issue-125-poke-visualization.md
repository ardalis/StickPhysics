# Issue #125: Poke tool visualization

[#125](https://github.com/ardalis/StickPhysics/issues/125): "When the poke tool is enabled/active,
show a rod or something that represents the 'poker' and on click show it moving to push the bomb."

## Requirements (from the issue and the brief)

- With the poke tool on, a rod follows the pointer over the scene, its tip on the stick under it.
- A poke animates a push that is in sync with the real impulse: the rod's tip touches the stick
  at the moment the poke command is sent to the worker, never after the stick starts to move.
- Touch (#111, #116, #117): no hover, so the rod appears on press, aims during the drag, strikes
  on release; a second finger (pinch) takes it away without a strike.
- Render on demand (#44): the rod draws only while it moves; an idle page with the rod parked
  over a still stick stops drawing.
- Freeze/thaw (ADR 007): the rod is main-thread only; a strike sends the same poke command, which
  thaws the scene in the worker as before.
- Purely visual: the poke command, its point, direction and impulse are unchanged.

## Decisions

- **Send at contact.** On release the rod strikes (a short accelerating thrust) and the poke is
  sent when its tip reaches the stick, from the point where the hit is at that moment (it is
  tracked in the frame of the stick segment, as today). The worker applies it within one tick, so
  the stick can only start moving after the rod touches it. The cost is the thrust's ≈ 70 ms
  before the command leaves; the command itself is the same. With `prefers-reduced-motion` there
  is no thrust: the poke is sent on release, and the rod shows at contact and fades.
- **The rod's shaft is tilted for legibility.** A click pushes along the view ray, so a rod on
  that axis would be seen end-on. The tip and every motion of the rod follow the true push
  direction; only the shaft leans away from it, towards the top of the screen (as if held from above), by up to 22°
  (scaled by how much the direction looks into the screen: a drag poke, seen side-on, is not
  tilted). An aim ring at the contact point (drawn over the sticks) shows where it will hit.
- **States encode meaning.** Aiming: the rod is translucent. Pressed (wind-up): it draws back and
  turns solid. Striking, pushing (follow-through scaled by the impulse slider), retracting and
  fading. No rod when the page cannot poke: a replay (#29) or a woven bomb settling out of sight
  (ADR 007), where the worker drops pokes; there a release pokes exactly as before.
- **Look** (frontend-design): a workshop pin pusher, not a UI widget. Dark slate steel shaft, a
  brass ferrule, a matte rubber tip. None of the scene's signal colours (tension orange/red, slip
  cyan, selection/press point blue, overlap magenta) are reused.
- The "Poke selected stick" button strikes with the rod too (same send-at-contact). The test
  hook's `triggers.poke` stays immediate (tests rely on it applying within the same task).

## Phases

### 1. Pure strike timeline (Vitest)

- [x] `src/render/poke-strike.ts`: a headless state machine (aim, press, strike, contact, push,
      retract, cancel) driven by a clock, giving the tip's standoff from the surface, the rod's
      opacity, and firing `onContact` exactly once.
- [x] `src/render/poke-strike.test.ts`: contact fires once at the thrust's end; standoff decreases
      monotonically during the thrust; follow-through scales with strength and is clamped; a
      cancel before contact never fires; reduced motion fires on release; idle reports no change
      (render on demand).

### 2. The rod in the scene

- [x] `src/render/poke-rod.ts`: Three.js meshes (shaft, ferrule, tip, aim ring), placed from tip
      point, push direction and camera; tilt rule as above, kept above the ground.
- [x] `src/render/scene.ts`: hover aims (mouse), press shows and winds up (all pointers), drag
      re-aims, release strikes and calls the poke handler at contact; pinch, tool off, lost
      capture, pointer leave and `clearViews` hide it. The tip follows the drawn stick
      (interpolated poses). Renders requested only while the rod changes.
- [x] `setPokeHandler` takes the handler plus `canPoke()` and `strength()`; `strike()` for the
      button. Test hook `render.pokeRod`.

### 3. Wiring

- [x] `src/main.ts`: `canPoke` = no replay, not preparing; strength from the impulse slider.
- [x] `src/ui/trigger-panel.ts`: "Poke selected stick" strikes through the view when there is one.

### 4. E2E (Playwright)

- [x] Mouse: hover shows the rod at the stick, click strikes and pokes, the rod goes away after,
      and an idle page with the rod parked stops drawing.
- [x] The frozen woven bomb: a click strike pokes it and it goes off.
- [x] Touch (`@mobile`): press shows the rod, a tap pokes; a pinch starting on a stick shows no
      strike and no poke (extends the existing tests).

### 5. Independent review

- [x] A separate agent reviews the full diff (correctness, sync, touch, render on demand,
      freeze, security, performance, accessibility); significant findings addressed.

### 6. Verification

- [x] `npm run verify` passes.
- [x] `npm run test:e2e -- --workers=2` passes.

## Review outcome

An independent review agent read the full diff. Addressed:

- **The rod rode along with the stick after contact** (and, paused, pushed through it): from
  contact on it stays where it landed; the follow-through is now 0.5–1.5 mm (a stick is 2 mm).
- **"In sync" is the weak sense**: the stick never moves before the rod touches it, but the moved
  poses arrive a physics frame or two after the contact. The rod now rests on the surface for
  40 ms and eases into its follow-through, so it does not sink into a stick that has not moved
  yet; comments say so.
- **A button strike could lose its poke** to an unrelated pointer press, a lost capture or the
  tool going off: strikes now know whether a pointer or the button started them; pointer events
  only cancel pointer strikes, and the button pokes at once (no rod) while a pointer is pressed.
- **A poke that throws is now reported** (`console.error`) instead of aborting the frame, since it
  runs from a display frame rather than a pointer handler.
- **Per-frame work while hidden**: `PokeStrike.update` returns at once when hidden.
- **Reduced motion** follows the preference live (`change` listener).
- **No shader recompile on the first press**: the rod's materials stay transparent; only
  `depthWrite` follows opacity.
- After a button strike, the rod goes back to aim at the mouse if it is over a stick.
- Test gap: an e2e test now checks the page stops drawing after a strike.

Not changed:

- A press while a strike is still in its follow-through (a quick double click) pokes on release
  without its own rod. Ordering stays correct (the first strike lands in 70 ms, before a human
  second release); queuing a second strike is not worth the state.
- The e2e "poke before contact" watcher is a smoke check (timers starve while software WebGL
  draws); the exact contact-before-send guarantee is covered by the `PokeStrike` unit tests.
