import { describe, expect, it } from 'vitest';
import {
  IDENTITY_QUAT,
  addVec3,
  crossVec3,
  dotVec3,
  lengthVec3,
  multiplyQuat,
  quatFromAxisAngle,
  rotateVec3,
  scaleVec3,
  subVec3,
  vec3,
  type Quat,
  type Vec3,
} from '../sim/math';
import {
  StickCurve,
  buildStickMeshTemplate,
  deformStickMesh,
  stickOutline,
  type PoseLike,
  type StickMeshShape,
} from './stick-curve';

// The standard stick in cm: 11.4 × 1.0 × 0.2, round ends of radius w/2, N = 9.
const N = 9;
const SHAPE: StickMeshShape = {
  length: 11.4,
  segmentLength: 11.4 / N,
  thickness: 0.2,
  width: 1,
  endRadius: 0.5,
};
const l = SHAPE.segmentLength;

/** Poses of a chain whose segment i is rotated by angles[0..i] about z, starting at the −x end. */
function chain(angles: readonly number[], base: Quat = IDENTITY_QUAT, origin = vec3(0, 0, 0)) {
  const poses: PoseLike[] = [];
  let joint = origin;
  let total = 0;
  for (let i = 0; i < N; i++) {
    total += i === 0 ? 0 : angles[i - 1]!;
    const local = quatFromAxisAngle(vec3(0, 0, 1), total);
    const rotation = multiplyQuat(base, local);
    const axis = rotateVec3(rotation, vec3(1, 0, 0));
    poses.push({ position: addVec3(joint, scaleVec3(axis, l / 2)), rotation });
    joint = addVec3(joint, scaleVec3(axis, l));
  }
  return poses;
}

const expectVec = (actual: Vec3, expected: Vec3, digits = 6) => {
  expect(actual.x).toBeCloseTo(expected.x, digits);
  expect(actual.y).toBeCloseTo(expected.y, digits);
  expect(actual.z).toBeCloseTo(expected.z, digits);
};

describe('StickCurve', () => {
  it('maps a straight stick exactly, in any orientation', () => {
    const base = quatFromAxisAngle(vec3(0.6, 0.8, 0), 1.1);
    const origin = vec3(2, 3, -1);
    const curve = new StickCurve(chain(Array(N - 1).fill(0), base, origin), l);
    const axis = rotateVec3(base, vec3(1, 0, 0));
    const centre = addVec3(origin, scaleVec3(axis, SHAPE.length / 2));

    expect(curve.length).toBeCloseTo(SHAPE.length, 9);
    for (const s of [-5.7, -3.1, 0, 0.42, 5.7]) {
      const f = curve.frameAt(s);
      expectVec(f.position, addVec3(centre, scaleVec3(axis, s)));
      expectVec(f.tangent, axis);
      expectVec(f.normal, rotateVec3(base, vec3(0, 1, 0)));
      expectVec(f.binormal, rotateVec3(base, vec3(0, 0, 1)));
    }
  });

  it('passes through the joints and stick ends of a bent chain', () => {
    const angles = [0.05, 0.08, 0.1, 0.12, 0.1, 0.08, 0.05, 0.02];
    const poses = chain(angles);
    const curve = new StickCurve(poses, l);
    // Joint k sits at s = −L/2 + k·ℓ: the shared end of segments k − 1 and k.
    for (let k = 1; k < N; k++) {
      const a = poses[k]!;
      const jointPoint = subVec3(
        a.position,
        scaleVec3(rotateVec3(a.rotation, vec3(1, 0, 0)), l / 2),
      );
      expectVec(curve.frameAt(-SHAPE.length / 2 + k * l).position, jointPoint);
    }
    const last = poses[N - 1]!;
    const tip = addVec3(last.position, scaleVec3(rotateVec3(last.rotation, vec3(1, 0, 0)), l / 2));
    expectVec(curve.frameAt(SHAPE.length / 2).position, tip);
    expectVec(curve.frameAt(99).position, tip); // clamped
  });

  it('is smooth across joints (no seams): tangent continuous, frame orthonormal', () => {
    const curve = new StickCurve(chain([0.1, 0.15, 0.2, 0.2, 0.2, 0.15, 0.1, 0.05]), l);
    for (let k = 1; k < N; k++) {
      const s = -SHAPE.length / 2 + k * l;
      const before = curve.frameAt(s - 1e-6);
      const after = curve.frameAt(s + 1e-6);
      expect(dotVec3(before.tangent, after.tangent)).toBeGreaterThan(1 - 1e-9);
      expect(lengthVec3(subVec3(before.position, after.position))).toBeLessThan(1e-5);
    }
    for (let s = -5.7; s <= 5.7; s += 0.37) {
      const f = curve.frameAt(s);
      expect(lengthVec3(f.tangent)).toBeCloseTo(1, 9);
      expect(lengthVec3(f.normal)).toBeCloseTo(1, 9);
      expect(dotVec3(f.tangent, f.normal)).toBeCloseTo(0, 9);
      expect(dotVec3(f.tangent, f.binormal)).toBeCloseTo(0, 9);
      expectVec(crossVec3(f.tangent, f.normal), f.binormal, 9); // right-handed x, y, z
    }
  });

  it('follows a uniform bend as a circular arc better than the segment chords do', () => {
    // Equal joint angles: the joints lie on a circle of radius ℓ / (2·sin(θ/2)).
    const theta = 0.1;
    const curve = new StickCurve(chain(Array(N - 1).fill(theta)), l);
    const R = l / (2 * Math.sin(theta / 2));
    const firstJoint = curve.frameAt(-SHAPE.length / 2 + l).position;
    const secondJoint = curve.frameAt(-SHAPE.length / 2 + 2 * l).position;
    // Circle centre: the knots P0, P1, P2 are equidistant from it; it lies on +y of the bend.
    const p0 = curve.frameAt(-SHAPE.length / 2).position;
    const centre = circleCentre(p0, firstJoint, secondJoint);
    const radiusError = (s: number) =>
      Math.abs(lengthVec3(subVec3(curve.frameAt(s).position, centre)) - R);
    // Mid-segment on the spline vs. on the chord (sagitta ℓ²/(8R)), away from the free ends
    // (whose end tangents follow the end segments, as the moment-free real ends do).
    const sMid = -SHAPE.length / 2 + 4.5 * l;
    expect(radiusError(sMid)).toBeLessThan(0.1 * ((l * l) / (8 * R)));
  });
});

function circleCentre(a: Vec3, b: Vec3, c: Vec3): Vec3 {
  // In the xy plane (the bend plane).
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  const a2 = a.x * a.x + a.y * a.y;
  const b2 = b.x * b.x + b.y * b.y;
  const c2 = c.x * c.x + c.y * c.y;
  return vec3(
    (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d,
    (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d,
    0,
  );
}

describe('stickOutline', () => {
  it('is full width along the straight part and a semicircle at the ends', () => {
    expect(stickOutline(SHAPE, 0).halfWidth).toBe(0.5);
    expect(stickOutline(SHAPE, 5.2).halfWidth).toBe(0.5); // where the arc starts (5.7 − 0.5)
    expect(stickOutline(SHAPE, 5.7).halfWidth).toBeCloseTo(0, 9);
    const d = 0.3;
    const o = stickOutline(SHAPE, 5.2 + d);
    expect(o.halfWidth).toBeCloseTo(Math.sqrt(0.25 - d * d), 9);
    expect(Math.hypot(o.normalAlong, o.normalAcross)).toBeCloseTo(1, 9);
    expect(o.normalAlong).toBeGreaterThan(0);
    expect(stickOutline(SHAPE, -5.2 - d).normalAlong).toBeLessThan(0);
  });
});

describe('stick mesh', () => {
  const template = buildStickMeshTemplate(SHAPE);
  const deform = (curve: StickCurve, scale = 1) => {
    const positions = new Float32Array(template.vertexCount * 3);
    const normals = new Float32Array(template.vertexCount * 3);
    deformStickMesh(template, curve, scale, positions, normals);
    return { positions, normals };
  };
  const at = (array: Float32Array, v: number) =>
    vec3(array[v * 3]!, array[v * 3 + 1]!, array[v * 3 + 2]!);

  it('has rings from tip to tip, denser at the rounded ends', () => {
    const s = Array.from(template.ringS);
    expect(s[0]).toBeCloseTo(-5.7, 9);
    expect(s.at(-1)).toBeCloseTo(5.7, 9);
    for (let i = 1; i < s.length; i++) expect(s[i]!).toBeGreaterThan(s[i - 1]!);
    // At least a few rings per segment so the bend looks smooth.
    expect(s.length).toBeGreaterThan(3 * N);
  });

  it('straight: spans the stick box exactly, with outward normals and outward winding', () => {
    const curve = new StickCurve(chain(Array(N - 1).fill(0), IDENTITY_QUAT, vec3(-5.7, 0, 0)), l);
    const { positions, normals } = deform(curve);
    let min = vec3(Infinity, Infinity, Infinity);
    let max = vec3(-Infinity, -Infinity, -Infinity);
    for (let v = 0; v < template.vertexCount; v++) {
      const p = at(positions, v);
      min = vec3(Math.min(min.x, p.x), Math.min(min.y, p.y), Math.min(min.z, p.z));
      max = vec3(Math.max(max.x, p.x), Math.max(max.y, p.y), Math.max(max.z, p.z));
      expect(lengthVec3(at(normals, v))).toBeCloseTo(1, 5);
      // A convex solid centred on the origin: every normal points away from the centre.
      expect(dotVec3(at(normals, v), p)).toBeGreaterThan(0);
    }
    expectVec(min, vec3(-5.7, -0.1, -0.5), 5);
    expectVec(max, vec3(5.7, 0.1, 0.5), 5);

    // Every non-degenerate triangle faces outward (counter-clockwise from outside).
    const idx = template.indices;
    let checked = 0;
    for (let i = 0; i < idx.length; i += 3) {
      const [a, b, c] = [idx[i]!, idx[i + 1]!, idx[i + 2]!].map((v) => at(positions, v));
      const face = crossVec3(subVec3(b!, a!), subVec3(c!, a!));
      expect(lengthVec3(face)).toBeGreaterThan(1e-10); // no degenerate (zero-area) triangles
      const n = addVec3(
        addVec3(at(normals, idx[i]!), at(normals, idx[i + 1]!)),
        at(normals, idx[i + 2]!),
      );
      expect(dotVec3(face, n)).toBeGreaterThan(0);
      checked++;
    }
    expect(checked).toBe(idx.length / 3);
  });

  it('bent: the mesh follows the curve and scales to render units', () => {
    const curve = new StickCurve(chain([0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1]), l);
    const { positions } = deform(curve, 0.01);
    // Vertex 0 and 1 (ring 0, top face) sit at the −x tip, half a thickness up the normal.
    const f = curve.frameAt(template.ringS[0]!);
    const expected = scaleVec3(addVec3(f.position, scaleVec3(f.normal, 0.1)), 0.01);
    expectVec(at(positions, 0), expected, 7);
    // The middle ring's top vertices straddle the centreline by ± half the width.
    const mid = Math.floor(template.ringS.length / 2);
    const fm = curve.frameAt(template.ringS[mid]!);
    const v = mid * 8;
    const centre = scaleVec3(scaleVec3(addVec3(at(positions, v), at(positions, v + 1)), 0.5), 100);
    expectVec(centre, addVec3(fm.position, scaleVec3(fm.normal, 0.1)), 4);
  });
});
