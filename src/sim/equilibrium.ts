/**
 * Equilibrium detection (#13): a structure has settled once every dynamic body has stayed slower
 * than a threshold for a hold time.
 *
 * The measure is each body's **peak point speed**, |v| + |ω|·r with r the body's bounding radius
 * about its centre of mass: an upper bound on how fast any point of it moves. A speed, rather than
 * the total kinetic energy, so one threshold works whatever the number and weight of the sticks
 * (the energy of a settled 1.5 g stick and of a 40-stick bomb differ by orders of magnitude). The
 * kinetic energy is reported alongside for the overlay.
 *
 * The default threshold sits well above the resting jitter floor measured in #9: a segmented
 * stick lying on the ground at the settling damping ratio (ζ = 0.5) keeps a bounded jitter of
 * about 4 µm at ~6e-4 cm/s, and that must still count as settled.
 *
 * Bodies that fell off the ground and **left the world** (below `OUT_OF_WORLD_HEIGHT`, #83) are
 * ignored, like static ones: they fall forever and would otherwise keep a scene from settling.
 *
 * Headless; sim units (cm, s). Call {@link EquilibriumDetector.update} once per fixed frame (or
 * at any steady rate: settling is judged on the samples it sees).
 */
import { totalKineticEnergy } from './energy';
import { isInWorld } from './ground';
import { readVec3 } from './jolt-memory';
import type { SimBody } from './world';

/**
 * Default speed below which a body counts as at rest, cm/s (0.5 mm/s): ~80× the 6e-4 cm/s jitter
 * floor, and slow enough that a structure moving at it would creep only 2.5 mm in 5 s.
 */
export const DEFAULT_REST_SPEED = 0.05;
/** Default time every body must stay below the threshold, s. */
export const DEFAULT_SETTLE_TIME = 0.5;

export interface EquilibriumOptions {
  /** cm/s. Default {@link DEFAULT_REST_SPEED}. */
  readonly restSpeed?: number;
  /** s. Default {@link DEFAULT_SETTLE_TIME}. */
  readonly settleTime?: number;
}

/** What {@link EquilibriumDetector.update} found. */
export interface EquilibriumState {
  /** Every body has stayed below the rest speed for the settle time. */
  readonly settled: boolean;
  /** How long every body has been below the rest speed, s (0 while something moves). */
  readonly restingFor: number;
  /** The fastest body's peak point speed in the last sample, cm/s. */
  readonly maxSpeed: number;
  /** The body that was fastest in the last sample (undefined if there are none). */
  readonly fastest: SimBody | undefined;
  /** Total kinetic energy of the watched bodies in the last sample, sim energy units. */
  readonly kineticEnergy: number;
}

export class EquilibriumDetector {
  readonly restSpeed: number;
  readonly settleTime: number;
  private restingSince: number | undefined;
  private last: EquilibriumState = {
    settled: false,
    restingFor: 0,
    maxSpeed: 0,
    fastest: undefined,
    kineticEnergy: 0,
  };
  private readonly radii = new WeakMap<SimBody, number>();
  private readonly moving = new Set<SimBody>();

  /**
   * Watches `bodies` (a list, or a function returning the current list); static and kinematic
   * bodies, and bodies that left the world (`isInWorld`), are ignored.
   */
  constructor(
    private readonly bodies: readonly SimBody[] | (() => readonly SimBody[]),
    options: EquilibriumOptions = {},
  ) {
    this.restSpeed = options.restSpeed ?? DEFAULT_REST_SPEED;
    this.settleTime = options.settleTime ?? DEFAULT_SETTLE_TIME;
    if (!(this.restSpeed > 0) || !Number.isFinite(this.restSpeed)) {
      throw new RangeError(`restSpeed must be a positive number, got ${this.restSpeed}`);
    }
    if (!(this.settleTime >= 0) || !Number.isFinite(this.settleTime)) {
      throw new RangeError(`settleTime must be a finite number ≥ 0, got ${this.settleTime}`);
    }
  }

  /** The last {@link update}'s result. */
  get state(): EquilibriumState {
    return this.last;
  }

  get settled(): boolean {
    return this.last.settled;
  }

  /** Samples the bodies at sim time `time` (s) and returns the new state. */
  update(time: number): EquilibriumState {
    const bodies = (typeof this.bodies === 'function' ? this.bodies() : this.bodies).filter(
      (b) => !b.isRemoved && b.jolt.IsDynamic() && isInWorld(b),
    );
    let maxSpeed = 0;
    let fastest: SimBody | undefined;
    this.moving.clear();
    for (const body of bodies) {
      const speed = peakPointSpeed(body, this.radius(body));
      if (speed > this.restSpeed) this.moving.add(body);
      if (speed > maxSpeed || fastest === undefined) {
        maxSpeed = speed;
        fastest = body;
      }
    }
    if (maxSpeed > this.restSpeed || bodies.length === 0) {
      this.restingSince = undefined;
    } else if (this.restingSince === undefined || time < this.restingSince) {
      this.restingSince = time;
    }
    const restingFor = this.restingSince === undefined ? 0 : time - this.restingSince;
    this.last = {
      settled: this.restingSince !== undefined && restingFor >= this.settleTime,
      restingFor,
      maxSpeed,
      fastest,
      kineticEnergy: totalKineticEnergy(bodies),
    };
    return this.last;
  }

  /** Whether `body` was faster than the rest speed in the last {@link update}. */
  isMoving(body: SimBody): boolean {
    return this.moving.has(body);
  }

  /** Forgets the rest so far (e.g. after a reset or a poke): settling starts again. */
  reset(): void {
    this.restingSince = undefined;
    this.moving.clear();
    this.last = { ...this.last, settled: false, restingFor: 0 };
  }

  private radius(body: SimBody): number {
    let r = this.radii.get(body);
    if (r === undefined) {
      r = boundingRadius(body);
      this.radii.set(body, r);
    }
    return r;
  }
}

/** |v| + |ω|·r, cm/s: no point of a body of radius `r` (about its centre of mass) moves faster. */
export function peakPointSpeed(body: SimBody, radius: number): number {
  const v = body.linearVelocity();
  const w = body.angularVelocity();
  return Math.hypot(v.x, v.y, v.z) + Math.hypot(w.x, w.y, w.z) * radius;
}

/** Largest distance from the centre of mass to a corner of the body's local bounding box, cm. */
export function boundingRadius(body: SimBody): number {
  const shape = body.jolt.GetShape();
  const bounds = shape.GetLocalBounds();
  const com = readVec3(shape.GetCenterOfMass());
  const min = readVec3(bounds.mMin);
  const max = readVec3(bounds.mMax);
  const dx = Math.max(Math.abs(min.x - com.x), Math.abs(max.x - com.x));
  const dy = Math.max(Math.abs(min.y - com.y), Math.abs(max.y - com.y));
  const dz = Math.max(Math.abs(min.z - com.z), Math.abs(max.z - com.z));
  return Math.hypot(dx, dy, dz);
}
