// Experiments for issue #5. Each scenario builds a fresh world, steps it a fixed number of
// times (no wall clock in the physics), and reports results in SI.
import {
  conjugate,
  quatAxisAngle,
  quatMul,
  rotate,
  v3,
  type Engine,
  type PhysicsWorld,
  type Quat,
  type Vec3,
} from './engine.ts';
import {
  GRAVITY,
  STANDARD_STICK as S,
  Units,
  bendingStiffness,
  stickMass,
  threePointDeflection,
  threePointStoredEnergy,
  type UnitScale,
} from './model.ts';

export interface RunConfig {
  engine: Engine;
  scale: UnitScale;
  /** Frame timestep (s). */
  dt: number;
  substeps: number;
  segments: number;
  /**
   * Multiplies each segment's rotational inertia about the bending axis. Segment rotary
   * inertia barely affects a slender beam's real bending modes, but it sets the frequency of
   * the stiff per-joint modes that limit the timestep. 1 = physical.
   */
  bendInertiaScale?: number;
}

export const EI = bendingStiffness(S);
export const SPAN = 0.1;
const SUPPORT_RADIUS = 0.003;
const Z_AXIS = v3(0, 0, 1);

// --- world and stick construction ---------------------------------------------------------

interface Ctx {
  world: PhysicsWorld;
  u: Units;
  cfg: RunConfig;
}

function makeWorld(cfg: RunConfig, gravity = true): Ctx {
  const u = new Units(cfg.scale);
  const world = cfg.engine.createWorld({
    gravity: v3(0, gravity ? -u.length(GRAVITY) : 0, 0),
    dt: cfg.dt,
    substeps: cfg.substeps,
    characteristicLength: u.length(0.01),
    maxSpeed: u.length(100),
  });
  return { world, u, cfg };
}

export interface Stick {
  ids: number[];
  segLength: number;
  segMass: number;
  /** Principal inertia of one segment about its local x, y, z (kg·m²). */
  inertia: Vec3;
  jointStiffness: number;
}

interface StickOptions {
  segments: number;
  /** SI position of the stick's center and its orientation (stick along local x). */
  center: Vec3;
  rotation?: Quat;
  group: number;
  /** Joint damping as a fraction of critical damping for one joint. */
  dampingRatio: number;
  /** Multiplies each segment's inertia about the bending axis (see RunConfig). */
  bendInertiaScale?: number;
  friction?: number;
  restitution?: number;
}

/**
 * Segmented stick: N rigid boxes along local x (thickness along local y, width along local z),
 * joined by N−1 hinges about local z (the thin bending axis) with k = EI/ℓ.
 */
function addStick(ctx: Ctx, o: StickOptions): Stick {
  const { world, u } = ctx;
  const n = o.segments;
  const segLength = S.length / n;
  const segMass = stickMass(S) / n;
  const inertiaScale = o.bendInertiaScale ?? 1;
  const inertia = v3(
    (segMass * (S.thickness ** 2 + S.width ** 2)) / 12,
    (segMass * (segLength ** 2 + S.width ** 2)) / 12,
    ((segMass * (segLength ** 2 + S.thickness ** 2)) / 12) * inertiaScale,
  );
  const q = o.rotation ?? { x: 0, y: 0, z: 0, w: 1 };
  const ids: number[] = [];
  for (let i = 0; i < n; i++) {
    const local = v3(-S.length / 2 + segLength * (i + 0.5), 0, 0);
    const p = rotate(q, local);
    ids.push(
      world.addBody({
        kind: 'dynamic',
        shape: {
          type: 'box',
          halfExtents: v3(
            u.length(segLength / 2),
            u.length(S.thickness / 2),
            u.length(S.width / 2),
          ),
        },
        position: v3(
          u.length(o.center.x + p.x),
          u.length(o.center.y + p.y),
          u.length(o.center.z + p.z),
        ),
        rotation: q,
        mass: u.mass(segMass),
        ...(inertiaScale !== 1
          ? { inertia: v3(u.torque(inertia.x), u.torque(inertia.y), u.torque(inertia.z)) }
          : {}),
        friction: o.friction ?? S.staticFriction,
        restitution: o.restitution ?? 0,
        chain: { group: o.group, index: i },
      }),
    );
  }
  const k = EI / segLength;
  // Joint damping c = ζ·2·sqrt(k·I_eff) with I_eff = half a segment's bend-axis inertia about
  // its own center (scaled when bendInertiaScale ≠ 1). This ignores the parallel-axis term, so
  // the true damping ratio of a joint mode is lower than ζ (roughly half). Fine for a spike.
  const c = 2 * o.dampingRatio * Math.sqrt((k * inertia.z) / 2);
  for (let i = 0; i + 1 < n; i++) {
    world.addHinge({
      a: ids[i]!,
      b: ids[i + 1]!,
      anchorA: v3(u.length(segLength / 2), 0, 0),
      anchorB: v3(-u.length(segLength / 2), 0, 0),
      axis: Z_AXIS,
      stiffness: u.torque(k),
      damping: u.torque(c),
    });
  }
  return { ids, segLength, segMass, inertia, jointStiffness: k };
}

function addFixed(ctx: Ctx, center: Vec3, halfExtents: Vec3, rotation?: Quat): number {
  const { u } = ctx;
  return ctx.world.addBody({
    kind: 'fixed',
    shape: {
      type: 'box',
      halfExtents: v3(u.length(halfExtents.x), u.length(halfExtents.y), u.length(halfExtents.z)),
    },
    position: v3(u.length(center.x), u.length(center.y), u.length(center.z)),
    ...(rotation ? { rotation } : {}),
    friction: S.staticFriction,
    restitution: 0,
  });
}

/** A roller (capsule along z) whose top touches y = topY. */
function addRoller(
  ctx: Ctx,
  x: number,
  topY: number,
  kind: 'fixed' | 'kinematic',
  below: boolean,
): number {
  const { u } = ctx;
  const y = below ? topY - SUPPORT_RADIUS : topY + SUPPORT_RADIUS;
  return ctx.world.addBody({
    kind,
    shape: { type: 'capsuleZ', halfLength: u.length(0.008), radius: u.length(SUPPORT_RADIUS) },
    position: v3(u.length(x), u.length(y), 0),
    friction: S.staticFriction,
    restitution: 0,
  });
}

// --- measurements (SI) --------------------------------------------------------------------

function siPos(ctx: Ctx, id: number): Vec3 {
  const p = ctx.world.position(id);
  return v3(ctx.u.toMeters(p.x), ctx.u.toMeters(p.y), ctx.u.toMeters(p.z));
}

export function kineticEnergy(ctx: Ctx, stick: Stick): number {
  let ke = 0;
  for (const id of stick.ids) {
    const v = ctx.world.linearVelocity(id);
    const w = ctx.world.angularVelocity(id);
    const q = ctx.world.rotation(id);
    const vx = ctx.u.toMeters(v.x);
    const vy = ctx.u.toMeters(v.y);
    const vz = ctx.u.toMeters(v.z);
    const wb = rotate(conjugate(q), w);
    ke += 0.5 * stick.segMass * (vx * vx + vy * vy + vz * vz);
    ke +=
      0.5 *
      (stick.inertia.x * wb.x * wb.x +
        stick.inertia.y * wb.y * wb.y +
        stick.inertia.z * wb.z * wb.z);
  }
  return ke;
}

/** Elastic energy held by the joint springs, Σ ½·k·θ² (J). */
function springEnergy(ctx: Ctx, stick: Stick): number {
  let u = 0;
  for (let i = 0; i + 1 < stick.ids.length; i++) {
    const rel = quatMul(
      conjugate(ctx.world.rotation(stick.ids[i]!)),
      ctx.world.rotation(stick.ids[i + 1]!),
    );
    const theta = 2 * Math.atan2(rel.z, rel.w);
    u += 0.5 * stick.jointStiffness * theta * theta;
  }
  return u;
}

/** Height of the stick's centerline at world x, by interpolating along the segment there. */
function centerlineY(ctx: Ctx, stick: Stick, x: number): number {
  let best = Number.POSITIVE_INFINITY;
  let y = Number.NaN;
  for (const id of stick.ids) {
    const p = siPos(ctx, id);
    const dir = rotate(ctx.world.rotation(id), v3(1, 0, 0));
    if (Math.abs(dir.x) < 1e-9) continue;
    const s = (x - p.x) / dir.x; // distance along the segment axis
    if (Math.abs(s) <= stick.segLength / 2 + 1e-9 && Math.abs(s) < best) {
      best = Math.abs(s);
      y = p.y + s * dir.y;
    }
  }
  return y;
}

function midDeflection(ctx: Ctx, stick: Stick): number {
  const ends = (centerlineY(ctx, stick, -SPAN / 2) + centerlineY(ctx, stick, SPAN / 2)) / 2;
  return ends - centerlineY(ctx, stick, 0);
}

function finiteAndBounded(ctx: Ctx, stick: Stick, bound = 1): boolean {
  return stick.ids.every((id) => {
    const p = siPos(ctx, id);
    return [p.x, p.y, p.z].every((c) => Number.isFinite(c) && Math.abs(c) < bound);
  });
}

function stepFor(ctx: Ctx, seconds: number, each?: (t: number) => void): number {
  const frames = Math.round(seconds / ctx.cfg.dt);
  const start = performance.now();
  for (let f = 0; f < frames; f++) {
    ctx.world.step();
    each?.((f + 1) * ctx.cfg.dt);
  }
  return performance.now() - start;
}

function centerSegment(stick: Stick): number {
  return stick.ids[Math.floor(stick.ids.length / 2)]!;
}

// --- scenarios ----------------------------------------------------------------------------

export interface BendResult {
  stable: boolean;
  deflection: number;
  expected: number;
  relError: number;
  /** Kinetic energy left after settling, relative to the work F·δ/2 stored by the load. */
  residualKeRatio: number;
  wallMsPerSimSecond: number;
}

/**
 * Three-point bend, force-controlled: rollers under x = ±50 mm, a center load F (ramped in over
 * 0.25 s) on the middle segment. Requires an odd segment count so a segment sits at x = 0.
 */
export function threePointBend(cfg: RunConfig, force = 10, seconds = 1.5): BendResult {
  if (cfg.segments % 2 === 0) throw new Error('use an odd segment count');
  const ctx = makeWorld(cfg);
  try {
    addRoller(ctx, -SPAN / 2, 0, 'fixed', true);
    addRoller(ctx, SPAN / 2, 0, 'fixed', true);
    const stick = addStick(ctx, {
      segments: cfg.segments,
      bendInertiaScale: cfg.bendInertiaScale ?? 1,
      center: v3(0, S.thickness / 2, 0),
      group: 1,
      dampingRatio: 0.7,
    });
    const mid = centerSegment(stick);
    let stable = true;
    const wall = stepFor(ctx, seconds, (t) => {
      const ramp = Math.min(1, t / 0.25);
      ctx.world.setForce(mid, v3(0, -ctx.u.force(force * ramp), 0));
      if (stable && !finiteAndBounded(ctx, stick)) stable = false;
    });
    const expected = threePointDeflection(force, SPAN, EI);
    const deflection = stable ? midDeflection(ctx, stick) : Number.NaN;
    return {
      stable,
      deflection,
      expected,
      relError: (deflection - expected) / expected,
      residualKeRatio: stable ? kineticEnergy(ctx, stick) / ((force * expected) / 2) : Number.NaN,
      wallMsPerSimSecond: wall / seconds,
    };
  } finally {
    ctx.world.dispose();
  }
}

export interface ReleaseResult {
  stable: boolean;
  heldDeflection: number;
  storedModel: number;
  storedTheory: number;
  peakKe: number;
  peakKeRatio: number;
  peakCenterSpeed: number;
  peakSpin: number;
  comRise: number;
  wallMsPerSimSecond: number;
  /** All final segment positions, for determinism comparisons. */
  finalState: number[];
}

/**
 * Displacement-controlled bend held by three points (two rollers below, one kinematic roller
 * pressing down at the center by `pressDepth`), then the +x roller is removed.
 */
export function release(cfg: RunConfig, pressDepth = 0.005): ReleaseResult {
  const ctx = makeWorld(cfg);
  const { u } = ctx;
  try {
    addRoller(ctx, -SPAN / 2, 0, 'fixed', true);
    const right = addRoller(ctx, SPAN / 2, 0, 'fixed', true);
    const press = addRoller(ctx, 0, S.thickness + 0.0005, 'kinematic', false);
    const stick = addStick(ctx, {
      segments: cfg.segments,
      bendInertiaScale: cfg.bendInertiaScale ?? 1,
      center: v3(0, S.thickness / 2, 0),
      group: 1,
      dampingRatio: 0.05,
      restitution: S.restitution,
    });
    const pressStart = S.thickness + 0.0005 + SUPPORT_RADIUS;
    const pressEnd = S.thickness - pressDepth + SUPPORT_RADIUS;
    let stable = true;
    const lowerFor = 0.4;
    const holdFor = 0.6;
    let wall = stepFor(ctx, lowerFor + holdFor, (t) => {
      const a = Math.min(1, t / lowerFor);
      ctx.world.moveKinematic(press, v3(0, u.length(pressStart + (pressEnd - pressStart) * a), 0));
      if (stable && !finiteAndBounded(ctx, stick)) stable = false;
    });
    const heldDeflection = stable ? midDeflection(ctx, stick) : Number.NaN;
    const storedModel = stable ? springEnergy(ctx, stick) : Number.NaN;
    const comBefore = comY(ctx, stick);

    ctx.world.removeBody(right);
    let peakKe = 0;
    let peakCenterSpeed = 0;
    let peakSpin = 0;
    let peakCom = comBefore;
    const mid = centerSegment(stick);
    const releaseFor = 0.5;
    wall += stepFor(ctx, releaseFor, () => {
      if (!stable) return;
      if (!finiteAndBounded(ctx, stick, 5)) {
        stable = false;
        return;
      }
      peakKe = Math.max(peakKe, kineticEnergy(ctx, stick));
      const v = ctx.world.linearVelocity(mid);
      peakCenterSpeed = Math.max(peakCenterSpeed, u.toMeters(Math.hypot(v.x, v.y, v.z)));
      const w = ctx.world.angularVelocity(mid);
      peakSpin = Math.max(peakSpin, Math.hypot(w.x, w.y, w.z));
      peakCom = Math.max(peakCom, comY(ctx, stick));
    });
    const finalState = stick.ids.flatMap((id) => {
      const p = ctx.world.position(id);
      const q = ctx.world.rotation(id);
      return [p.x, p.y, p.z, q.x, q.y, q.z, q.w];
    });
    return {
      stable,
      heldDeflection,
      storedModel,
      storedTheory: threePointStoredEnergy(pressDepth, SPAN, EI),
      peakKe: stable ? peakKe : Number.NaN,
      peakKeRatio: stable ? peakKe / storedModel : Number.NaN,
      peakCenterSpeed,
      peakSpin,
      comRise: peakCom - comBefore,
      wallMsPerSimSecond: wall / (lowerFor + holdFor + releaseFor),
      finalState,
    };
  } finally {
    ctx.world.dispose();
  }
}

function comY(ctx: Ctx, stick: Stick): number {
  return stick.ids.reduce((sum, id) => sum + siPos(ctx, id).y, 0) / stick.ids.length;
}

export interface CreepResult {
  stable: boolean;
  /** Displacement of the stick's center along its axis over the measurement window (m). */
  creep: number;
  window: number;
}

/** A straight stick resting on a 15° incline (tan 15° = 0.27 < μs = 0.4): should not slide. */
export function inclineCreep(cfg: RunConfig, angleDeg = 15, window = 5): CreepResult {
  const ctx = makeWorld(cfg);
  try {
    const q = quatAxisAngle(Z_AXIS, (angleDeg * Math.PI) / 180);
    const groundHalf = v3(0.3, 0.01, 0.1);
    addFixed(ctx, v3(0, 0, 0), groundHalf, q);
    const center = rotate(q, v3(0, groundHalf.y + S.thickness / 2 + 0.00005, 0));
    const stick = addStick(ctx, {
      segments: cfg.segments,
      bendInertiaScale: cfg.bendInertiaScale ?? 1,
      center,
      rotation: q,
      group: 1,
      dampingRatio: 0.7,
    });
    let stable = true;
    const check = () => {
      if (stable && !finiteAndBounded(ctx, stick)) stable = false;
    };
    stepFor(ctx, 0.5, check);
    const axis = rotate(q, v3(1, 0, 0));
    const along = () => {
      const p = siPos(ctx, centerSegment(stick));
      return p.x * axis.x + p.y * axis.y + p.z * axis.z;
    };
    const before = along();
    stepFor(ctx, window, check);
    return { stable, creep: stable ? along() - before : Number.NaN, window };
  } finally {
    ctx.world.dispose();
  }
}

export interface HeldCreepResult {
  pullFraction: number;
  pull: number;
  /** Elastic shift in the first 0.5 s after the pull is applied (m). */
  shift: number;
  /** Further displacement over the following `window` seconds (m): creep or slip. */
  creep: number;
  window: number;
  /** Moved more than 1 mm, or left the scene. */
  slipped: boolean;
}

/**
 * The stick-bomb case: a bent stick held only by friction at three contacts with large normal
 * forces. After holding a 5 mm press, pull the stick along its axis with a fraction of the
 * estimated friction capacity μ·(P + P/2 + P/2), P = 48·EI·δ/L³, and measure the drift.
 */
export function heldBendCreep(cfg: RunConfig, pullFraction: number, window = 5): HeldCreepResult {
  const ctx = makeWorld(cfg);
  const { u } = ctx;
  const pressDepth = 0.005;
  try {
    addRoller(ctx, -SPAN / 2, 0, 'fixed', true);
    addRoller(ctx, SPAN / 2, 0, 'fixed', true);
    const press = addRoller(ctx, 0, S.thickness + 0.0005, 'kinematic', false);
    const stick = addStick(ctx, {
      segments: cfg.segments,
      bendInertiaScale: cfg.bendInertiaScale ?? 1,
      center: v3(0, S.thickness / 2, 0),
      group: 1,
      dampingRatio: 0.7,
    });
    const pressStart = S.thickness + 0.0005 + SUPPORT_RADIUS;
    const pressEnd = S.thickness - pressDepth + SUPPORT_RADIUS;
    let left = false;
    const check = () => {
      if (!left && !finiteAndBounded(ctx, stick)) left = true;
    };
    stepFor(ctx, 0.8, (t) => {
      const a = Math.min(1, t / 0.4);
      ctx.world.moveKinematic(press, v3(0, u.length(pressStart + (pressEnd - pressStart) * a), 0));
      check();
    });
    const pressForce = (48 * EI * pressDepth) / SPAN ** 3;
    const capacity = S.staticFriction * 2 * pressForce;
    const pull = capacity * pullFraction;
    for (const id of stick.ids) ctx.world.setForce(id, v3(u.force(pull / stick.ids.length), 0, 0));
    const x = () => siPos(ctx, centerSegment(stick)).x;
    const x0 = x();
    stepFor(ctx, 0.5, check);
    const x1 = x();
    stepFor(ctx, window, check);
    const x2 = x();
    const shift = left ? Number.NaN : x1 - x0;
    const creep = left ? Number.NaN : x2 - x1;
    return { pullFraction, pull, shift, creep, window, slipped: left || Math.abs(x2 - x0) > 0.001 };
  } finally {
    ctx.world.dispose();
  }
}

export interface PileResult {
  bodies: number;
  stable: boolean;
  wallMsPerSimSecond: number;
  wallMsPerSubstep: number;
  finalKe: number;
}

/** Performance: `sticks` segmented sticks in crossed layers dropped onto the ground. */
export function pile(cfg: RunConfig, sticks = 20, seconds = 2): PileResult {
  const ctx = makeWorld(cfg);
  try {
    addFixed(ctx, v3(0, -0.01, 0), v3(0.3, 0.01, 0.3));
    const all: Stick[] = [];
    const perLayer = 5;
    for (let i = 0; i < sticks; i++) {
      const layer = Math.floor(i / perLayer);
      const slot = (i % perLayer) - (perLayer - 1) / 2;
      const alongX = layer % 2 === 0;
      const rotation = alongX ? undefined : quatAxisAngle(v3(0, 1, 0), Math.PI / 2);
      const y = 0.0002 + S.thickness / 2 + layer * (S.thickness + 0.002);
      const center = alongX ? v3(0, y, slot * 0.02) : v3(slot * 0.02, y, 0);
      all.push(
        addStick(ctx, {
          segments: cfg.segments,
          bendInertiaScale: cfg.bendInertiaScale ?? 1,
          center,
          ...(rotation ? { rotation } : {}),
          group: i + 1,
          dampingRatio: 0.3,
          restitution: S.restitution,
        }),
      );
    }
    stepFor(ctx, 0.2); // warm-up: initial contacts form
    const wall = stepFor(ctx, seconds);
    const stable = all.every((s) => finiteAndBounded(ctx, s));
    const frames = Math.round(seconds / cfg.dt);
    return {
      bodies: sticks * cfg.segments,
      stable,
      wallMsPerSimSecond: wall / seconds,
      wallMsPerSubstep: wall / (frames * cfg.substeps),
      finalKe: stable ? all.reduce((sum, s) => sum + kineticEnergy(ctx, s), 0) : Number.NaN,
    };
  } finally {
    ctx.world.dispose();
  }
}

export interface JointResult {
  stable: boolean;
  /** Static joint angle divided by the spring's analytic angle M/k (1 = exact stiffness). */
  complianceRatio: number;
}

/**
 * One joint in isolation: a fixed segment and a dynamic segment of a 9-segment standard stick,
 * no gravity, a constant force F on the free segment's center. Exact static angle is F·(ℓ/2)/k.
 */
export function jointStiffness(cfg: RunConfig, force = 0.1, seconds = 1): JointResult {
  const ctx = makeWorld({ ...cfg, segments: 9 }, false);
  const { u, world } = ctx;
  try {
    const n = 9;
    const segLength = S.length / n;
    const segMass = stickMass(S) / n;
    const iz = ((segMass * (segLength ** 2 + S.thickness ** 2)) / 12) * (cfg.bendInertiaScale ?? 1);
    const half = v3(u.length(segLength / 2), u.length(S.thickness / 2), u.length(S.width / 2));
    const common = {
      friction: 0,
      restitution: 0,
      shape: { type: 'box', halfExtents: half } as const,
    };
    const a = world.addBody({
      ...common,
      kind: 'fixed',
      position: v3(0, 0, 0),
      chain: { group: 1, index: 0 },
    });
    const b = world.addBody({
      ...common,
      kind: 'dynamic',
      position: v3(u.length(segLength), 0, 0),
      mass: u.mass(segMass),
      ...(cfg.bendInertiaScale && cfg.bendInertiaScale !== 1
        ? {
            inertia: v3(
              u.torque((segMass * (S.thickness ** 2 + S.width ** 2)) / 12),
              u.torque((segMass * (segLength ** 2 + S.width ** 2)) / 12),
              u.torque(iz),
            ),
          }
        : {}),
      chain: { group: 1, index: 1 },
    });
    const k = EI / segLength;
    world.addHinge({
      a,
      b,
      anchorA: v3(u.length(segLength / 2), 0, 0),
      anchorB: v3(-u.length(segLength / 2), 0, 0),
      axis: Z_AXIS,
      stiffness: u.torque(k),
      damping: u.torque(2 * Math.sqrt(k * iz)),
    });
    world.setForce(b, v3(0, -u.force(force), 0));
    stepFor(ctx, seconds);
    const q = world.rotation(b);
    const theta = -2 * Math.atan2(q.z, q.w);
    const stable = Number.isFinite(theta);
    return { stable, complianceRatio: stable ? theta / ((force * segLength) / 2 / k) : Number.NaN };
  } finally {
    world.dispose();
  }
}

export interface RestResult {
  stable: boolean;
  /** How far the stick's centerline over the supports sank in `seconds` (m); < 0.1 mm is fine. */
  sink: number;
}

/** A straight, unloaded stick resting on the two rollers under gravity only. */
export function restOnRollers(cfg: RunConfig, seconds = 1): RestResult {
  const ctx = makeWorld(cfg);
  try {
    addRoller(ctx, -SPAN / 2, 0, 'fixed', true);
    addRoller(ctx, SPAN / 2, 0, 'fixed', true);
    const stick = addStick(ctx, {
      segments: cfg.segments,
      center: v3(0, S.thickness / 2, 0),
      group: 1,
      dampingRatio: 0.7,
      bendInertiaScale: cfg.bendInertiaScale ?? 1,
    });
    const ySupport = () =>
      (centerlineY(ctx, stick, -SPAN / 2) + centerlineY(ctx, stick, SPAN / 2)) / 2;
    const before = S.thickness / 2;
    let stable = true;
    stepFor(ctx, seconds, () => {
      if (stable && !finiteAndBounded(ctx, stick)) stable = false;
    });
    return { stable, sink: stable ? before - ySupport() : Number.NaN };
  } finally {
    ctx.world.dispose();
  }
}
