/**
 * Headless simulation module (the seam for the physics engine).
 *
 * The physics library and the internal unit scale are chosen in spike #5 and recorded in
 * `docs/adr/`. Until then this module is intentionally empty.
 *
 * Rules for everything under `src/sim/` (enforced by ESLint where possible):
 * - No DOM and no Three.js: Vitest runs this code in a plain Node environment.
 * - Fixed physics timestep, independent of frame rate; tests step the world deterministically.
 * - Real-world units (mm, kg/m³, GPa, N) are converted at the stick-definition/UI boundary;
 *   the simulation uses one documented internal unit scale.
 */
export {};
