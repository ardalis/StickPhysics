/**
 * A headless Jolt physics world with the settings and fixed-substep loop from ADR 001 §4.
 *
 * All values are in sim units (1 cm, kg, s; see `units.ts`). The world owns its Jolt objects:
 * call {@link PhysicsWorld.dispose} when done, or the WASM memory leaks.
 *
 * Seams for later issues:
 * - The segmented stick (`stick-body.ts`, #9) builds its own `BodyCreationSettings` (inertia
 *   override, collision group from {@link PhysicsWorld.chainGroupFilter}), runs
 *   {@link applyBodyDefaults} on them, calls {@link PhysicsWorld.addBodyFromSettings}, and adds its
 *   hinges with {@link PhysicsWorld.addConstraint} (never `system.AddConstraint`) so the world can
 *   remove them before their bodies and saved snapshots know the world changed (see
 *   {@link WorldSnapshot}).
 * - #7 (physics loop) calls {@link PhysicsWorld.step} once per fixed frame and renders from
 *   {@link SimBody} reads. Per-substep forces go in {@link PhysicsWorld.onBeforeSubstep}, since Jolt
 *   clears applied forces after every `Step`.
 */
import { getJolt, type JoltModule } from './jolt';
import { readQuat, readVec3, withTemps } from './jolt-memory';
import { IDENTITY_QUAT, toUnitQuat, vec3, type Quat, type Vec3 } from './math';
import { GRAVITY_SIM, velocityToSim } from './units';

type JoltInterface = InstanceType<JoltModule['JoltInterface']>;
type JoltPhysicsSystem = InstanceType<JoltModule['PhysicsSystem']>;
type JoltBodyInterface = InstanceType<JoltModule['BodyInterface']>;
type JoltBody = InstanceType<JoltModule['Body']>;
type JoltBodyID = InstanceType<JoltModule['BodyID']>;
type JoltBodyCreationSettings = InstanceType<JoltModule['BodyCreationSettings']>;
type JoltStateRecorder = InstanceType<JoltModule['StateRecorderImpl']>;
type JoltConstraint = InstanceType<JoltModule['Constraint']>;
type JoltGroupFilterTable = InstanceType<JoltModule['GroupFilterTable']>;

/**
 * Subgroups in {@link PhysicsWorld.chainGroupFilter}: a chain (e.g. a segmented stick) may have
 * at most this many links. Matches `MAX_SEGMENT_COUNT` in `stick-mapping.ts`.
 */
export const MAX_CHAIN_LINKS = 64;

/** Fixed frame length, s. */
export const FRAME_DT = 1 / 240;
/** Substeps per frame; each one is a separate `JoltInterface.Step(FRAME_DT / SUBSTEPS, 1)`. */
export const SUBSTEPS = 16;

/**
 * Jolt skips a body's rotation step when |ω|·h ≤ 1e-6 rad (`Body::AddRotationStep`), while its
 * linear velocity still integrates. At 3840 Hz that drops every spin under 3.84 mrad/s, which is
 * how fast a resting stick's segments turn relative to each other: their joints then open a
 * little every substep, the position solve closes them, and long sticks never come to rest
 * (#34). {@link PhysicsWorld.step} applies the skipped rotation itself. (Jolt's position solve
 * drops rotation corrections under 1e-6 rad the same way; that one is left alone.)
 */
export const JOLT_MIN_ROTATION_STEP = 1e-6;

/** Object layer for static bodies (they never collide with each other). */
export const OBJECT_LAYER_STATIC = 0;
/** Object layer for dynamic and kinematic bodies. */
export const OBJECT_LAYER_MOVING = 1;

/** Jolt physics settings that differ from its defaults (ADR 001 §4). Lengths in cm. */
export interface PhysicsSettings {
  readonly numVelocitySteps: number;
  readonly numPositionSteps: number;
  /** Fraction of the penetration each position step corrects (Jolt's `mBaumgarte`, default 0.2). */
  readonly baumgarte: number;
  readonly penetrationSlop: number;
  readonly speculativeContactDistance: number;
  readonly linearCastThreshold: number;
  readonly manifoldTolerance: number;
  readonly maxPenetrationDistance: number;
  /** Contacts approaching slower than this (cm/s) do not bounce; see the default's comment. */
  readonly minVelocityForRestitution: number;
  /**
   * Whether bodies may fall asleep (Jolt's `mAllowSleeping`, global and per body; #133, ADR 008).
   * A sleeping body is not stepped until something wakes it: see {@link PhysicsWorld.wakeAll}.
   */
  readonly allowSleeping: boolean;
  /**
   * cm/s. A body (and its whole island) falls asleep once every point of it has stayed within
   * `pointVelocitySleepThreshold · timeBeforeSleep` of where it was for `timeBeforeSleep`
   * (Jolt's `mPointVelocitySleepThreshold`, which Jolt reads in m/s: its 0.03 would be 0.03 cm/s
   * here). See the default's comment.
   */
  readonly pointVelocitySleepThreshold: number;
  /** s. Jolt's `mTimeBeforeSleep` (a time, so the same in every unit system). */
  readonly timeBeforeSleep: number;
}

export const DEFAULT_PHYSICS_SETTINGS: PhysicsSettings = Object.freeze({
  numVelocitySteps: 20, // Jolt default 10; 20 brings release energy to ~100% of stored
  numPositionSteps: 2,
  // Jolt's default, set explicitly. A world with a weave uses 0.05 (`WEAVE_PHYSICS_SETTINGS`,
  // `buildWeave`, #84); every other scene was validated at this value.
  baumgarte: 0.2,
  penetrationSlop: 0.01, // 0.1 mm
  speculativeContactDistance: 0.1, // 1 mm
  linearCastThreshold: 0.1,
  manifoldTolerance: 0.001,
  maxPenetrationDistance: 0.2,
  // Jolt's default is 1 unit/s, meant as 1 m/s; here it is 1 cm/s, and that is the value we want
  // (#63). At 100 cm/s every drop under ~5 cm would land dead, while a real birch stick (e ≈ 0.3)
  // dropped 2 cm bounces ~1.8 mm. 1 cm/s is above the approach speed gravity gives a resting
  // contact in one substep (g·dt ≈ 0.26 cm/s at 3840 Hz, 0.51 at 1920 Hz), so resting contacts do
  // not bounce, and the bounces it drops are invisible (rebound ≤ e²v²/2g ≈ 0.5 µm).
  // Other length/velocity defaults reviewed in #63 and left alone: mBodyPairCacheMaxDeltaPositionSq
  // and mContactPointPreserveLambdaMaxDistSq read as 100× smaller lengths, which is only stricter
  // caching; mPointVelocitySleepThreshold (0.03 m/s → 0.03 cm/s) is set below in cm/s
  // (`pointVelocitySleepThreshold`, ADR 008).
  minVelocityForRestitution: 1, // cm/s
  allowSleeping: false,
  // 0.1 mm/s: 16× a resting stick's jitter (6e-4 cm/s, `equilibrium.ts`) and a fifth of the
  // 0.05 cm/s rest speed the hold tests judge creep by, so a creeping weave stays awake (ADR 008).
  pointVelocitySleepThreshold: velocityToSim(1e-4),
  timeBeforeSleep: 0.5, // s, Jolt's default
});

/**
 * Per-body settings that differ from Jolt's defaults (ADR 001 §4). Jolt's defaults (500 cm/s,
 * 47 rad/s) clip a released stick, and its 0.05/s damping would drain stored energy.
 */
export const BODY_DEFAULTS = Object.freeze({
  maxLinearVelocity: 1e4, // cm/s
  maxAngularVelocity: 1e4, // rad/s
  linearDamping: 0,
  angularDamping: 0,
  // What `applyBodyDefaults` sets; `PhysicsWorld.addBodyFromSettings` then applies the world's
  // `PhysicsSettings.allowSleeping` (off, ADR 008) instead.
  allowSleeping: false,
});

export interface WorldOptions {
  /** Gravity in sim units; defaults to 981 cm/s² down the -y axis. */
  readonly gravity?: Vec3;
  /** Fixed frame length, s; defaults to {@link FRAME_DT}. */
  readonly frameDt?: number;
  /** Substeps per frame; defaults to {@link SUBSTEPS}. */
  readonly substeps?: number;
  /** Overrides for {@link DEFAULT_PHYSICS_SETTINGS}, e.g. for experiments. */
  readonly physicsSettings?: Partial<PhysicsSettings>;
}

export type MotionKind = 'static' | 'kinematic' | 'dynamic';

interface BoxSpecBase {
  readonly halfExtents: Vec3;
  readonly position: Vec3;
  /** A unit quaternion (see `toUnitQuat`; a non-unit one throws). */
  readonly rotation?: Quat;
  /** Names the body in errors, e.g. {@link NonFiniteBodyStateError}. */
  readonly label?: string;
  /** Jolt combines two bodies' friction as √(μ₁μ₂). Defaults to Jolt's 0.2. */
  readonly friction?: number;
  readonly restitution?: number;
  /** Defaults to 10% of the smallest half extent (ADR 001 §2). */
  readonly convexRadius?: number;
}

/**
 * A box body. Dynamic boxes must give their mass: Jolt's default density (1000) would be read
 * as 1000 kg/cm³ in sim units, making a body 10⁶× too heavy.
 */
export type BoxSpec = BoxSpecBase &
  (
    | { readonly motion: 'dynamic'; /** kg */ readonly mass: number }
    | { readonly motion: 'static' | 'kinematic'; readonly mass?: never }
  );

/** Copies the ADR 001 per-body defaults onto body creation settings. */
export function applyBodyDefaults(settings: JoltBodyCreationSettings): void {
  settings.mMaxLinearVelocity = BODY_DEFAULTS.maxLinearVelocity;
  settings.mMaxAngularVelocity = BODY_DEFAULTS.maxAngularVelocity;
  settings.mLinearDamping = BODY_DEFAULTS.linearDamping;
  settings.mAngularDamping = BODY_DEFAULTS.angularDamping;
  settings.mAllowSleeping = BODY_DEFAULTS.allowSleeping;
}

/** A body in a {@link PhysicsWorld}. Reads return plain copies in sim units. */
export class SimBody {
  private removed = false;

  /**
   * @internal Created by {@link PhysicsWorld}.
   * @param label What the body is, for error messages (e.g. `stick 3 segment 0`).
   */
  constructor(
    private readonly joltBody: JoltBody,
    readonly label?: string,
  ) {}

  /** The label (if any) and Jolt body ID, e.g. `stick 3 segment 0 (Jolt body 27)`. */
  describe(): string {
    const id = `Jolt body ${this.jolt.GetID().GetIndexAndSequenceNumber()}`;
    return this.label === undefined ? id : `${this.label} (${id})`;
  }

  /** The underlying Jolt body, for code that needs the full Jolt API (e.g. constraints). */
  get jolt(): JoltBody {
    if (this.removed) throw new Error('SimBody: body was removed from its world.');
    return this.joltBody;
  }

  get isRemoved(): boolean {
    return this.removed;
  }

  position(): Vec3 {
    return readVec3(this.jolt.GetPosition());
  }

  rotation(): Quat {
    return readQuat(this.jolt.GetRotation());
  }

  linearVelocity(): Vec3 {
    return readVec3(this.jolt.GetLinearVelocity());
  }

  angularVelocity(): Vec3 {
    return readVec3(this.jolt.GetAngularVelocity());
  }

  /** Jolt's per-body friction coefficient (pairs combine as √(μ₁μ₂), ADR 001 §4). */
  get friction(): number {
    return this.jolt.GetFriction();
  }

  set friction(value: number) {
    if (!(value >= 0) || !Number.isFinite(value)) {
      throw new RangeError(`friction must be a finite number ≥ 0, got ${value}`);
    }
    this.jolt.SetFriction(value);
  }

  /** @internal */
  markRemoved(): void {
    this.removed = true;
  }
}

type SubstepListener = (substepDt: number) => void;

/** A body with its Jolt handles, as the per-substep passes read it (see `PhysicsWorld.bodyEntries`). */
interface BodyEntry {
  readonly body: SimBody;
  readonly jolt: JoltBody;
  /** `jolt.GetID()`: a view of the ID stored in the body, valid while the body exists. */
  readonly id: JoltBodyID;
}

/**
 * Where a value a Jolt getter returned starts in `HEAPF32`: x, y, z (and w for a quaternion)
 * follow. The single-precision build stores `Vec3`, `RVec3` and `Quat` as four float32s, so one
 * `getPointer` replaces three or four `GetX()`-style WASM calls (#17). The getters return views
 * into memory the next call may overwrite (`jolt-memory.ts`): read them right away.
 * `world-step-passes.test.ts` checks these reads against the getters.
 *
 * Holding `HEAPF32` across calls is safe because Jolt's WASM memory cannot grow: jolt-physics
 * 1.1.2 declares it fixed at 128 MB (min = max) and creates the heap views once. A build that
 * allowed growth would detach the view on growth; recheck when upgrading `jolt-physics`.
 */
function heapIndex(jolt: JoltModule, value: object): number {
  return jolt.getPointer(value) >>> 2;
}

/**
 * Thrown by {@link PhysicsWorld.step} when a body's position, rotation or velocity is no longer
 * finite. A NaN spreads through contacts and constraints to every body it touches and from
 * there into rendering, so the world stops at the first frame it appears in (#87). The world
 * is not usable afterwards: restore a snapshot or rebuild it.
 */
export class NonFiniteBodyStateError extends Error {
  constructor(
    /**
     * The first non-finite body found, in the order bodies were added. Not necessarily where the
     * NaN started: it may have spread through contacts and joints during the frame's substeps
     * (in #87 the NaN stick was a victim of another stick's blow-up).
     */
    readonly body: SimBody,
    /** The frame count after the frame that produced it. */
    readonly frame: number,
    /** Which quantity is not finite: `position`, `rotation`, `linear velocity`, `angular velocity`. */
    readonly quantity: string,
    values: readonly number[],
  ) {
    super(
      `PhysicsWorld.step: ${body.describe()} has a non-finite ${quantity} (${values.join(', ')}) after frame ${frame}.`,
    );
    this.name = 'NonFiniteBodyStateError';
  }
}

/** A world's state as plain bytes ({@link PhysicsWorld.serializeState}, #131). */
export interface SerializedWorldState {
  readonly frameCount: number;
  readonly bytes: Uint8Array;
}

/**
 * A saved copy of a world's bodies, contacts and constraints (Jolt `SaveState`), plus its frame
 * count, made by {@link PhysicsWorld.saveState}. Restoring one is bit-exact: stepping afterwards
 * reproduces the original run.
 *
 * Not included: Jolt's global state (gravity) and per-body settings such as friction. Those are
 * user settings, and a restore keeps their current values. State kept outside Jolt (e.g. forces
 * applied in substep listeners) is not included either; its owner must restore it.
 *
 * A snapshot fits only the world it came from, with the same bodies and constraints: adding or
 * removing either (through {@link PhysicsWorld}) makes older snapshots
 * {@link WorldSnapshot.isCompatible | incompatible}. Jolt cannot restore a snapshot whose
 * constraints differ, and would leave the world half restored.
 */
export class WorldSnapshot {
  private disposed = false;

  /** @internal Created by {@link PhysicsWorld.saveState}. */
  constructor(
    private readonly world: PhysicsWorld,
    /** @internal */ readonly recorder: JoltStateRecorder,
    /** Frame count when saved; restoring rewinds the world's time to it. */
    readonly frameCount: number,
    /** @internal */ readonly topologyVersion: number,
  ) {}

  /** Simulated time when saved, s. */
  get time(): number {
    return this.frameCount * this.world.frameDt;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  /** Whether {@link PhysicsWorld.restoreState} can use this snapshot on `world`. */
  isCompatible(world: PhysicsWorld): boolean {
    return (
      !this.disposed &&
      world === this.world &&
      !world.isDisposed &&
      this.topologyVersion === world.topologyVersion
    );
  }

  /** Frees the Jolt recorder. Safe to call twice; the world also frees its snapshots on dispose. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.world.releaseSnapshot(this);
  }
}

/** A constraint owned by a {@link PhysicsWorld}. Remove it with {@link PhysicsWorld.removeConstraint}. */
export class SimConstraint {
  private removed = false;

  /** @internal Created by {@link PhysicsWorld.addConstraint}. */
  constructor(
    private readonly joltConstraint: JoltConstraint,
    /** The bodies the constraint connects. */
    readonly bodies: readonly SimBody[],
  ) {}

  /** The underlying Jolt constraint (cast it with `jolt.castObject` for subtype methods). */
  get jolt(): JoltConstraint {
    if (this.removed) throw new Error('SimConstraint: constraint was removed from its world.');
    return this.joltConstraint;
  }

  get isRemoved(): boolean {
    return this.removed;
  }

  /** @internal */
  markRemoved(): void {
    this.removed = true;
  }
}

export class PhysicsWorld {
  readonly jolt: JoltModule;
  /** Jolt's physics system, for constraints and settings this wrapper does not cover. */
  readonly system: JoltPhysicsSystem;
  readonly bodyInterface: JoltBodyInterface;
  readonly frameDt: number;
  readonly substeps: number;
  readonly substepDt: number;

  private readonly joltInterface: JoltInterface;
  private settings: PhysicsSettings;
  private readonly bodies = new Set<SimBody>();
  private readonly constraints = new Set<SimConstraint>();
  private groupFilter: JoltGroupFilterTable | undefined;
  private nextGroupId = 1;
  private readonly substepListeners = new Set<SubstepListener>();
  private readonly stepListeners = new Set<() => void>();
  /** Reused by {@link integrateSkippedRotations}; destroyed in {@link dispose}. */
  private readonly rotationTemp: InstanceType<JoltModule['Quat']>;
  /** {@link rotationTemp}'s x in `HEAPF32` ({@link heapIndex}); y, z, w follow. */
  private readonly rotationTempIndex: number;
  /** {@link bodies} with their Jolt handles, for the per-substep passes; see {@link bodyEntries}. */
  private entries: readonly BodyEntry[] = [];
  /** The {@link topology} {@link entries} was built for. */
  private entriesTopology = -1;
  private readonly snapshots = new Set<WorldSnapshot>();
  private frames = 0;
  private topology = 0;
  private disposed = false;

  /** Creates a world using the module from `loadJolt()`. */
  constructor(options: WorldOptions = {}, jolt: JoltModule = getJolt()) {
    const frameDt = options.frameDt ?? FRAME_DT;
    const substeps = options.substeps ?? SUBSTEPS;
    if (!(frameDt > 0) || !Number.isFinite(frameDt)) {
      throw new RangeError(`frameDt must be a positive number, got ${frameDt}`);
    }
    if (!Number.isInteger(substeps) || substeps < 1) {
      throw new RangeError(`substeps must be a positive integer, got ${substeps}`);
    }
    this.jolt = jolt;
    this.frameDt = frameDt;
    this.substeps = substeps;
    this.substepDt = frameDt / substeps;

    this.joltInterface = createJoltInterface(jolt);
    this.rotationTemp = new jolt.Quat(0, 0, 0, 1);
    this.rotationTempIndex = heapIndex(jolt, this.rotationTemp);
    this.system = this.joltInterface.GetPhysicsSystem();
    this.bodyInterface = this.system.GetBodyInterface();

    this.settings = { ...DEFAULT_PHYSICS_SETTINGS, ...options.physicsSettings };
    this.applyPhysicsSettings();

    this.setGravity(options.gravity ?? vec3(0, -GRAVITY_SIM, 0));
  }

  /** The Jolt settings this world runs with (ADR 001 §4, plus any overrides). */
  get physicsSettings(): PhysicsSettings {
    return this.settings;
  }

  /**
   * Changes some of the world's Jolt settings from the next step on, e.g. a weave's
   * (`buildWeave`, #84). Jolt snapshots do not hold them; a restore keeps the current ones.
   */
  setPhysicsSettings(overrides: Partial<PhysicsSettings>): void {
    this.assertAlive();
    this.settings = { ...this.settings, ...overrides };
    this.applyPhysicsSettings();
  }

  private applyPhysicsSettings(): void {
    const s = this.settings;
    // GetPhysicsSettings returns a view of Jolt's settings; SetPhysicsSettings copies it back.
    const ps = this.system.GetPhysicsSettings();
    ps.mNumVelocitySteps = s.numVelocitySteps;
    ps.mNumPositionSteps = s.numPositionSteps;
    ps.mBaumgarte = s.baumgarte;
    ps.mPenetrationSlop = s.penetrationSlop;
    ps.mSpeculativeContactDistance = s.speculativeContactDistance;
    ps.mLinearCastThreshold = s.linearCastThreshold;
    ps.mManifoldTolerance = s.manifoldTolerance;
    ps.mMaxPenetrationDistance = s.maxPenetrationDistance;
    ps.mMinVelocityForRestitution = s.minVelocityForRestitution;
    ps.mAllowSleeping = s.allowSleeping;
    ps.mPointVelocitySleepThreshold = s.pointVelocitySleepThreshold;
    ps.mTimeBeforeSleep = s.timeBeforeSleep;
    this.system.SetPhysicsSettings(ps);
    for (const { jolt: body } of this.bodyEntries()) {
      // A static body has no motion properties: its sleep flag would be read through null.
      if (body.IsStatic()) continue;
      if (body.GetAllowSleeping() !== s.allowSleeping) body.SetAllowSleeping(s.allowSleeping);
    }
    if (!s.allowSleeping) this.wakeAll();
  }

  /**
   * Wakes every sleeping dynamic or kinematic body (#133, ADR 008). Jolt wakes a body by itself when it is touched through
   * `BodyInterface` with activation (`AddImpulse`, `SetMotionType`, …) or when an awake body runs
   * into it, but not when something it cannot see changes: a friction coefficient, gravity, a
   * joint's target angle or spring, a constraint switched off, a restored snapshot. Code that
   * makes such a change calls this. Cheap when everything is awake.
   */
  wakeAll(): void {
    this.assertAlive();
    const bi = this.bodyInterface;
    for (const { jolt: body, id } of this.bodyEntries()) {
      if (!body.IsStatic() && !body.IsActive()) bi.ActivateBody(id);
    }
  }

  /** How many bodies Jolt is stepping (awake dynamic and kinematic bodies). */
  get activeBodyCount(): number {
    this.assertAlive();
    const J = this.jolt;
    return (
      this.system.GetNumActiveBodies(J.EBodyType_RigidBody) +
      this.system.GetNumActiveBodies(J.EBodyType_SoftBody)
    );
  }

  /** Simulated time, s. Exactly `frameCount * frameDt`, so it does not drift. */
  get time(): number {
    return this.frames * this.frameDt;
  }

  /** Number of completed {@link step} calls. */
  get frameCount(): number {
    return this.frames;
  }

  /** Gravity in sim units (cm/s²). */
  gravity(): Vec3 {
    this.assertAlive();
    return readVec3(this.system.GetGravity());
  }

  /** Sets gravity in sim units (cm/s²); convert from m/s² with `accelerationToSim`. */
  setGravity(gravity: Vec3): void {
    this.assertAlive();
    if (![gravity.x, gravity.y, gravity.z].every(Number.isFinite)) {
      throw new RangeError('setGravity: components must be finite numbers.');
    }
    withTemps(this.jolt, (t) => this.system.SetGravity(t.vec3(gravity)));
    if (this.settings.allowSleeping) this.wakeAll();
  }

  get bodyCount(): number {
    return this.bodies.size;
  }

  /** Changes whenever a body or constraint is added or removed; snapshots fit only their version. */
  get topologyVersion(): number {
    return this.topology;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  /** Every body in the world, static ones included. */
  allBodies(): readonly SimBody[] {
    return [...this.bodies];
  }

  /**
   * Saves the bodies, contacts, constraints and frame count (see {@link WorldSnapshot}). The
   * snapshot holds WASM memory: dispose it when replaced (the world frees any left over).
   */
  saveState(): WorldSnapshot {
    this.assertAlive();
    const J = this.jolt;
    const recorder = new J.StateRecorderImpl();
    try {
      this.system.SaveState(recorder, snapshotStateMask(J));
    } catch (error) {
      J.destroy(recorder);
      throw error;
    }
    const snapshot = new WorldSnapshot(this, recorder, this.frames, this.topology);
    this.snapshots.add(snapshot);
    return snapshot;
  }

  /** Restores a {@link saveState} snapshot of this world, including its frame count. */
  restoreState(snapshot: WorldSnapshot): void {
    this.assertAlive();
    if (!snapshot.isCompatible(this)) {
      throw new Error(
        'restoreState: snapshot is disposed, from another world, or older than a body change (bodies or constraints added or removed).',
      );
    }
    snapshot.recorder.Rewind();
    if (!this.system.RestoreState(snapshot.recorder)) {
      throw new Error('restoreState: Jolt could not restore the snapshot.');
    }
    this.frames = snapshot.frameCount;
    // Jolt's state holds positions and velocities but not which bodies are asleep.
    if (this.settings.allowSleeping) this.wakeAll();
  }

  /**
   * The bodies, contacts and constraints as bytes (Jolt `SaveState` through a `StateRecorderJS`,
   * the same parts as {@link saveState}), plus the frame count: plain data that outlives this
   * world, for {@link restoreSerializedState} on a world built the same way (#131). The bytes are
   * Jolt's own state layout: they fit only the same Jolt build and the same bodies and
   * constraints, created in the same order.
   */
  serializeState(): SerializedWorldState {
    return { frameCount: this.frames, bytes: this.recordState(serializedStateMask(this.jolt)) };
  }

  /**
   * The bodies, contacts and constraints as bytes, without Jolt's global state (the last step's
   * time step, which changes on a world's first step even when nothing moves), for comparison
   * only: equal bytes mean the bodies are where they were, moving as they were (#136). Not for
   * {@link restoreSerializedState}.
   */
  bodyStateBytes(): Uint8Array {
    return this.recordState(snapshotStateMask(this.jolt));
  }

  /** Jolt `SaveState` of the `mask` parts through a `StateRecorderJS`, as plain bytes. */
  private recordState(mask: ReturnType<typeof snapshotStateMask>): Uint8Array {
    this.assertAlive();
    const J = this.jolt;
    const chunks: Uint8Array[] = [];
    let length = 0;
    const recorder = new J.StateRecorderJS();
    recorder.WriteBytes = ((data: number, size: number) => {
      chunks.push(J.HEAPU8.slice(data, data + size));
      length += size;
    }) as unknown as typeof recorder.WriteBytes;
    recorder.ReadBytes = (() => {
      throw new Error('serializeState: the recorder is write-only');
    }) as unknown as typeof recorder.ReadBytes;
    recorder.IsEOF = (() => false) as unknown as typeof recorder.IsEOF;
    recorder.IsFailed = (() => false) as unknown as typeof recorder.IsFailed;
    try {
      this.system.SaveState(recorder, mask);
    } finally {
      J.destroy(recorder);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return bytes;
  }

  /**
   * Restores a {@link serializeState} state (#131), frame count included. Returns false, leaving
   * the world as it was, if the bytes do not fit this world (another Jolt build, or other bodies
   * or constraints); then nothing was applied.
   */
  restoreSerializedState(state: SerializedWorldState): boolean {
    this.assertAlive();
    // Jolt can fail half way and leave the world half restored: keep a copy to go back to.
    const before = this.saveState();
    const gravity = this.gravity();
    const J = this.jolt;
    const { bytes } = state;
    let offset = 0;
    let failed = false;
    const recorder = new J.StateRecorderJS();
    recorder.ReadBytes = ((data: number, size: number) => {
      if (offset + size > bytes.length) {
        failed = true;
        J.HEAPU8.fill(0, data, data + size);
        return;
      }
      J.HEAPU8.set(bytes.subarray(offset, offset + size), data);
      offset += size;
    }) as unknown as typeof recorder.ReadBytes;
    recorder.WriteBytes = (() => {
      throw new Error('restoreSerializedState: the recorder is read-only');
    }) as unknown as typeof recorder.WriteBytes;
    recorder.IsEOF = (() => offset >= bytes.length) as unknown as typeof recorder.IsEOF;
    recorder.IsFailed = (() => failed) as unknown as typeof recorder.IsFailed;
    let ok: boolean;
    try {
      ok = this.system.RestoreState(recorder) && !failed && offset === bytes.length;
    } finally {
      J.destroy(recorder);
    }
    if (!ok) {
      this.restoreState(before);
      this.setGravity(gravity);
      before.dispose();
      return false;
    }
    before.dispose();
    // The global part also brought the saved gravity: the world's own is a user setting.
    this.setGravity(gravity);
    this.frames = state.frameCount;
    if (this.settings.allowSleeping) this.wakeAll();
    return true;
  }

  /** @internal Called by {@link WorldSnapshot.dispose}. */
  releaseSnapshot(snapshot: WorldSnapshot): void {
    if (!this.snapshots.delete(snapshot)) return;
    this.jolt.destroy(snapshot.recorder);
  }

  get constraintCount(): number {
    return this.constraints.size;
  }

  /**
   * A group filter shared by every chain in this world: subgroups `i` and `i + 1` never collide
   * (neighbouring links of a chain overlap at their joint), any other pair does. Give each chain
   * its own group ID from {@link allocateCollisionGroup} and each link its index as subgroup.
   * Bodies in different groups always collide. The world holds a reference until `dispose()`.
   */
  get chainGroupFilter(): JoltGroupFilterTable {
    this.assertAlive();
    if (!this.groupFilter) {
      const filter = new this.jolt.GroupFilterTable(MAX_CHAIN_LINKS);
      for (let i = 0; i + 1 < MAX_CHAIN_LINKS; i++) filter.DisableCollision(i, i + 1);
      filter.AddRef(); // keep it alive while no body references it
      this.groupFilter = filter;
    }
    return this.groupFilter;
  }

  /** A collision group ID not used by any other chain in this world. */
  allocateCollisionGroup(): number {
    this.assertAlive();
    return this.nextGroupId++;
  }

  /**
   * Adds a constraint the caller created (e.g. `settings.Create(a, b)`) to the physics system and
   * takes ownership of it (also when it throws: the constraint is then destroyed). `bodies` are
   * the bodies it connects: removing one of them removes the
   * constraint first, as Jolt requires.
   */
  addConstraint(constraint: JoltConstraint, bodies: readonly SimBody[]): SimConstraint {
    if (this.disposed || bodies.some((body) => !this.bodies.has(body))) {
      // Nothing references a freshly created constraint yet, so free it rather than leak it.
      this.jolt.destroy(constraint);
      this.assertAlive();
      throw new Error('addConstraint: body is not in this world.');
    }
    this.system.AddConstraint(constraint);
    const handle = new SimConstraint(constraint, [...bodies]);
    this.constraints.add(handle);
    this.topology++; // snapshots taken before this no longer fit
    return handle;
  }

  /** Removes a constraint from the system; Jolt frees it once nothing references it. */
  removeConstraint(constraint: SimConstraint): void {
    this.assertAlive();
    if (!this.constraints.has(constraint)) {
      throw new Error('removeConstraint: constraint is not in this world.');
    }
    this.system.RemoveConstraint(constraint.jolt);
    this.constraints.delete(constraint);
    constraint.markRemoved();
    this.topology++;
  }

  /**
   * Advances the world by one fixed frame, as `substeps` separate Jolt steps of one collision
   * step each. (`Step(dt, 64+)` stalls Jolt's job pool, ADR 001 §4.) After each one it applies
   * the rotation Jolt skipped for slowly spinning bodies (see {@link JOLT_MIN_ROTATION_STEP}).
   *
   * Then it checks that every non-static body's state is finite, and throws
   * {@link NonFiniteBodyStateError} naming the first body that is not (see
   * {@link assertFiniteBodies}).
   */
  step(): void {
    this.assertAlive();
    const h = this.substepDt;
    for (let i = 0; i < this.substeps; i++) {
      for (const listener of this.substepListeners) listener(h);
      this.joltInterface.Step(h, 1);
      this.integrateSkippedRotations(h);
    }
    this.frames++;
    this.assertFiniteBodies();
    for (const listener of this.stepListeners) listener();
  }

  /**
   * Throws {@link NonFiniteBodyStateError} for the first non-static body whose position,
   * rotation, linear or angular velocity has a NaN or infinite component. It runs once per frame,
   * always: on the 30-stick scene of #87 (270 bodies) it takes ≈ 0.1 ms against ≈ 29 ms for
   * the frame's 16 Jolt substeps (0.4%). A sum of finite components is finite (Jolt stores
   * float32, far below 1e308), so one `Number.isFinite` per vector does. The components are read
   * straight from Jolt's heap ({@link heapIndex}, #17).
   */
  private assertFiniteBodies(): void {
    const J = this.jolt;
    const f = J.HEAPF32;
    for (const { body, jolt: b } of this.bodyEntries()) {
      if (b.IsStatic()) continue;
      let i = heapIndex(J, b.GetPosition());
      if (!Number.isFinite(f[i]! + f[i + 1]! + f[i + 2]!)) {
        this.nonFinite(body, 'position', [f[i]!, f[i + 1]!, f[i + 2]!]);
      }
      i = heapIndex(J, b.GetRotation());
      if (!Number.isFinite(f[i]! + f[i + 1]! + f[i + 2]! + f[i + 3]!)) {
        this.nonFinite(body, 'rotation', [f[i]!, f[i + 1]!, f[i + 2]!, f[i + 3]!]);
      }
      i = heapIndex(J, b.GetLinearVelocity());
      if (!Number.isFinite(f[i]! + f[i + 1]! + f[i + 2]!)) {
        this.nonFinite(body, 'linear velocity', [f[i]!, f[i + 1]!, f[i + 2]!]);
      }
      i = heapIndex(J, b.GetAngularVelocity());
      if (!Number.isFinite(f[i]! + f[i + 1]! + f[i + 2]!)) {
        this.nonFinite(body, 'angular velocity', [f[i]!, f[i + 1]!, f[i + 2]!]);
      }
    }
  }

  /**
   * Every body, in the order added, with its Jolt body and ID. Rebuilt only when a body or
   * constraint is added or removed, so the per-substep passes neither copy the set nor go
   * through {@link SimBody.jolt}'s removed check for every body (#17). Motion types can change
   * without a topology change (`SegmentedStick.setHeld`), so callers still ask each body.
   */
  private bodyEntries(): readonly BodyEntry[] {
    if (this.entriesTopology !== this.topology) {
      this.entries = [...this.bodies].map((body) => {
        const jolt = body.jolt;
        return { body, jolt, id: jolt.GetID() };
      });
      this.entriesTopology = this.topology;
    }
    return this.entries;
  }

  private nonFinite(body: SimBody, quantity: string, values: readonly number[]): never {
    throw new NonFiniteBodyStateError(body, this.frames, quantity, values);
  }

  /**
   * Rotates every dynamic body whose rotation step Jolt just skipped (|ω|·h ≤
   * {@link JOLT_MIN_ROTATION_STEP}) by ω·h, as Jolt would have: q ← Δq(ω·h)·q. It runs after
   * that substep's position solve rather than before it, which at under a µrad per substep makes
   * no measurable difference (#34). Faster bodies are left alone, so Jolt's own integration is
   * never doubled: the 1e-6 relative margin covers Jolt computing |ω·h| in float32 (≈ 3e-7
   * relative). A body inside that margin is rotated by neither, for at most 1e-6 rad a substep.
   *
   * `SetRotation` turns a body about its origin, while Jolt turns it about its centre of mass.
   * Every body here has a centred shape (boxes, capsules), so the two coincide; a body with an
   * offset centre of mass would need `SetPositionAndRotation` instead. It also touches every
   * resting body every substep, and `SetRotation` resets Jolt's sleep timer: no body sleeps while
   * this runs, which is why sleeping stays off (ADR 008).
   *
   * It runs 16 times a frame over every body, so it reads ω and q from Jolt's heap
   * ({@link heapIndex}) and walks the cached {@link bodyEntries} (#17): two WASM calls for a body
   * spinning faster than the cutoff, four for one it rotates, against five and thirteen before.
   */
  private integrateSkippedRotations(h: number): void {
    const J = this.jolt;
    const f = J.HEAPF32;
    const limit = JOLT_MIN_ROTATION_STEP * (1 - 1e-6);
    // |ω|² above this is past `limit` whatever the rounding (1e-9 relative ≫ double rounding),
    // so the many bodies spinning faster skip the exact test below. The rest take the same
    // arithmetic as before #17, so trajectories are bit-identical.
    const fastSpeedSq = (limit / h) ** 2 * (1 + 1e-9);
    const t = this.rotationTempIndex;
    const dontActivate = J.EActivation_DontActivate;
    for (const { jolt: b, id } of this.bodyEntries()) {
      if (!b.IsDynamic()) continue;
      const w = heapIndex(J, b.GetAngularVelocity());
      const wx = f[w]!;
      const wy = f[w + 1]!;
      const wz = f[w + 2]!;
      if (wx * wx + wy * wy + wz * wz > fastSpeedSq) continue;
      const speed = Math.hypot(wx, wy, wz);
      const angle = speed * h;
      if (angle === 0 || angle > limit) continue;
      // Δq = (sin(angle/2)·ω/|ω|, cos(angle/2)), then q' = Δq·q, renormalized.
      const s = Math.sin(angle / 2) / speed;
      const dx = wx * s;
      const dy = wy * s;
      const dz = wz * s;
      const dw = Math.cos(angle / 2);
      const q = heapIndex(J, b.GetRotation());
      const qx = f[q]!;
      const qy = f[q + 1]!;
      const qz = f[q + 2]!;
      const qw = f[q + 3]!;
      const nx = dw * qx + dx * qw + dy * qz - dz * qy;
      const ny = dw * qy - dx * qz + dy * qw + dz * qx;
      const nz = dw * qz + dx * qy - dy * qx + dz * qw;
      const nw = dw * qw - dx * qx - dy * qy - dz * qz;
      const n = Math.hypot(nx, ny, nz, nw);
      // Written into the temp's float32s as `Quat.Set` would (both round to nearest).
      f[t] = nx / n;
      f[t + 1] = ny / n;
      f[t + 2] = nz / n;
      f[t + 3] = nw / n;
      this.bodyInterface.SetRotation(id, this.rotationTemp, dontActivate);
    }
  }

  /**
   * Calls `listener` before every substep (e.g. to apply forces, which Jolt clears after each
   * `Step`). Returns a function that removes it.
   */
  onBeforeSubstep(listener: SubstepListener): () => void {
    this.substepListeners.add(listener);
    return () => this.substepListeners.delete(listener);
  }

  /**
   * Calls `listener` after every fixed frame {@link step} completes (e.g. to sample the bodies
   * once per frame, whatever the display rate). Returns a function that removes it.
   */
  onAfterStep(listener: () => void): () => void {
    this.stepListeners.add(listener);
    return () => this.stepListeners.delete(listener);
  }

  /** Adds an axis-aligned (or rotated) box with the ADR 001 body defaults. */
  addBox(spec: BoxSpec): SimBody {
    this.assertAlive();
    const J = this.jolt;
    const h = spec.halfExtents;
    const radius = spec.convexRadius ?? 0.1 * Math.min(h.x, h.y, h.z);
    if (spec.motion === 'dynamic' ? !(spec.mass > 0) : spec.mass !== undefined) {
      throw new Error('addBox: dynamic boxes need a positive mass (kg); others take none.');
    }
    return withTemps(J, (t) => {
      const shape = new J.BoxShape(t.vec3(h), radius);
      const settings = t.keep(
        new J.BodyCreationSettings(
          shape,
          t.rvec3(spec.position),
          t.quat(toUnitQuat(spec.rotation ?? IDENTITY_QUAT, 'addBox')),
          motionType(J, spec.motion),
          spec.motion === 'static' ? OBJECT_LAYER_STATIC : OBJECT_LAYER_MOVING,
        ),
      );
      applyBodyDefaults(settings);
      if (spec.friction !== undefined) settings.mFriction = spec.friction;
      if (spec.restitution !== undefined) settings.mRestitution = spec.restitution;
      if (spec.motion === 'dynamic') {
        settings.mOverrideMassProperties = J.EOverrideMassProperties_CalculateInertia;
        settings.mMassPropertiesOverride.mMass = spec.mass;
      }
      return this.addBodyFromSettings(settings, spec.label);
    });
  }

  /**
   * Creates and adds a body from settings the caller built (and still owns: destroy them
   * afterwards). Call {@link applyBodyDefaults} on them first unless you mean to differ. The
   * settings' rotation must be a unit quaternion (run it through `toUnitQuat`): Jolt does not
   * check. Sets the settings' `mAllowSleeping` to the world's `PhysicsSettings.allowSleeping`. `label` names the body in errors (see {@link SimBody.label}).
   */
  addBodyFromSettings(settings: JoltBodyCreationSettings, label?: string): SimBody {
    this.assertAlive();
    settings.mAllowSleeping = this.settings.allowSleeping;
    const joltBody = this.bodyInterface.CreateBody(settings);
    if (this.jolt.getPointer(joltBody) === 0) {
      throw new Error('addBodyFromSettings: Jolt could not create the body (body limit reached?).');
    }
    this.bodyInterface.AddBody(joltBody.GetID(), this.jolt.EActivation_Activate);
    const body = new SimBody(joltBody, label);
    this.bodies.add(body);
    this.topology++;
    return body;
  }

  /** Removes a body from the world and frees it (Jolt needs both RemoveBody and DestroyBody). */
  removeBody(body: SimBody): void {
    this.assertAlive();
    if (!this.bodies.has(body)) throw new Error('removeBody: body is not in this world.');
    for (const constraint of [...this.constraints]) {
      if (constraint.bodies.includes(body)) this.removeConstraint(constraint);
    }
    const id = body.jolt.GetID();
    this.bodyInterface.RemoveBody(id);
    this.bodyInterface.DestroyBody(id);
    this.bodies.delete(body);
    this.topology++;
    body.markRemoved();
  }

  /** Frees every Jolt object the world owns, including its bodies. Safe to call twice. */
  dispose(): void {
    if (this.disposed) return;
    for (const snapshot of [...this.snapshots]) snapshot.dispose();
    // Constraints go before their bodies (Jolt requirement); the interface then frees the bodies.
    for (const constraint of this.constraints) {
      this.system.RemoveConstraint(constraint.jolt);
      constraint.markRemoved();
    }
    this.constraints.clear();
    this.disposed = true;
    for (const body of this.bodies) body.markRemoved();
    this.bodies.clear();
    this.entries = [];
    this.substepListeners.clear();
    this.stepListeners.clear();
    this.jolt.destroy(this.joltInterface);
    this.jolt.destroy(this.rotationTemp);
    // Bodies released their references with the interface; this frees the filter.
    this.groupFilter?.Release();
    this.groupFilter = undefined;
  }

  private assertAlive(): void {
    if (this.disposed) throw new Error('PhysicsWorld: used after dispose().');
  }
}

/**
 * {@link snapshotStateMask} plus Jolt's global state: gravity and the previous step's length. A
 * snapshot restored into the world it came from has the right previous step length already; a
 * fresh world has none, and its first step would then drop the contacts' and constraints'
 * warm-start impulses (Jolt scales them by this step's length over the previous one), so a loaded
 * bomb would jump (#131). The gravity it brings is put back by the restore.
 */
function serializedStateMask(J: JoltModule) {
  return (snapshotStateMask(J) | J.EStateRecorderState_Global) as typeof J.EStateRecorderState_All;
}

/** Bodies | Contacts | Constraints: everything but Jolt's global state (gravity). */
function snapshotStateMask(J: JoltModule) {
  return (J.EStateRecorderState_Bodies |
    J.EStateRecorderState_Contacts |
    J.EStateRecorderState_Constraints) as typeof J.EStateRecorderState_All;
}

function motionType(J: JoltModule, motion: MotionKind) {
  switch (motion) {
    case 'static':
      return J.EMotionType_Static;
    case 'kinematic':
      return J.EMotionType_Kinematic;
    case 'dynamic':
      return J.EMotionType_Dynamic;
  }
}

/**
 * Two object layers (static, moving) mapped to two broad-phase layers. Static bodies never
 * collide with each other. The JoltInterface takes ownership of the layer filters.
 */
function createJoltInterface(J: JoltModule): JoltInterface {
  const settings = new J.JoltSettings();
  // Destroyed here only if setup fails before the JoltInterface takes ownership of them.
  const owned: object[] = [];
  try {
    const objectFilter = new J.ObjectLayerPairFilterTable(2);
    owned.push(objectFilter);
    objectFilter.EnableCollision(OBJECT_LAYER_STATIC, OBJECT_LAYER_MOVING);
    objectFilter.EnableCollision(OBJECT_LAYER_MOVING, OBJECT_LAYER_MOVING);

    const broadPhase = new J.BroadPhaseLayerInterfaceTable(2, 2);
    owned.push(broadPhase);
    // MapObjectToBroadPhaseLayer copies the BroadPhaseLayer value, so destroy the temporaries.
    withTemps(J, (t) => {
      broadPhase.MapObjectToBroadPhaseLayer(
        OBJECT_LAYER_STATIC,
        t.keep(new J.BroadPhaseLayer(OBJECT_LAYER_STATIC)),
      );
      broadPhase.MapObjectToBroadPhaseLayer(
        OBJECT_LAYER_MOVING,
        t.keep(new J.BroadPhaseLayer(OBJECT_LAYER_MOVING)),
      );
    });

    settings.mObjectLayerPairFilter = objectFilter;
    settings.mBroadPhaseLayerInterface = broadPhase;
    const objectVsBroadPhase = new J.ObjectVsBroadPhaseLayerFilterTable(
      broadPhase,
      2,
      objectFilter,
      2,
    );
    owned.push(objectVsBroadPhase);
    settings.mObjectVsBroadPhaseLayerFilter = objectVsBroadPhase;
    const joltInterface = new J.JoltInterface(settings);
    owned.length = 0;
    return joltInterface;
  } catch (error) {
    for (const obj of owned.reverse()) J.destroy(obj);
    throw error;
  } finally {
    J.destroy(settings);
  }
}
