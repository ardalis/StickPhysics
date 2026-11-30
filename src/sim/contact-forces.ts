/**
 * Per-contact forces and friction utilization (#13), read from the contact solver's own impulses.
 *
 * Jolt keeps, for every contact manifold, the impulses its solver applied in the last step, so it
 * can warm-start the next one. `PhysicsSystem::SaveState(…, EStateRecorderState_Contacts)` writes
 * that cache, and this module parses it through a `StateRecorderJS`. That gives the exact numbers
 * Jolt used: no contact listener (Jolt allows one, and `ContactCounter` has it), and no estimate.
 *
 * Jolt (1.1.2) applies friction **per manifold**, at the centre of its contact points: a 2D linear
 * impulse clamped to μ·Σλₙ, and an angular (twisting) impulse about the normal clamped to
 * μ·Σ dᵢ·λₙᵢ (dᵢ = point distance from that centre). So the friction utilization of a contact is
 * |λ_friction| / (μ·Σλₙ), and a contact sits at 1 while it slides.
 *
 * Layout per manifold (all little-endian, from Jolt's `ContactConstraintManager.cpp`): SubShapeID
 * pair (body 1, sub-shape 1, body 2, sub-shape 2: 4 × u32), contact point count (u16), normal in
 * body 2's frame (3 × f32), linear friction λ (2 × f32), angular friction λ (f32), then per point
 * the positions on body 1 and 2 relative to their centres of mass in their frames (2 × 3 × f32)
 * and the non-penetration λ (f32). `contact-forces.test.ts` pins this against known loads, so a
 * Jolt upgrade that changes it fails loudly.
 *
 * Impulses are per substep; forces are impulse / substep time. Sim units (kg·cm/s²) unless the
 * name says N. Costs one state save per call (a few hundred bytes per contact): call it a few
 * times a second for the overlay, not every substep.
 */
import { readQuat, readVec3 } from './jolt-memory';
import { addVec3, lengthVec3, rotateVec3, vec3, type Vec3 } from './math';
import { forceFromSim } from './units';
import type { PhysicsWorld, SimBody } from './world';

/** A contact counts as near slipping at or above this utilization. */
export const NEAR_SLIP_UTILIZATION = 0.9;
/** Contacts carrying less than this share of the largest normal force are not summarised. */
export const LOAD_BEARING_SHARE = 0.01;

/** One contact manifold between two bodies, as the solver left it after the last step. */
export interface ContactReading {
  /** Body 1 and body 2 of the manifold (undefined if not in the world's body list). */
  readonly body1: SimBody | undefined;
  readonly body2: SimBody | undefined;
  /** Contact normal, world frame, pointing from body 1 to body 2. */
  readonly normal: Vec3;
  /** Contact points on body 1, world frame, cm. */
  readonly points: readonly Vec3[];
  /** Centre of the contact points (where friction applies), world frame, cm. */
  readonly center: Vec3;
  /** Σ normal force, sim force units (kg·cm/s²). 0 for a speculative contact not yet touching. */
  readonly normalForce: number;
  /** Magnitude of the linear friction force, sim force units. */
  readonly frictionForce: number;
  /** Magnitude of the twisting friction torque about the normal, sim torque units. */
  readonly frictionTorque: number;
  /** Combined friction coefficient √(μ₁μ₂) (Jolt's default rule, ADR 001). */
  readonly friction: number;
  /**
   * |F_t| / (μ·F_n): 0 = no friction needed, 1 = at the friction limit (sliding). 0 when the
   * contact carries no normal force.
   */
  readonly utilization: number;
  /** The same ratio for the twisting friction (0 for single-point contacts). */
  readonly angularUtilization: number;
}

/** Summary of {@link readContacts} for the overlay. */
export interface FrictionSummary {
  /** Load-bearing contacts (see {@link loadBearingForce}). */
  readonly loadedContacts: number;
  /** Highest linear {@link ContactReading.utilization} among them (0 if none). */
  readonly maxUtilization: number;
  /** Loaded contacts at or above {@link NEAR_SLIP_UTILIZATION}. */
  readonly nearSlipping: number;
  /**
   * The predicted holding threshold (#15): the lowest friction coefficient every dynamic body
   * (stick) could share with every load-bearing contact still holding under the current forces;
   * 0 if none needs friction. See {@link holdingFriction}.
   */
  readonly holdingFriction: number;
}

/**
 * Reads every contact manifold from the solver's cache (after the last {@link PhysicsWorld.step};
 * empty before the first). `bodies` maps Jolt body IDs back to {@link SimBody}; it defaults to
 * all of the world's bodies.
 */
export function readContacts(
  world: PhysicsWorld,
  bodies: readonly SimBody[] = world.allBodies(),
): ContactReading[] {
  const byId = new Map<number, SimBody>();
  for (const body of bodies) byId.set(body.jolt.GetID().GetIndexAndSequenceNumber(), body);
  const bytes = saveContactState(world);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const reader = new Reader(view);
  const h = world.substepDt;
  const readings: ContactReading[] = [];

  reader.u8(); // EStateRecorderState flags
  const pairs = reader.u32();
  for (let p = 0; p < pairs; p++) {
    reader.skip(8 + 24); // body pair key, cached delta position and rotation
    const manifolds = reader.u32();
    for (let m = 0; m < manifolds; m++) {
      const id1 = reader.u32();
      reader.skip(4);
      const id2 = reader.u32();
      reader.skip(4);
      const count = reader.u16();
      const localNormal = reader.vec3();
      const fx = reader.f32();
      const fy = reader.f32();
      const angular = reader.f32();
      const local1: Vec3[] = [];
      let lambdaN = 0;
      const lambdas: number[] = [];
      for (let i = 0; i < count; i++) {
        local1.push(reader.vec3());
        reader.skip(12); // position on body 2
        const l = reader.f32();
        lambdas.push(l);
        lambdaN += l;
      }
      const body1 = byId.get(id1);
      const body2 = byId.get(id2);
      readings.push(
        toReading(
          body1,
          body2,
          localNormal,
          local1,
          lambdas,
          lambdaN,
          Math.hypot(fx, fy),
          angular,
          h,
        ),
      );
    }
  }
  return readings;
}

/**
 * The smallest normal force that counts as load-bearing in `readings`:
 * {@link LOAD_BEARING_SHARE} of the largest. Contacts below it carry almost nothing (a resting
 * contact's jitter, or a sliver where a crossing straddles two segments), so their friction ratio
 * is noise: a 1 mN tangential wobble on a 0.1 mN contact reads as "slipping".
 */
export function loadBearingForce(readings: readonly ContactReading[]): number {
  let max = 0;
  for (const r of readings) max = Math.max(max, r.normalForce);
  return max * LOAD_BEARING_SHARE;
}

/** Counts and the worst utilization over `readings` (load-bearing contacts only). */
export function summarizeFriction(readings: readonly ContactReading[]): FrictionSummary {
  let loadedContacts = 0;
  let maxUtilization = 0;
  let nearSlipping = 0;
  let holding = 0;
  const minForce = loadBearingForce(readings);
  for (const r of readings) {
    if (r.normalForce <= 0 || r.normalForce < minForce) continue;
    loadedContacts++;
    maxUtilization = Math.max(maxUtilization, r.utilization);
    if (r.utilization >= NEAR_SLIP_UTILIZATION) nearSlipping++;
    holding = Math.max(holding, requiredFriction(r));
  }
  return { loadedContacts, maxUtilization, nearSlipping, holdingFriction: holding };
}

/**
 * The predicted holding threshold (#15) over the load-bearing contacts in `readings`: the lowest
 * friction coefficient μ that every dynamic body (every stick) could share with each of those
 * contacts still inside its friction cone, given the forces the solver found. A contact needs a
 * pair coefficient of at least |F_t|/F_n (its utilization × its current pair μ). Between two
 * dynamic bodies the pair is √(μ·μ) = μ. Against a kinematic body (a press point, a held stick)
 * of coefficient c it is √(c·μ), so μ ≥ (|F_t|/F_n)²/c. Contacts with **static** bodies (the
 * ground) are left out: the friction trigger keeps the stick–ground pair at the surface's value
 * (`DemoScene.friction`), so lowering stick friction does not loosen them.
 *
 * It predicts where slipping **starts**. Once a contact slips the forces redistribute, and the
 * structure may catch again: a woven bomb lets go completely only at about half this value
 * (`explosion.test.ts`). Assumes every stick has the same μ, counts a held (kinematic) stick as
 * fixed at its current coefficient, and checks linear friction only, not the twisting part.
 */
export function holdingFriction(readings: readonly ContactReading[]): number {
  return summarizeFriction(readings).holdingFriction;
}

function requiredFriction(r: ContactReading): number {
  const ratio = r.utilization * r.friction; // |F_t| / F_n
  if (!(ratio > 0)) return 0;
  const d1 = isDynamic(r.body1);
  const d2 = isDynamic(r.body2);
  if (d1 && d2) return ratio;
  if (!d1 && !d2) return 0; // no stick in it: stick friction does not change it
  const other = d1 ? r.body2 : r.body1;
  if (other === undefined || other.isRemoved || other.jolt.IsStatic()) return 0; // the ground
  const c = other.friction;
  return c > 0 ? (ratio * ratio) / c : Number.POSITIVE_INFINITY;
}

const isDynamic = (body: SimBody | undefined): boolean =>
  body !== undefined && !body.isRemoved && body.jolt.IsDynamic();

/** Normal force of a reading in newtons, for display. */
export const normalForceN = (r: ContactReading): number => forceFromSim(r.normalForce);

function toReading(
  body1: SimBody | undefined,
  body2: SimBody | undefined,
  localNormal: Vec3,
  local1: readonly Vec3[],
  lambdas: readonly number[],
  lambdaN: number,
  frictionLambda: number,
  angularLambda: number,
  h: number,
): ContactReading {
  const normal = body2 ? rotateVec3(readQuat(body2.jolt.GetRotation()), localNormal) : localNormal;
  const com1 = body1 ? readVec3(body1.jolt.GetCenterOfMassPosition()) : vec3(0, 0, 0);
  const rot1 = body1 ? readQuat(body1.jolt.GetRotation()) : { x: 0, y: 0, z: 0, w: 1 };
  const points = local1.map((p) => addVec3(com1, rotateVec3(rot1, p)));
  const n = Math.max(1, points.length);
  const center = vec3(
    points.reduce((s, p) => s + p.x, 0) / n,
    points.reduce((s, p) => s + p.y, 0) / n,
    points.reduce((s, p) => s + p.z, 0) / n,
  );
  // Jolt's twisting friction limit: μ·Σ dᵢ·λᵢ, dᵢ the in-plane distance from the centre.
  let leverLambda = 0;
  points.forEach((p, i) => {
    const d = vec3(p.x - center.x, p.y - center.y, p.z - center.z);
    const along = d.x * normal.x + d.y * normal.y + d.z * normal.z;
    const inPlane = vec3(d.x - along * normal.x, d.y - along * normal.y, d.z - along * normal.z);
    leverLambda += lengthVec3(inPlane) * lambdas[i]!;
  });
  const friction = Math.sqrt((body1?.friction ?? 0) * (body2?.friction ?? 0));
  const limit = friction * lambdaN;
  const angularLimit = friction * leverLambda;
  return {
    body1,
    body2,
    normal,
    points,
    center,
    normalForce: lambdaN / h,
    frictionForce: frictionLambda / h,
    frictionTorque: Math.abs(angularLambda) / h,
    friction,
    utilization: limit > 0 ? frictionLambda / limit : 0,
    angularUtilization: angularLimit > 0 ? Math.abs(angularLambda) / angularLimit : 0,
  };
}

/** The bytes of `SaveState(Contacts)`. */
function saveContactState(world: PhysicsWorld): Uint8Array {
  const J = world.jolt;
  let buffer = new Uint8Array(4096);
  let length = 0;
  const recorder = new J.StateRecorderJS();
  try {
    recorder.WriteBytes = (pointer: number, count: number) => {
      if (length + count > buffer.length) {
        const grown = new Uint8Array(Math.max(buffer.length * 2, length + count));
        grown.set(buffer.subarray(0, length));
        buffer = grown;
      }
      buffer.set(J.HEAPU8.subarray(pointer, pointer + count), length);
      length += count;
    };
    recorder.ReadBytes = () => {
      throw new Error('readContacts: the recorder is write-only');
    };
    recorder.IsEOF = () => false;
    recorder.IsFailed = () => false;
    world.system.SaveState(recorder, J.EStateRecorderState_Contacts);
  } finally {
    J.destroy(recorder);
  }
  return buffer.subarray(0, length);
}

/** Sequential little-endian reads with bounds checks (a format change fails loudly). */
class Reader {
  private offset = 0;
  constructor(private readonly view: DataView) {}

  private need(bytes: number): number {
    const at = this.offset;
    if (at + bytes > this.view.byteLength) {
      throw new Error('readContacts: unexpected end of Jolt contact state (format changed?)');
    }
    this.offset += bytes;
    return at;
  }

  skip(bytes: number): void {
    this.need(bytes);
  }

  u8(): number {
    return this.view.getUint8(this.need(1));
  }

  u16(): number {
    return this.view.getUint16(this.need(2), true);
  }

  u32(): number {
    return this.view.getUint32(this.need(4), true);
  }

  f32(): number {
    return this.view.getFloat32(this.need(4), true);
  }

  vec3(): Vec3 {
    const x = this.f32();
    const y = this.f32();
    return vec3(x, y, this.f32());
  }
}
