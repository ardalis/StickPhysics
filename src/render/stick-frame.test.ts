// The stick render loop's per-frame work (#36), as `syncViews` in scene.ts does it, on real Jolt
// sticks: the packed pose read (`readSegmentPoses` → `setPoseBuffer` / `colorizeBuffer`) must
// draw exactly what the object path (`segmentPoses()` → `setPoses` / `colorize`) drew, the cheap
// bounding sphere must contain every vertex, and the frame must allocate nothing.
import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { addVec3, multiplyQuat, quatFromAxisAngle, rotateVec3, scaleVec3, vec3 } from '../sim/math';
import { createStick, type SegmentedStick } from '../sim/stick-body';
import { DEFAULT_STICK } from '../sim/stick-definition';
import { stressRatioPerRadian } from '../sim/tension';
import { stepFor } from '../sim/testing/helpers';
import { PhysicsWorld } from '../sim/world';
import {
  SEGMENT_POSE_STRIDE,
  StickCurve,
  StickMeshDeformer,
  buildStickMeshTemplate,
  deformStickMesh,
  packPoses,
  type PoseLike,
  type StickMeshTemplate,
} from './stick-curve';
import { SegmentPoseInterpolator } from './pose-interpolation';
import { TensionColorizer, type TensionStops } from './tension-colors';
import { heapGrowthPerCall } from './testing/heap';

const SCALE = 0.01; // cm → m, as the scene does
const STOPS: TensionStops = { relaxed: [0.8, 0.7, 0.5], half: [1, 0.5, 0], full: [1, 0, 0] };

const worlds: PhysicsWorld[] = [];
afterEach(() => {
  for (const world of worlds.splice(0)) world.dispose();
});

/** A stick falling, tilted off every axis and bending towards a rest shape. */
function movingStick(torsion = false): SegmentedStick {
  const world = new PhysicsWorld({ gravity: vec3(0, -981, 0) });
  worlds.push(world);
  const stick = createStick(world, DEFAULT_STICK, {
    position: vec3(1, 20, -2),
    rotation: quatFromAxisAngle(vec3(0.3, 1, 0.2), 0.7),
    sim: { torsion },
  });
  stick.setRestAngles(stick.joints.map((_, i) => 0.04 * (i + 1)));
  stepFor(world, 0.05);
  return stick;
}

/** One stick view's buffers, as `addStickView` builds them. */
function view(stick: SegmentedStick) {
  const p = stick.params;
  const template = buildStickMeshTemplate({
    length: p.length,
    segmentLength: p.segmentLength,
    thickness: 2 * p.segmentHalfExtents.y,
    width: 2 * p.segmentHalfExtents.z,
    endRadius: p.endRadius,
  });
  const floats = () => new Float32Array(template.vertexCount * 3);
  return {
    template,
    deformer: new StickMeshDeformer(template, p.segmentLength),
    colorizer: new TensionColorizer(
      template.ringS,
      template.vertexRing,
      p.segmentLength,
      stressRatioPerRadian(p),
      STOPS,
    ),
    poses: new Float64Array(stick.segmentCount * SEGMENT_POSE_STRIDE),
    positions: floats(),
    normals: floats(),
    colors: floats(),
    sphere: new THREE.Sphere(),
  };
}
type View = ReturnType<typeof view>;

/**
 * The frame before #36: pose objects, and three.js's bounding sphere over every vertex. (Since
 * #36 `setPoses` packs the objects and runs `setPoseBuffer`, so for the mesh this checks the
 * pose read; the deformer's maths is checked against `StickCurve` below and in
 * stick-curve.test.ts. `colorize` still has its own loop over the objects.)
 */
function objectFrame(stick: SegmentedStick, v: View, geometry: THREE.BufferGeometry) {
  const poses = stick.segmentPoses();
  v.deformer.setPoses(poses);
  v.deformer.deform(SCALE, v.positions, v.normals);
  v.colorizer.colorize(poses, v.colors);
  geometry.computeBoundingSphere();
}

/** The frame since #36, as `syncViews` runs it. */
function bufferFrame(stick: SegmentedStick, v: View) {
  const count = stick.readSegmentPoses(v.poses);
  v.deformer.setPoseBuffer(v.poses, count);
  v.deformer.deform(SCALE, v.positions, v.normals);
  v.colorizer.colorizeBuffer(v.poses, count, v.colors);
  v.deformer.boundingSphere(SCALE, v.sphere);
}

function geometryFor(v: View): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(v.positions, 3));
  return geometry;
}

describe('stick render frame from packed poses (#36)', () => {
  it.each([
    ['hinge joints', false],
    ['twisting joints', true],
  ])('draws exactly what the pose-object path drew (%s)', (_name, torsion) => {
    const stick = movingStick(torsion);
    const before = view(stick);
    const after = view(stick);
    for (let frame = 0; frame < 3; frame++) {
      objectFrame(stick, before, geometryFor(before));
      bufferFrame(stick, after);
      expect(after.positions).toEqual(before.positions);
      expect(after.normals).toEqual(before.normals);
      expect(after.colors).toEqual(before.colors);
      expect(Array.from(after.colorizer.jointRatios)).toEqual(
        Array.from(before.colorizer.jointRatios),
      );
      // And the independent reference: a new StickCurve per frame, as before #31.
      const reference = { positions: after.positions.slice(), normals: after.normals.slice() };
      deformStickMesh(
        after.template,
        new StickCurve(stick.segmentPoses(), stick.params.segmentLength),
        SCALE,
        reference.positions,
        reference.normals,
      );
      for (const key of ['positions', 'normals'] as const) {
        after[key].forEach((value, i) => {
          // A few float32 ulps: the two paths round their intermediate doubles differently.
          expect(Math.abs(value - reference[key][i]!)).toBeLessThan(1e-6);
        });
      }
      stepFor(stick.world, 0.02);
    }
  });

  it('rejects a pose buffer shorter than the pose count', () => {
    const stick = movingStick();
    const v = view(stick);
    const short = new Float64Array(stick.segmentCount * SEGMENT_POSE_STRIDE - 1);
    expect(() => v.deformer.setPoseBuffer(short, stick.segmentCount)).toThrow(RangeError);
    expect(() => v.colorizer.colorizeBuffer(short, stick.segmentCount, v.colors)).toThrow(
      RangeError,
    );
    expect(() => v.deformer.setPoseBuffer(v.poses, 0)).toThrow(RangeError);
  });
});

/** Poses of a chain bent by `angles` at its joints and turned by `base`. */
function chain(
  segmentLength: number,
  angles: readonly number[],
  base = quatFromAxisAngle(vec3(0.2, 1, 0.4), 0.9),
): PoseLike[] {
  const poses: PoseLike[] = [];
  let joint = vec3(3, 1, -4);
  let total = 0;
  for (let i = 0; i <= angles.length; i++) {
    total += i === 0 ? 0 : angles[i - 1]!;
    // Bend about z and twist a little about x, so the curve leaves every plane.
    const rotation = multiplyQuat(
      base,
      multiplyQuat(
        quatFromAxisAngle(vec3(0, 0, 1), total),
        quatFromAxisAngle(vec3(1, 0, 0), 0.1 * i),
      ),
    );
    const axis = rotateVec3(rotation, vec3(1, 0, 0));
    poses.push({ position: addVec3(joint, scaleVec3(axis, segmentLength / 2)), rotation });
    joint = addVec3(joint, scaleVec3(axis, segmentLength));
  }
  return poses;
}

/** Largest cross-section radius of `template`'s vertices (see `boundingSphere`). */
function crossSectionRadius(template: StickMeshTemplate): number {
  let r = 0;
  for (let v = 0; v < template.vertexCount; v++) {
    r = Math.max(r, Math.hypot(template.offsets[2 * v]!, template.offsets[2 * v + 1]!));
  }
  return r;
}

describe('StickMeshDeformer.boundingSphere (#36)', () => {
  const stick = () => movingStick();

  it('contains every vertex and is at most one cross-section radius looser than three.js', () => {
    const s = stick();
    const v = view(s);
    const l = s.params.segmentLength;
    const joints = s.segmentCount - 1;
    const cases: PoseLike[][] = [
      s.segmentPoses(),
      chain(l, Array(joints).fill(0)),
      chain(l, Array(joints).fill(0.2)),
      chain(
        l,
        Array.from({ length: joints }, (_, i) => 0.3 * Math.sin(i)),
      ),
      // Folded far beyond any real stick: the curve overshoots its joints between them.
      chain(l, Array(joints).fill(0.9)),
      // Folded back on itself: opposed axes make the deformer use its fallback frames.
      [
        { position: vec3(-l / 2, 0, 0), rotation: quatFromAxisAngle(vec3(0, 0, 1), 0) },
        { position: vec3(-l / 2, 0.3, 0), rotation: quatFromAxisAngle(vec3(0, 1, 0), Math.PI) },
      ],
    ];
    const geometry = geometryFor(v);
    const margin = crossSectionRadius(v.template) * SCALE;
    for (const poses of cases) {
      for (const scale of [SCALE, 1]) {
        v.deformer.setPoses(poses);
        v.deformer.deform(scale, v.positions, v.normals);
        v.deformer.boundingSphere(scale, v.sphere);
        const c = v.sphere.center;
        let farthest = 0;
        for (let i = 0; i < v.template.vertexCount; i++) {
          const d = Math.hypot(
            v.positions[3 * i]! - c.x,
            v.positions[3 * i + 1]! - c.y,
            v.positions[3 * i + 2]! - c.z,
          );
          farthest = Math.max(farthest, d);
        }
        // Float32 vertex positions round by ~1e-7 relative to the doubles the sphere uses.
        expect(farthest).toBeLessThanOrEqual(v.sphere.radius * (1 + 1e-6));
        geometry.getAttribute('position').needsUpdate = true;
        geometry.computeBoundingSphere();
        const tight = geometry.boundingSphere!;
        expect(v.sphere.radius).toBeLessThanOrEqual(
          (tight.radius + (margin * scale) / SCALE) * (1 + 1e-6),
        );
      }
    }
  });

  it('computes the frames itself when called before deform, with the same result', () => {
    const s = stick();
    const a = view(s);
    const b = view(s);
    const count = s.readSegmentPoses(a.poses);
    a.deformer.setPoseBuffer(a.poses, count);
    a.deformer.boundingSphere(SCALE, a.sphere); // before deform
    b.deformer.setPoseBuffer(a.poses, count);
    b.deformer.deform(SCALE, b.positions, b.normals);
    b.deformer.boundingSphere(SCALE, b.sphere);
    expect(a.sphere.equals(b.sphere)).toBe(true);
    expect(() => new StickMeshDeformer(a.template, 1).boundingSphere(1, a.sphere)).toThrow(
      /setPoses/,
    );
  });

  it('follows new poses', () => {
    const s = stick();
    const v = view(s);
    const poses = chain(s.params.segmentLength, Array(s.segmentCount - 1).fill(0));
    const packed = new Float64Array(poses.length * SEGMENT_POSE_STRIDE);
    packPoses(poses, packed);
    v.deformer.setPoseBuffer(packed, poses.length);
    v.deformer.boundingSphere(1, v.sphere);
    const first = v.sphere.center.clone();
    for (let i = 0; i < poses.length; i++) packed[i * SEGMENT_POSE_STRIDE + 1]! += 5; // up 5 cm
    v.deformer.setPoseBuffer(packed, poses.length);
    v.deformer.boundingSphere(1, v.sphere);
    expect(v.sphere.center.y - first.y).toBeCloseTo(5, 9);
  });
});

describe('stick render frame allocations (#36)', () => {
  // Bytes per call. #31's deformer test uses the same bound; one pose object alone is ~30 bytes,
  // and the old frame makes 4N + 1 of them (37 for N = 9).
  const BOUND = 100;
  const CALLS = 2000;
  const measure = (run: () => void) => {
    for (let i = 0; i < 5000; i++) run(); // let the JIT optimize the path
    const bytes = heapGrowthPerCall(run, CALLS);
    expect(Number.isNaN(bytes)).toBe(false);
    return bytes;
  };

  it('reads poses without allocating, where segmentPoses() allocates past the bound', () => {
    const stick = movingStick();
    const buffer = new Float64Array(stick.segmentCount * SEGMENT_POSE_STRIDE);
    expect(measure(() => stick.readSegmentPoses(buffer))).toBeLessThan(BOUND);
    // The same harness sees the old read: the bound would catch a regression to it.
    expect(measure(() => stick.segmentPoses())).toBeGreaterThan(BOUND);
  });

  it('runs a whole stick frame without allocating, where the old frame allocates past it', () => {
    const stick = movingStick();
    const after = view(stick);
    const before = view(stick);
    const geometry = geometryFor(before);
    expect(measure(() => bufferFrame(stick, after))).toBeLessThan(BOUND);
    expect(measure(() => objectFrame(stick, before, geometry))).toBeGreaterThan(BOUND);
  });

  it('runs an interpolated stick frame (#30) without allocating', () => {
    const stick = movingStick();
    const v = view(stick);
    const interpolator = new SegmentPoseInterpolator(stick.segmentCount);
    let call = 0;
    const frame = () => {
      call++;
      // A new physics frame every 5 display frames, as at 0.05×, so swaps and blends both run.
      const count = interpolator.update(stick, Math.floor(call / 5), (call % 5) / 5);
      v.deformer.setPoseBuffer(interpolator.output, count);
      v.deformer.deform(SCALE, v.positions, v.normals);
      v.colorizer.colorizeBuffer(interpolator.output, count, v.colors);
      v.deformer.boundingSphere(SCALE, v.sphere);
    };
    expect(measure(frame)).toBeLessThan(BOUND);
  });
});
