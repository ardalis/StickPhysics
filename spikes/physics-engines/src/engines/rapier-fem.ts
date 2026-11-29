// Rapier FEM soft-body variant: the stick is one tetrahedral soft body (corotational linear
// elasticity, FEM solver: one linear system per substep, so stiffness does not depend on the
// iteration count). Rests on two rigid rollers; the center load F is spread over the particles
// of the mid-length slice and compared with the three-point-bend formula.
import R from '@dimforge/rapier3d-compat';
import {
  GRAVITY,
  STANDARD_STICK as S,
  Units,
  bendingStiffness,
  stickMass,
  threePointDeflection,
  type UnitScale,
} from '../model.ts';

export interface FemConfig {
  scale: UnitScale;
  dt: number;
  substeps: number;
  /** Particles along length, thickness, width. */
  resolution: [number, number, number];
}

export interface FemBendResult {
  stable: boolean;
  deflection: number;
  expected: number;
  relError: number;
  wallMsPerSimSecond: number;
  particles: number;
}

let ready: Promise<void> | undefined;
export function initRapierFem(): Promise<void> {
  ready ??= R.init();
  return ready;
}

const SPAN = 0.1;
const ROLLER_R = 0.003;

export function femThreePointBend(cfg: FemConfig, force = 10, seconds = 1.5): FemBendResult {
  if (cfg.resolution[0] % 2 === 0) throw new Error('use an odd particle count along the length');
  const u = new Units(cfg.scale);
  const world = new R.World({ x: 0, y: -u.length(GRAVITY), z: 0 });
  try {
    world.timestep = cfg.dt / cfg.substeps;
    world.lengthUnit = u.length(0.01);
    for (const x of [-SPAN / 2, SPAN / 2]) {
      const body = world.createRigidBody(
        R.RigidBodyDesc.fixed().setTranslation(u.length(x), -u.length(ROLLER_R), 0),
      );
      world.createCollider(
        R.ColliderDesc.capsule(u.length(0.008), u.length(ROLLER_R))
          .setRotation({ x: Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 })
          .setFriction(S.staticFriction),
        body,
      );
    }
    const [nx, ny, nz] = cfg.resolution;
    const desc = R.SoftBodyDesc.cuboid(
      { x: 0, y: u.length(S.thickness / 2), z: 0 },
      { x: u.length(S.length / 2), y: u.length(S.thickness / 2), z: u.length(S.width / 2) },
      nx,
      ny,
      nz,
    );
    const material = new R.SoftBodyMaterial();
    // Pa = N/m² → (M/L)/s²
    material.youngModulus = (S.youngsModulus * cfg.scale.massPerKg) / cfg.scale.lengthPerMeter;
    material.poissonRatio = 0.3;
    material.elasticDampingRatio = 0.7;
    desc.setMaterial(material);
    desc.setCellModel(R.SoftBodyCellModel.Corotational);
    desc.setSolver(R.SoftBodySolver.Fem);
    desc.setMass(u.mass(stickMass(S)));
    desc.setCanSleep(false);
    const soft = world.createSoftBody(desc);
    const frames = Math.round(seconds / cfg.dt);
    const n = soft.numParticles();
    const rest = soft.particlePositions();
    const sliceHalfWidth = u.length(S.length / (nx - 1)) / 2;
    const nearX = (positions: Float32Array, x: number) => {
      const ids: number[] = [];
      for (let i = 0; i < n; i++) {
        if (Math.abs(positions[3 * i]! - u.length(x)) <= sliceHalfWidth * 0.5) ids.push(i);
      }
      return ids;
    };
    const loaded = nearX(rest, 0);
    let stable = true;
    const start = performance.now();
    for (let f = 0; f < frames; f++) {
      const ramp = Math.min(1, ((f + 1) * cfg.dt) / 0.25);
      soft.resetForces(true);
      const each = u.force((force * ramp) / loaded.length);
      for (const i of loaded) soft.addParticleForce(i, { x: 0, y: -each, z: 0 }, true);
      for (let s = 0; s < cfg.substeps; s++) world.step();
      if (f % 10 === 0) {
        const p = soft.particlePositions();
        if (!p.every((c) => Number.isFinite(c) && Math.abs(c) < u.length(1))) {
          stable = false;
          break;
        }
      }
    }
    const wall = performance.now() - start;
    const p = soft.particlePositions();
    // Mean height of the particles in the slice nearest x (by rest position), interpolated
    // linearly between the two slices around x when x is not on a slice.
    const restSliceX = (i: number) => u.toMeters(rest[3 * i]!);
    const heightAt = (x: number) => {
      const pitch = S.length / (nx - 1);
      const k = (x + S.length / 2) / pitch;
      const k0 = Math.floor(k);
      const t = k - k0;
      const sliceMean = (slice: number) => {
        const sx = -S.length / 2 + slice * pitch;
        let sum = 0;
        let count = 0;
        for (let i = 0; i < n; i++) {
          if (Math.abs(restSliceX(i) - sx) < pitch * 0.25) {
            sum += p[3 * i + 1]!;
            count++;
          }
        }
        return u.toMeters(sum / count);
      };
      return t < 1e-9 ? sliceMean(k0) : sliceMean(k0) * (1 - t) + sliceMean(k0 + 1) * t;
    };
    const deflection = stable
      ? (heightAt(-SPAN / 2) + heightAt(SPAN / 2)) / 2 - heightAt(0)
      : Number.NaN;
    const expected = threePointDeflection(force, SPAN, bendingStiffness(S));
    return {
      stable,
      deflection,
      expected,
      relError: (deflection - expected) / expected,
      wallMsPerSimSecond: wall / seconds,
      particles: n,
    };
  } finally {
    world.free();
  }
}
