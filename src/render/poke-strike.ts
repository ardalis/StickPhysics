/**
 * The poke rod's timeline (#125): where its tip is relative to the stick it aims at, and how
 * opaque it is, as the user aims, presses, releases and the rod strikes. Pure bookkeeping driven
 * by a clock (ms), no Three.js, so Vitest covers it; `render/poke-rod.ts` draws what it says.
 *
 * The strike is in step with the real impulse in this sense: `onContact` (which sends the poke to
 * the physics worker) fires on the frame the tip reaches the stick, never earlier and exactly once,
 * so the stick never moves before the rod touches it. The worker applies the poke on its next tick
 * and the moved poses arrive a message later, so the stick starts moving a physics frame or two
 * (tens of ms) after the contact. The tip therefore rests on the surface for
 * {@link STRIKE_TIMING.contactHoldMs} before its follow-through, which eases in, so it does not
 * sink into a stick that has not moved yet.
 *
 * Distances are render metres (the scene's units), measured from the stick's surface along the
 * push direction: positive is in front of the surface (not touching yet), negative is the
 * follow-through into where the stick was.
 */

export type StrikePhase =
  | 'hidden'
  /** Following the pointer, translucent: a click here pokes. */
  | 'aiming'
  /** Pressed: drawn back (wind-up) and solid. */
  | 'pressed'
  /** Released: the accelerating thrust towards the stick. Contact ends it. */
  | 'striking'
  /** The follow-through after contact, then a short hold. */
  | 'pushing'
  /** Pulling back and fading out. */
  | 'retracting'
  /** Fading out without a strike (the pointer left, a pinch, the tool went off). */
  | 'fading';

export interface StrikeFrame {
  readonly phase: StrikePhase;
  /** Tip distance in front of the surface along the push direction, m (negative: pushed in). */
  readonly standoff: number;
  /** Rod opacity, 0–1 (0: not drawn). */
  readonly opacity: number;
  /** Opacity of the aim ring at the contact point (shown only while aiming or pressed). */
  readonly ringOpacity: number;
}

/** Timings, ms. The thrust is short and accelerating, as a flick of the wrist is. */
export const STRIKE_TIMING = {
  /** Aiming: easing to the aim standoff and fading in. */
  aimMs: 110,
  /** Pressed: drawing back. */
  windUpMs: 120,
  /** Released: from wherever it was to contact. */
  thrustMs: 70,
  /** Contact: resting on the surface while the poke reaches the worker and comes back. */
  contactHoldMs: 40,
  /** Then the follow-through. */
  pushMs: 90,
  /** Holding at the end of the follow-through. */
  holdMs: 70,
  /** Pulling back and fading. */
  retractMs: 260,
  /** Fading out without a strike. */
  fadeMs: 140,
  /** Reduced motion: how long the rod shows at contact before it fades. */
  reducedHoldMs: 220,
} as const;

/** Standoffs, m. */
export const STRIKE_STANDOFF = {
  aim: 0.012,
  windUp: 0.022,
  retract: 0.03,
} as const;

/** Rod opacity while aiming (translucent: a suggestion, not yet a press). */
export const AIM_OPACITY = 0.55;

/**
 * Follow-through depth, m, for an impulse `strength` (0–1 of the slider's range), clamped. Shallow
 * (a stick is 2 mm thick): a pushed stick moves away, a paused one stays, and the tip must not come
 * out the other side.
 */
export function followThrough(strength: number): number {
  const s = Number.isFinite(strength) ? Math.min(1, Math.max(0, strength)) : 0;
  return 0.0005 + 0.001 * s;
}

const easeOut = (t: number) => 1 - (1 - t) * (1 - t);
const easeIn = (t: number) => t * t;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (t: number) => Math.min(1, Math.max(0, t));

export interface PokeStrikeOptions {
  /** `prefers-reduced-motion`: no travel; the poke is sent on release. */
  readonly reducedMotion?: boolean;
}

export class PokeStrike {
  private phase: StrikePhase = 'hidden';
  private t0 = 0;
  /** Values at the start of the current phase (where a transition eases from). */
  private fromStandoff: number = STRIKE_STANDOFF.aim;
  private fromOpacity = 0;
  private fromRing = 0;
  private depth = 0;
  private onContact: (() => void) | undefined;
  /** Aim again once the strike is over (the mouse is still over a stick). */
  private resumeAim = false;
  private last: StrikeFrame = {
    phase: 'hidden',
    standoff: STRIKE_STANDOFF.aim,
    opacity: 0,
    ringOpacity: 0,
  };
  /** `prefers-reduced-motion`; may change while the page is open. */
  reducedMotion: boolean;
  /** Strikes started and contacts made, for the e2e hook. */
  strikes = 0;
  contacts = 0;
  /** The last strike's time from release to contact, ms (undefined until one lands). */
  lastThrustMs: number | undefined;
  private releasedAt = 0;

  constructor(options: PokeStrikeOptions = {}) {
    this.reducedMotion = options.reducedMotion ?? false;
  }

  /** The current phase. */
  get current(): StrikePhase {
    return this.phase;
  }

  /** A strike is under way (released, not yet faded out): aim and press wait for it. */
  get busy(): boolean {
    return this.phase === 'striking' || this.phase === 'pushing' || this.phase === 'retracting';
  }

  /** The frame as of the last {@link update}. */
  get frame(): StrikeFrame {
    return this.last;
  }

  /** The pointer is over a stick that can be poked: show the rod there (no-op mid-strike). */
  aim(now: number): void {
    if (this.busy) {
      this.resumeAim = true;
      return;
    }
    if (this.phase === 'aiming') return;
    this.enter('aiming', now);
  }

  /**
   * Until contact and its follow-through are over, a new press or release has to wait (the
   * caller pokes without the rod then); a retracting rod can be pressed again.
   */
  get striking(): boolean {
    return this.phase === 'striking' || this.phase === 'pushing';
  }

  /** A press on a stick: wind up. Returns false while {@link striking}. */
  press(now: number): boolean {
    if (this.striking) return false;
    this.resumeAim = false;
    this.enter('pressed', now);
    return true;
  }

  /**
   * Released: strike. `onContact` fires once, when the tip reaches the stick (at once with
   * reduced motion). From hidden (a keyboard poke) it starts solid at the wind-up standoff.
   * Returns false while {@link striking}, without calling `onContact`.
   */
  release(now: number, strength: number, onContact: () => void): boolean {
    if (this.striking) return false;
    this.resumeAim = false;
    this.depth = followThrough(strength);
    this.onContact = onContact;
    this.strikes++;
    this.releasedAt = now;
    if (this.reducedMotion) {
      this.enterAt('pushing', now, 0, 1, 0);
      this.contact(now);
      return true;
    }
    if (this.phase === 'hidden' || this.phase === 'fading' || this.phase === 'retracting') {
      // Nothing aimed (a keyboard poke): appear drawn back, then strike.
      this.enterAt('striking', now, STRIKE_STANDOFF.windUp, 1, 0);
    } else {
      this.enter('striking', now);
    }
    return true;
  }

  /**
   * The pointer left, or the aim has nothing to poke: fade out. Mid-strike the strike still
   * finishes (its poke was asked for), and does not aim again after.
   */
  hide(now: number): void {
    this.resumeAim = false;
    if (this.busy || this.phase === 'hidden' || this.phase === 'fading') return;
    this.enter('fading', now);
  }

  /**
   * Called off (a pinch, the tool off, a lost pointer): fade out, and a strike that has not
   * reached the stick yet never pokes.
   */
  cancel(now: number): void {
    this.resumeAim = false;
    if (this.phase === 'striking') {
      this.onContact = undefined;
      this.enter('fading', now);
      return;
    }
    if (this.busy) return; // contact made: the poke was sent; let the rod pull back
    this.hide(now);
  }

  /** Gone at once (the scene was cleared): no fade, no poke. */
  reset(): void {
    this.onContact = undefined;
    this.resumeAim = false;
    this.phase = 'hidden';
  }

  /**
   * Advances to `now`: runs the phase transitions, fires `onContact` when the thrust reaches the
   * stick, and returns whether the frame changed (so an idle rod asks for no draw, #44).
   */
  update(now: number): boolean {
    const before = this.last;
    // Idle and hidden: nothing to do (this runs every display frame).
    if (this.phase === 'hidden' && before.phase === 'hidden') return false;
    while (this.advance(now)) {
      // Each call moves on one phase; a late frame may cross several (contact fires on the way).
    }
    const f = this.compute(now);
    this.last = f;
    return (
      f.phase !== before.phase ||
      f.standoff !== before.standoff ||
      f.opacity !== before.opacity ||
      f.ringOpacity !== before.ringOpacity
    );
  }

  /** Moves on to the next phase if the current one is over; returns whether it did. */
  private advance(now: number): boolean {
    const t = now - this.t0;
    const T = STRIKE_TIMING;
    switch (this.phase) {
      case 'striking':
        if (t < T.thrustMs) return false;
        this.enterAt('pushing', this.t0 + T.thrustMs, 0, 1, 0);
        this.contact(now);
        return true;
      case 'pushing': {
        const length = this.reducedMotion ? T.reducedHoldMs : T.contactHoldMs + T.pushMs + T.holdMs;
        if (t < length) return false;
        this.enterAt('retracting', this.t0 + length, this.reducedMotion ? 0 : -this.depth, 1, 0);
        return true;
      }
      case 'retracting': {
        const length = this.reducedMotion ? T.fadeMs : T.retractMs;
        if (t < length) return false;
        const end = this.t0 + length;
        if (this.resumeAim) {
          this.resumeAim = false;
          this.enterAt('aiming', end, STRIKE_STANDOFF.retract, 0, 0);
        } else {
          this.enterAt('hidden', end, STRIKE_STANDOFF.aim, 0, 0);
        }
        return true;
      }
      case 'fading':
        if (t < T.fadeMs) return false;
        this.enterAt('hidden', this.t0 + T.fadeMs, STRIKE_STANDOFF.aim, 0, 0);
        return true;
      default:
        return false;
    }
  }

  private compute(now: number): StrikeFrame {
    const T = STRIKE_TIMING;
    const t = Math.max(0, now - this.t0);
    const ease = (ms: number) => (this.reducedMotion ? 1 : easeOut(clamp01(t / ms)));
    const phase = this.phase;
    switch (phase) {
      case 'hidden':
        return { phase, standoff: STRIKE_STANDOFF.aim, opacity: 0, ringOpacity: 0 };
      case 'aiming': {
        const k = ease(T.aimMs);
        return {
          phase,
          standoff: lerp(this.fromStandoff, STRIKE_STANDOFF.aim, k),
          opacity: lerp(this.fromOpacity, AIM_OPACITY, k),
          ringOpacity: lerp(this.fromRing, 1, k),
        };
      }
      case 'pressed': {
        const k = ease(T.windUpMs);
        return {
          phase,
          standoff: lerp(this.fromStandoff, STRIKE_STANDOFF.windUp, k),
          opacity: lerp(this.fromOpacity, 1, k),
          ringOpacity: lerp(this.fromRing, 1, k),
        };
      }
      case 'striking': {
        // Accelerating: slow off the mark, fastest at contact.
        const k = easeIn(clamp01(t / T.thrustMs));
        return {
          phase,
          standoff: lerp(this.fromStandoff, 0, k),
          opacity: 1,
          ringOpacity: lerp(this.fromRing, 0, clamp01(t / T.thrustMs)),
        };
      }
      case 'pushing': {
        if (this.reducedMotion) return { phase, standoff: 0, opacity: 1, ringOpacity: 0 };
        // On the surface first, then an eased push (slow start, slow end).
        const u = clamp01((t - T.contactHoldMs) / T.pushMs);
        const k = u * u * (3 - 2 * u);
        return { phase, standoff: -this.depth * k, opacity: 1, ringOpacity: 0 };
      }
      case 'retracting': {
        if (this.reducedMotion) {
          return { phase, standoff: 0, opacity: 1 - clamp01(t / T.fadeMs), ringOpacity: 0 };
        }
        const k = clamp01(t / T.retractMs);
        return {
          phase,
          standoff: lerp(this.fromStandoff, STRIKE_STANDOFF.retract, easeOut(k)),
          opacity: 1 - easeIn(k),
          ringOpacity: 0,
        };
      }
      case 'fading': {
        const k = this.reducedMotion ? 1 : clamp01(t / T.fadeMs);
        return {
          phase,
          standoff: this.fromStandoff,
          opacity: lerp(this.fromOpacity, 0, k),
          ringOpacity: lerp(this.fromRing, 0, k),
        };
      }
    }
  }

  /** Fires the contact (the poke) on the frame at `now`. */
  private contact(now: number): void {
    const fire = this.onContact;
    this.onContact = undefined;
    if (!fire) return;
    this.contacts++;
    this.lastThrustMs = now - this.releasedAt;
    try {
      fire();
    } catch (error) {
      // From a display frame now, not a pointer handler: report it without losing the frame.
      console.error('StickPhysics: the poke failed', error);
    }
  }

  /** Enters `phase` at `now`, easing from where the current phase is at `now`. */
  private enter(phase: StrikePhase, now: number): void {
    const f = this.compute(now);
    this.enterAt(phase, now, f.standoff, f.opacity, f.ringOpacity);
  }

  private enterAt(phase: StrikePhase, at: number, standoff: number, opacity: number, ring: number) {
    this.phase = phase;
    this.t0 = at;
    this.fromStandoff = standoff;
    this.fromOpacity = opacity;
    this.fromRing = ring;
  }
}
