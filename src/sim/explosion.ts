/**
 * Explosion detection (#15, story #4): notices the moment a loaded bomb lets go, so the app can
 * switch to slow motion.
 *
 * While the scene is quiet (kinetic energy at or below {@link ExplosionOptions.quietEnergy}), the
 * detector records the elastic energy stored in the sticks, E₀, and arms itself if E₀ is a
 * bomb's worth ({@link ExplosionOptions.minStored}). An armed detector fires once both
 * - the kinetic energy has spiked to {@link ExplosionOptions.spikeFraction} of E₀, and
 * - the stored energy has fallen {@link ExplosionOptions.releaseFraction} below E₀.
 * The second condition keeps loading a bomb, and a poke that does not set it off, from
 * counting. After firing it waits for the scene to be quiet again.
 *
 * Headless, plain numbers in sim energy units (see `units.ts`): feed it
 * `totalKineticEnergy(world.allBodies().filter(isInWorld))` (bodies still in the world, #83) and
 * the sticks' summed `elasticEnergy()` once per display frame (or per fixed frame).
 */
import { energyToSim } from './units';

export interface ExplosionOptions {
  /** Kinetic energy at or below which the scene counts as quiet. Default 1 µJ. */
  readonly quietEnergy?: number;
  /** Least stored energy that counts as a loaded bomb. Default 5 mJ (the weave stores ≈ 118). */
  readonly minStored?: number;
  /** Kinetic energy that counts as a spike, as a share of the stored energy. Default 1%. */
  readonly spikeFraction?: number;
  /** Share of the stored energy that must be released. Default 10%. */
  readonly releaseFraction?: number;
}

export const DEFAULT_EXPLOSION_OPTIONS: Required<ExplosionOptions> = Object.freeze({
  quietEnergy: energyToSim(1e-6),
  minStored: energyToSim(0.005),
  spikeFraction: 0.01,
  releaseFraction: 0.1,
});

export class ExplosionDetector {
  private readonly options: Required<ExplosionOptions>;
  private stored: number | undefined;
  private fired = 0;

  constructor(options: ExplosionOptions = {}) {
    this.options = { ...DEFAULT_EXPLOSION_OPTIONS, ...options };
    const { quietEnergy, minStored, spikeFraction, releaseFraction } = this.options;
    for (const [name, value] of Object.entries({ quietEnergy, minStored })) {
      if (!(value >= 0) || !Number.isFinite(value)) {
        throw new RangeError(`${name} must be a finite number ≥ 0, got ${value}`);
      }
    }
    for (const [name, value] of Object.entries({ spikeFraction, releaseFraction })) {
      if (!(value > 0 && value < 1)) {
        throw new RangeError(`${name} must be between 0 and 1, got ${value}`);
      }
    }
  }

  /** Whether a loaded bomb is waiting to go off. */
  get armed(): boolean {
    return this.stored !== undefined;
  }

  /** The stored energy recorded while the scene was last quiet, if armed. */
  get storedEnergy(): number | undefined {
    return this.stored;
  }

  /** How many explosions it has seen since it was made or {@link reset}. */
  get explosions(): number {
    return this.fired;
  }

  /** Takes one sample. Returns true on the sample where an explosion is detected. */
  update(kineticEnergy: number, elasticEnergy: number): boolean {
    const { quietEnergy, minStored, spikeFraction, releaseFraction } = this.options;
    if (kineticEnergy <= quietEnergy) {
      this.stored = elasticEnergy >= minStored ? elasticEnergy : undefined;
      return false;
    }
    const stored = this.stored;
    if (stored === undefined) return false;
    if (kineticEnergy < spikeFraction * stored) return false;
    if (elasticEnergy > (1 - releaseFraction) * stored) return false;
    this.stored = undefined; // wait for quiet before arming again
    this.fired++;
    return true;
  }

  /** Forgets the recorded energy (e.g. after a reset); it arms again once the scene is quiet. */
  reset(): void {
    this.stored = undefined;
  }
}
