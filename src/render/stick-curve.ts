/**
 * Smooth stick geometry from segment poses (#9), without Three.js so Vitest can test it.
 *
 * The simulation's stick is N rigid segments (ADR 001), and the timestep caps N, so smoothness
 * comes from here: a C¹ cubic Hermite centreline through the joints, with tangents taken from
 * the segment orientations, and a cross-section frame carried along it. A mesh template (rings
 * along the length, a stadium outline with rounded ends) is deformed onto that curve every frame,
 * so no segment seams show.
 *
 * Inputs are in sim units (cm); {@link deformStickMesh} scales positions to render units.
 * Frames: x along the stick, y through the thickness, z across the width (the segment frame).
 */
import {
  addVec3,
  crossVec3,
  dotVec3,
  lengthVec3,
  normalizeVec3,
  rotateVec3,
  scaleVec3,
  subVec3,
  vec3,
  type Quat,
  type Vec3,
} from '../sim/math';

/** A segment pose in sim units (a `SegmentedStick.segmentPoses()` entry fits). */
export interface PoseLike {
  readonly position: Vec3;
  readonly rotation: Quat;
}

/** The stick dimensions a mesh needs, sim units (cm). */
export interface StickMeshShape {
  readonly length: number;
  readonly segmentLength: number;
  readonly thickness: number;
  readonly width: number;
  /** Radius of the rounded ends in plan view (≥ width/2 for a round or pointed tip). */
  readonly endRadius: number;
}

/** A point on the centreline with its orthonormal frame. */
export interface CurveFrame {
  readonly position: Vec3;
  /** Unit tangent, along the stick (local x). */
  readonly tangent: Vec3;
  /** Unit thickness direction (local y). */
  readonly normal: Vec3;
  /** Unit width direction (local z). */
  readonly binormal: Vec3;
}

const X = vec3(1, 0, 0);
const Z = vec3(0, 0, 1);

/**
 * The stick's centreline for one set of segment poses. Knots are the two stick ends and the
 * N − 1 joints; a joint's position is the mean of the two segment ends that meet there (they
 * agree up to constraint error), and its tangent and width axis are the mean of the two segments'.
 */
export class StickCurve {
  private readonly points: Vec3[] = [];
  private readonly tangents: Vec3[] = [];
  private readonly widths: Vec3[] = [];

  constructor(
    poses: readonly PoseLike[],
    private readonly segmentLength: number,
  ) {
    if (poses.length < 1) throw new RangeError('StickCurve: need at least one segment pose.');
    const half = segmentLength / 2;
    const axes = poses.map((p) => rotateVec3(p.rotation, X));
    const zs = poses.map((p) => rotateVec3(p.rotation, Z));
    const n = poses.length;
    const end = (i: number, sign: number) =>
      addVec3(poses[i]!.position, scaleVec3(axes[i]!, sign * half));

    this.points.push(end(0, -1));
    this.tangents.push(axes[0]!);
    this.widths.push(zs[0]!);
    for (let k = 1; k < n; k++) {
      this.points.push(scaleVec3(addVec3(end(k - 1, 1), end(k, -1)), 0.5));
      this.tangents.push(normalizeVec3(addVec3(axes[k - 1]!, axes[k]!), axes[k]!));
      this.widths.push(normalizeVec3(addVec3(zs[k - 1]!, zs[k]!), zs[k]!));
    }
    this.points.push(end(n - 1, 1));
    this.tangents.push(axes[n - 1]!);
    this.widths.push(zs[n - 1]!);
  }

  /** Number of segments the curve spans. */
  get segmentCount(): number {
    return this.points.length - 1;
  }

  /** Stick length the curve parameterizes, N·ℓ. */
  get length(): number {
    return this.segmentCount * this.segmentLength;
  }

  /**
   * Frame at arc parameter `s` ∈ [−L/2, L/2] (clamped), measured along the unbent stick from its
   * centre. Each piece is a cubic Hermite with tangent magnitude ℓ, so `s` is close to arc length
   * for the small per-joint angles of a real bend.
   */
  frameAt(s: number): CurveFrame {
    const n = this.segmentCount;
    const t = Math.min(Math.max((s + this.length / 2) / this.segmentLength, 0), n);
    const k = Math.min(Math.floor(t), n - 1);
    const u = t - k;
    const p0 = this.points[k]!;
    const p1 = this.points[k + 1]!;
    const m0 = scaleVec3(this.tangents[k]!, this.segmentLength);
    const m1 = scaleVec3(this.tangents[k + 1]!, this.segmentLength);

    const u2 = u * u;
    const u3 = u2 * u;
    const position = addVec3(
      addVec3(scaleVec3(p0, 2 * u3 - 3 * u2 + 1), scaleVec3(m0, u3 - 2 * u2 + u)),
      addVec3(scaleVec3(p1, -2 * u3 + 3 * u2), scaleVec3(m1, u3 - u2)),
    );
    const derivative = addVec3(
      addVec3(scaleVec3(p0, 6 * u2 - 6 * u), scaleVec3(m0, 3 * u2 - 4 * u + 1)),
      addVec3(scaleVec3(p1, -6 * u2 + 6 * u), scaleVec3(m1, 3 * u2 - 2 * u)),
    );
    const tangent = normalizeVec3(derivative, this.tangents[k]!);
    // Width axis: blend the knots', then make it exactly perpendicular to the tangent.
    const w = addVec3(scaleVec3(this.widths[k]!, 1 - u), scaleVec3(this.widths[k + 1]!, u));
    const binormal = normalizeVec3(
      subVec3(w, scaleVec3(tangent, dotVec3(w, tangent))),
      this.widths[k]!,
    );
    const normal = crossVec3(binormal, tangent); // y = z × x
    return { position, tangent, normal, binormal };
  }
}

/**
 * Half the stick's width at arc parameter `s` (plan-view stadium outline), and the outward unit
 * normal of the +z edge there as (along, across) components. The −z edge mirrors it.
 */
export function stickOutline(
  shape: StickMeshShape,
  s: number,
): { halfWidth: number; normalAlong: number; normalAcross: number } {
  const halfWidth = shape.width / 2;
  const r = Math.max(shape.endRadius, halfWidth);
  const arcCentre = shape.length / 2 - r; // distance from the middle to each end arc's centre
  const d = Math.abs(s) - arcCentre;
  if (d <= 0) return { halfWidth, normalAlong: 0, normalAcross: 1 };
  const h = Math.sqrt(Math.max(r * r - d * d, 0));
  if (h >= halfWidth) return { halfWidth, normalAlong: 0, normalAcross: 1 };
  return { halfWidth: h, normalAlong: (Math.sign(s) * d) / r, normalAcross: h / r };
}

/** Static mesh data: per-vertex local coordinates, deformed each frame by {@link deformStickMesh}. */
export interface StickMeshTemplate {
  /** Arc parameter of each ring, cm, from the −x tip to the +x tip. */
  readonly ringS: Float64Array;
  /** Ring index of each vertex. */
  readonly vertexRing: Uint16Array;
  /** Per vertex: offset along the frame's normal (y) and binormal (z), cm. */
  readonly offsets: Float32Array;
  /** Per vertex: the normal as (tangent, normal, binormal) components. */
  readonly normalCoefficients: Float32Array;
  readonly indices: Uint16Array | Uint32Array;
  readonly vertexCount: number;
}

/** Vertices per ring: top and bottom faces (2 each) and the two side walls (2 each). */
const VERTICES_PER_RING = 8;

export interface StickMeshOptions {
  /** Rings per segment length along the straight part. Default 4. */
  readonly ringsPerSegment?: number;
  /** Rings across each rounded end (quarter circle). Default 10. */
  readonly endRings?: number;
}

/** Builds the ring layout and triangles for a rounded-end stick of `shape`. */
export function buildStickMeshTemplate(
  shape: StickMeshShape,
  options: StickMeshOptions = {},
): StickMeshTemplate {
  const ringsPerSegment = options.ringsPerSegment ?? 4;
  const endRings = options.endRings ?? 10;
  const half = shape.length / 2;
  const r = Math.max(shape.endRadius, shape.width / 2);
  const arcCentre = half - r;
  // Where the arc meets the straight edge (for r = w/2 that is the arc centre).
  const arcStart = arcCentre + Math.sqrt(Math.max(r * r - (shape.width / 2) ** 2, 0));

  // Ring positions: uniform along the straight part, uniform in angle across each end arc.
  const positive: number[] = [];
  const straightRings = Math.max(1, Math.ceil((arcStart / shape.segmentLength) * ringsPerSegment));
  for (let i = 0; i <= straightRings; i++) positive.push((arcStart * i) / straightRings);
  const startAngle = Math.asin(Math.min(1, (arcStart - arcCentre) / r));
  for (let j = 1; j <= endRings; j++) {
    const angle = startAngle + ((Math.PI / 2 - startAngle) * j) / endRings;
    positive.push(Math.min(half, arcCentre + r * Math.sin(angle)));
  }
  const ringS = Float64Array.from([
    ...positive
      .slice(1)
      .reverse()
      .map((s) => -s),
    ...positive,
  ]);
  const rings = ringS.length;

  const vertexCount = rings * VERTICES_PER_RING;
  const vertexRing = new Uint16Array(vertexCount);
  const offsets = new Float32Array(vertexCount * 2);
  const normalCoefficients = new Float32Array(vertexCount * 3);
  const t2 = shape.thickness / 2;
  for (let k = 0; k < rings; k++) {
    const o = stickOutline(shape, ringS[k]!);
    const h = o.halfWidth;
    // [y, z, nT, nN, nB] per vertex, in ring order: top(−z, +z), bottom(−z, +z),
    // side +z (top, bottom), side −z (top, bottom).
    const verts: [number, number, number, number, number][] = [
      [t2, -h, 0, 1, 0],
      [t2, h, 0, 1, 0],
      [-t2, -h, 0, -1, 0],
      [-t2, h, 0, -1, 0],
      [t2, h, o.normalAlong, 0, o.normalAcross],
      [-t2, h, o.normalAlong, 0, o.normalAcross],
      [t2, -h, o.normalAlong, 0, -o.normalAcross],
      [-t2, -h, o.normalAlong, 0, -o.normalAcross],
    ];
    verts.forEach(([y, z, nt, nn, nb], j) => {
      const v = k * VERTICES_PER_RING + j;
      vertexRing[v] = k;
      offsets.set([y, z], v * 2);
      normalCoefficients.set([nt, nn, nb], v * 3);
    });
  }

  // Quads between consecutive rings for each of the four strips (vertex pairs within a ring).
  const strips: [number, number][] = [
    [0, 1],
    [2, 3],
    [4, 5],
    [6, 7],
  ];
  const tris: number[] = [];
  const straight = straightFrames(ringS);
  for (let k = 0; k + 1 < rings; k++) {
    for (const [a, b] of strips) {
      const a0 = k * VERTICES_PER_RING + a;
      const b0 = k * VERTICES_PER_RING + b;
      const a1 = a0 + VERTICES_PER_RING;
      const b1 = b0 + VERTICES_PER_RING;
      for (const tri of [
        [a0, b0, a1],
        [b0, b1, a1],
      ] as const) {
        // The tip rings have zero width, so some strip triangles collapse there; skip those.
        if (isDegenerate(tri, straight, vertexRing, offsets)) continue;
        tris.push(...orientOutward(tri, straight, vertexRing, offsets, normalCoefficients));
      }
    }
  }
  const indices = vertexCount > 65535 ? Uint32Array.from(tris) : Uint16Array.from(tris);
  return { ringS, vertexRing, offsets, normalCoefficients, indices, vertexCount };
}

/** Frames of the unbent stick along x, for orienting triangles. */
function straightFrames(ringS: Float64Array): CurveFrame[] {
  return Array.from(ringS, (s) => ({
    position: vec3(s, 0, 0),
    tangent: X,
    normal: vec3(0, 1, 0),
    binormal: Z,
  }));
}

function isDegenerate(
  tri: readonly [number, number, number],
  frames: readonly CurveFrame[],
  vertexRing: Uint16Array,
  offsets: Float32Array,
): boolean {
  const p = tri.map((v) => vertexPosition(frames[vertexRing[v]!]!, offsets, v));
  return lengthVec3(crossVec3(subVec3(p[1]!, p[0]!), subVec3(p[2]!, p[0]!))) < 1e-12;
}

/** Returns `tri` wound counter-clockwise when seen from outside (its vertex normals' side). */
function orientOutward(
  tri: readonly [number, number, number],
  frames: readonly CurveFrame[],
  vertexRing: Uint16Array,
  offsets: Float32Array,
  normalCoefficients: Float32Array,
): [number, number, number] {
  const p = tri.map((v) => vertexPosition(frames[vertexRing[v]!]!, offsets, v));
  const faceNormal = crossVec3(subVec3(p[1]!, p[0]!), subVec3(p[2]!, p[0]!));
  let outward = vec3(0, 0, 0);
  for (const v of tri) {
    outward = addVec3(outward, vertexNormal(frames[vertexRing[v]!]!, normalCoefficients, v));
  }
  return dotVec3(faceNormal, outward) >= 0 ? [tri[0], tri[1], tri[2]] : [tri[0], tri[2], tri[1]];
}

function vertexPosition(frame: CurveFrame, offsets: Float32Array, v: number): Vec3 {
  return addVec3(
    frame.position,
    addVec3(
      scaleVec3(frame.normal, offsets[v * 2]!),
      scaleVec3(frame.binormal, offsets[v * 2 + 1]!),
    ),
  );
}

function vertexNormal(frame: CurveFrame, coefficients: Float32Array, v: number): Vec3 {
  return addVec3(
    scaleVec3(frame.tangent, coefficients[v * 3]!),
    addVec3(
      scaleVec3(frame.normal, coefficients[v * 3 + 1]!),
      scaleVec3(frame.binormal, coefficients[v * 3 + 2]!),
    ),
  );
}

/**
 * Writes the deformed vertex positions (× `scale`, e.g. cm → m) and unit normals into
 * `positions` and `normals` (3 floats per vertex).
 */
export function deformStickMesh(
  template: StickMeshTemplate,
  curve: StickCurve,
  scale: number,
  positions: Float32Array,
  normals: Float32Array,
): void {
  const frames = Array.from(template.ringS, (s) => curve.frameAt(s));
  for (let v = 0; v < template.vertexCount; v++) {
    const frame = frames[template.vertexRing[v]!]!;
    const p = vertexPosition(frame, template.offsets, v);
    const n = normalizeVec3(vertexNormal(frame, template.normalCoefficients, v), frame.normal);
    positions[v * 3] = p.x * scale;
    positions[v * 3 + 1] = p.y * scale;
    positions[v * 3 + 2] = p.z * scale;
    normals[v * 3] = n.x;
    normals[v * 3 + 1] = n.y;
    normals[v * 3 + 2] = n.z;
  }
}
