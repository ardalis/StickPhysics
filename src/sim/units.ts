/**
 * The one place that converts between SI and the simulation's internal units (ADR 001 §3).
 *
 * Internal scale: **1 length unit = 1 cm, mass in kg, time in s.** Derived units:
 *
 * | Quantity                          | Sim unit         | 1 sim unit in SI |
 * | --------------------------------- | ---------------- | ---------------- |
 * | length                            | cm               | 0.01 m           |
 * | velocity                          | cm/s             | 0.01 m/s         |
 * | acceleration                      | cm/s²            | 0.01 m/s²        |
 * | mass                              | kg               | 1 kg             |
 * | time                              | s                | 1 s              |
 * | force                             | kg·cm/s²         | 0.01 N           |
 * | impulse (momentum)                | kg·cm/s          | 0.01 N·s         |
 * | torque, energy, angular stiffness | kg·cm²/s²        | 1e-4 N·m (J)     |
 * | angular damping                   | kg·cm²/s         | 1e-4 N·m·s       |
 * | linear stiffness                  | kg/s² (= N/m)    | 1 N/m            |
 * | density                           | kg/cm³           | 1e6 kg/m³        |
 * | moment of inertia                 | kg·cm²           | 1e-4 kg·m²       |
 *
 * Real-world inputs (mm, kg/m³, GPa) live in the stick definition and UI. Convert those to SI
 * there, then use these functions; for example, compute a joint stiffness k = EI/ℓ in N·m/rad
 * and convert it with {@link angularStiffnessToSim}. Angles (rad) are unitless and unchanged.
 */

/** Sim length units per metre. */
export const LENGTH_SCALE = 100;
/** Sim mass units per kilogram. */
export const MASS_SCALE = 1;
/** Sim time units per second. */
export const TIME_SCALE = 1;

const FORCE_SCALE = (MASS_SCALE * LENGTH_SCALE) / TIME_SCALE ** 2;
const ENERGY_SCALE = (MASS_SCALE * LENGTH_SCALE ** 2) / TIME_SCALE ** 2;
const LINEAR_STIFFNESS_SCALE = MASS_SCALE / TIME_SCALE ** 2;
const DENSITY_SCALE = MASS_SCALE / LENGTH_SCALE ** 3;
const INERTIA_SCALE = MASS_SCALE * LENGTH_SCALE ** 2;
const VELOCITY_SCALE = LENGTH_SCALE / TIME_SCALE;
const ACCELERATION_SCALE = LENGTH_SCALE / TIME_SCALE ** 2;

/** Standard gravity, m/s². */
export const STANDARD_GRAVITY_SI = 9.81;

/** Gravity at the Moon's surface, m/s² (#190). */
export const MOON_GRAVITY_SI = 1.62;

export const lengthToSim = (metres: number): number => metres * LENGTH_SCALE;
export const lengthFromSim = (sim: number): number => sim / LENGTH_SCALE;

export const velocityToSim = (metresPerSecond: number): number => metresPerSecond * VELOCITY_SCALE;
export const velocityFromSim = (sim: number): number => sim / VELOCITY_SCALE;

export const accelerationToSim = (metresPerSecondSq: number): number =>
  metresPerSecondSq * ACCELERATION_SCALE;
export const accelerationFromSim = (sim: number): number => sim / ACCELERATION_SCALE;

export const massToSim = (kilograms: number): number => kilograms * MASS_SCALE;
export const massFromSim = (sim: number): number => sim / MASS_SCALE;

export const timeToSim = (seconds: number): number => seconds * TIME_SCALE;
export const timeFromSim = (sim: number): number => sim / TIME_SCALE;

export const forceToSim = (newtons: number): number => newtons * FORCE_SCALE;
export const forceFromSim = (sim: number): number => sim / FORCE_SCALE;

/** Impulse (momentum), N·s → sim (kg·cm/s). */
export const impulseToSim = (newtonSeconds: number): number =>
  newtonSeconds * FORCE_SCALE * TIME_SCALE;
export const impulseFromSim = (sim: number): number => sim / (FORCE_SCALE * TIME_SCALE);

/** Torque, N·m → sim. */
export const torqueToSim = (newtonMetres: number): number => newtonMetres * ENERGY_SCALE;
export const torqueFromSim = (sim: number): number => sim / ENERGY_SCALE;

/** Energy, J → sim (same unit as torque). */
export const energyToSim = (joules: number): number => joules * ENERGY_SCALE;
export const energyFromSim = (sim: number): number => sim / ENERGY_SCALE;

/** Angular (bending) stiffness, N·m/rad → sim (same unit as torque). */
export const angularStiffnessToSim = (newtonMetresPerRadian: number): number =>
  newtonMetresPerRadian * ENERGY_SCALE;
export const angularStiffnessFromSim = (sim: number): number => sim / ENERGY_SCALE;

/** Angular (bending) damping, N·m·s/rad → sim (kg·cm²/s). */
export const angularDampingToSim = (newtonMetreSecondsPerRadian: number): number =>
  newtonMetreSecondsPerRadian * ENERGY_SCALE * TIME_SCALE;
export const angularDampingFromSim = (sim: number): number => sim / (ENERGY_SCALE * TIME_SCALE);

/** Linear spring stiffness, N/m → sim. */
export const linearStiffnessToSim = (newtonsPerMetre: number): number =>
  newtonsPerMetre * LINEAR_STIFFNESS_SCALE;
export const linearStiffnessFromSim = (sim: number): number => sim / LINEAR_STIFFNESS_SCALE;

/** Density, kg/m³ → sim (kg/cm³). */
export const densityToSim = (kilogramsPerCubicMetre: number): number =>
  kilogramsPerCubicMetre * DENSITY_SCALE;
export const densityFromSim = (sim: number): number => sim / DENSITY_SCALE;

/** Moment of inertia, kg·m² → sim (kg·cm²). */
export const inertiaToSim = (kilogramMetresSq: number): number => kilogramMetresSq * INERTIA_SCALE;
export const inertiaFromSim = (sim: number): number => sim / INERTIA_SCALE;

/** Standard gravity in sim units (981 cm/s²). */
export const GRAVITY_SIM = accelerationToSim(STANDARD_GRAVITY_SI);
