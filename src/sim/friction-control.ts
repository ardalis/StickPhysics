/**
 * Stick friction as an explosion trigger (#15, story #4): one global coefficient for every stick,
 * with per-stick overrides, applied to the live Jolt bodies.
 *
 * The value is the stick's Jolt coefficient, which `mapStickToSim` sets to the definition's
 * static μ. Jolt combines a pair as √(μ₁μ₂) every time it builds the contact constraints, so a
 * new value applies from the next step on. Two sticks with the same μ meet at that μ. The trigger
 * is the friction **between sticks**: `DemoScene` re-solves the ground's coefficient for the
 * global value ({@link StickFriction.onChange}), so a stick–ground pair keeps the surface's value.
 * (Lowering the ground pair too let a released stick slide ~3.6 m, off the old 2 m slab, #83.) A stick
 * with an override meets the ground at √(μ_ground·μ_override).
 *
 * Friction is a user setting, like gravity. Jolt snapshots do not hold it, so a Reset keeps the
 * values set here. Resetting a bomb with its friction lowered sets it off again, which replays
 * the explosion.
 *
 * Headless; μ is unitless.
 */
import type { SegmentedStick } from './stick-body';

/** Highest coefficient the controls accept (the stick definition's limit). */
export const MAX_STICK_FRICTION = 2;

/** A stick the control drives: the scene's name for it and the stick. */
export interface FrictionStick {
  readonly name: string;
  readonly stick: SegmentedStick;
}

export class StickFriction {
  private globalValue: number | undefined;
  private readonly overrides = new Map<string, number>();
  private readonly byName: ReadonlyMap<string, FrictionStick>;
  private readonly changeListeners = new Set<() => void>();

  constructor(sticks: readonly FrictionStick[]) {
    const byName = new Map<string, FrictionStick>();
    for (const s of sticks) {
      if (byName.has(s.name)) throw new RangeError(`StickFriction: duplicate stick ${s.name}`);
      byName.set(s.name, s);
    }
    this.byName = byName;
  }

  /** The sticks' names, in the order given. */
  get names(): readonly string[] {
    return [...this.byName.keys()];
  }

  /** The global coefficient, or undefined while every stick keeps its definition's μ. */
  get global(): number | undefined {
    return this.globalValue;
  }

  /** Sets (or, with undefined, clears) the global coefficient and applies it. */
  setGlobal(value: number | undefined): void {
    if (value !== undefined) validFriction(value);
    this.globalValue = value;
    this.apply();
  }

  /** Calls `listener` after every change of the global value or an override. */
  onChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  /** A stick's override, if it has one. */
  override(name: string): number | undefined {
    return this.overrides.get(name);
  }

  /** Sets (or, with undefined, clears) one stick's override and applies it. */
  setOverride(name: string, value: number | undefined): void {
    const entry = this.entry(name);
    if (value === undefined) this.overrides.delete(name);
    else this.overrides.set(name, validFriction(value));
    applyTo(entry.stick, this.effective(name));
    this.changed();
  }

  /** The stick's own coefficient: its definition's static μ. */
  base(name: string): number {
    return this.entry(name).stick.params.friction;
  }

  /** The coefficient the stick has now: its override, else the global value, else its own. */
  effective(name: string): number {
    return this.overrides.get(name) ?? this.globalValue ?? this.base(name);
  }

  /**
   * Copies another control's settings: the global value, and each override whose stick also
   * exists here (a rebuilt scene keeps the user's settings). Applies them.
   */
  copyFrom(other: { readonly global: number | undefined; overrideEntries(): [string, number][] }) {
    this.globalValue = other.global;
    this.overrides.clear();
    for (const [name, value] of other.overrideEntries()) {
      if (this.byName.has(name)) this.overrides.set(name, value);
    }
    this.apply();
  }

  /** Every override, as [name, μ] pairs. */
  overrideEntries(): [string, number][] {
    return [...this.overrides.entries()];
  }

  /** Writes every stick's effective coefficient to its segments. */
  apply(): void {
    for (const { name, stick } of this.byName.values()) applyTo(stick, this.effective(name));
    this.changed();
  }

  private changed(): void {
    for (const listener of this.changeListeners) listener();
  }

  private entry(name: string): FrictionStick {
    const entry = this.byName.get(name);
    if (!entry) throw new RangeError(`StickFriction: no stick named ${name}`);
    return entry;
  }
}

function applyTo(stick: SegmentedStick, value: number): void {
  if (stick.isRemoved) return;
  for (const segment of stick.segments) {
    if (segment.friction !== value) segment.friction = value;
  }
}

function validFriction(value: number): number {
  if (!(value >= 0 && value <= MAX_STICK_FRICTION)) {
    throw new RangeError(`friction must be between 0 and ${MAX_STICK_FRICTION}, got ${value}`);
  }
  return value;
}
