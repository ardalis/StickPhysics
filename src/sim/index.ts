/**
 * Headless simulation module, built on Jolt Physics (ADR 001, `docs/adr/`).
 *
 * Rules for everything under `src/sim/` (enforced by ESLint and tsconfig.sim.json where possible):
 * - No DOM and no Three.js: Vitest runs this code in a plain Node environment.
 * - Fixed physics timestep, independent of frame rate; tests step the world deterministically.
 * - Internal units are 1 cm, kg, s. Real-world units (mm, kg/m³, GPa, N) are converted at the
 *   stick-definition/UI boundary through `units.ts`, the only conversion module.
 * - Every Jolt temporary is destroyed or reused (`jolt-memory.ts`), and every world disposed.
 *
 * Usage: `await loadJolt()` once, then `new PhysicsWorld()`, `world.step()` per fixed frame.
 */
export { loadJolt, getJolt, type JoltModule, type LoadJoltOptions } from './jolt';
export { withTemps, readVec3, readQuat, type Temps } from './jolt-memory';
export { vec3, IDENTITY_QUAT, type Vec3, type Quat } from './math';
export * from './units';
export * from './stick-definition';
export * from './stick-mapping';
export {
  PhysicsWorld,
  SimBody,
  WorldSnapshot,
  SimConstraint,
  applyBodyDefaults,
  MAX_CHAIN_LINKS,
  FRAME_DT,
  SUBSTEPS,
  OBJECT_LAYER_STATIC,
  OBJECT_LAYER_MOVING,
  DEFAULT_PHYSICS_SETTINGS,
  BODY_DEFAULTS,
  type WorldOptions,
  type PhysicsSettings,
  type BoxSpec,
  type MotionKind,
} from './world';
export {
  FixedStepLoop,
  DEFAULT_MAX_STEPS_PER_TICK,
  DEFAULT_MAX_TICK_SECONDS,
  type FixedStepLoopOptions,
  type TickResult,
} from './loop';
export {
  SURFACES,
  DEFAULT_SURFACE,
  GROUND_HALF_SIZE,
  OUT_OF_WORLD_HEIGHT,
  addGround,
  isInWorld,
  combinedFriction,
  groundFrictionFor,
  isSurfaceId,
  type SurfaceId,
  type SurfacePreset,
} from './ground';
export { kineticEnergy, totalKineticEnergy, type ElasticEnergySource } from './energy';
export { ContactCounter } from './contacts';
export {
  readContacts,
  summarizeFriction,
  holdingFriction,
  NEAR_SLIP_UTILIZATION,
  LOAD_BEARING_SHARE,
  loadBearingForce,
  type ContactReading,
  type FrictionSummary,
} from './contact-forces';
export {
  EquilibriumDetector,
  peakPointSpeed,
  DEFAULT_REST_SPEED,
  DEFAULT_SETTLE_TIME,
  type EquilibriumOptions,
  type EquilibriumState,
} from './equilibrium';
export { PoseChangeTracker, DEFAULT_POSE_TOLERANCE, type PoseChangeOptions } from './pose-change';
export { MODULUS_OF_RUPTURE_PA, bendAngle, twistAngle, stressRatioPerRadian } from './tension';
export {
  BASKET_WEAVE,
  WEAVE_PHYSICS_SETTINGS,
  basketWeave,
  buildWeave,
  planWeave,
  heightAt,
  slopeAt,
  headingRotation,
  DEFAULT_WEAVE_CLEARANCE,
  PROFILE_DEGREE,
  weaveDesignFromDescription,
  type BuildWeaveOptions,
  type Weave,
  type WeaveCrossing,
  type WeaveCrossingSpec,
  type WeaveDesign,
  type WeavePlan,
  type WeaveProfile,
  type WeaveStickSize,
  type WeaveStickSpec,
} from './weave';
export {
  SimController,
  MIN_TIME_SCALE,
  MAX_TIME_SCALE,
  clampTimeScale,
  type SimControllerOptions,
  type SimStats,
  type StabilityReport,
  type ResetTarget,
} from './sim-controller';
export * from './press-layout';
export {
  DemoScene,
  DEMO_STICK,
  type DemoSceneOptions,
  type SceneBody,
  type SceneStick,
} from './demo-scene';
export {
  SegmentedStick,
  createStick,
  jointAnglesFromRotations,
  twistAnglesFromRotations,
  type CreateStickOptions,
  type SegmentPose,
  type StickPlacement,
} from './stick-body';
export {
  PressPoints,
  estimatePressForces,
  rampFraction,
  PRESS_POINT_HALF_LENGTH,
  DEFAULT_PRESS_RAMP_TIME,
  type PressPointSpec,
  type PressPointState,
  type PressSide,
} from './press-points';
export {
  SCENE_PRESETS,
  DEFAULT_PRESET,
  WOVEN_PRESETS,
  isScenePreset,
  isWovenPreset,
  type ScenePreset,
  type WovenPreset,
} from './scene-presets';
export { basketWeaveDescription } from './woven-scenes';
export { StickFriction, MAX_STICK_FRICTION, type FrictionStick } from './friction-control';
export { pokeStick, type PokeResult } from './poke';
export { ExplosionDetector, DEFAULT_EXPLOSION_OPTIONS, type ExplosionOptions } from './explosion';
export {
  WeaveLoader,
  WEAVE_TENSION_SECONDS,
  WEAVE_LOAD_MAX_SECONDS,
  type WeavePhase,
  type WeaveLoaderState,
  type WeaveLoaderOptions,
} from './weave-loader';
export * from './scene-description';
export * from './scene-file';
export { History, DEFAULT_HISTORY_DEPTH } from './scene-history';
export {
  BEND_RAMP_SECONDS,
  MAX_SETTLE_SECONDS,
  MIN_SETTLE_SECONDS,
  SceneSettler,
  settleUntilEquilibrium,
  type BuildPhase,
  type SettleOptions,
  type SettleOutcome,
  type SettlerState,
  type SettlerWeave,
} from './scene-settler';
