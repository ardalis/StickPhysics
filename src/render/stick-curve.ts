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
import { SEGMENT_POSE_STRIDE } from '../sim/pose-buffer';

export { SEGMENT_POSE_STRIDE };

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
  /**
   * Flat, square-cut ends instead of rounded ones, closed by end faces (a tower block, #176).
   * `endRadius` is then ignored. Default false.
   */
  readonly squareEnds?: boolean;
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

type Outline = ReturnType<typeof stickOutline>;

/**
 * Builds the ring layout and triangles for a rounded-end stick of `shape`, or a square-ended one
 * (`shape.squareEnds`).
 */
export function buildStickMeshTemplate(
  shape: StickMeshShape,
  options: StickMeshOptions = {},
): StickMeshTemplate {
  const ringsPerSegment = options.ringsPerSegment ?? 4;
  const endRings = options.endRings ?? 10;
  const half = shape.length / 2;
  const square = shape.squareEnds === true;
  const r = Math.max(shape.endRadius, shape.width / 2);
  const arcCentre = half - r;
  // Where the arc meets the straight edge (for r = w/2 that is the arc centre).
  const arcStart = square
    ? half
    : arcCentre + Math.sqrt(Math.max(r * r - (shape.width / 2) ** 2, 0));

  // Ring positions: uniform along the straight part, uniform in angle across each end arc. A
  // square end instead repeats the last ring twice at the tip: once full width facing along the
  // stick, once at zero width, so the side strips between them close the end with a flat face
  // and the strip from the side-facing ring to the end-facing one is zero area (skipped).
  const positive: { s: number; outline: Outline }[] = [];
  const straightRings = Math.max(1, Math.ceil((arcStart / shape.segmentLength) * ringsPerSegment));
  for (let i = 0; i <= straightRings; i++) {
    const s = (arcStart * i) / straightRings;
    positive.push({ s, outline: stickOutline(shape, square ? 0 : s) });
  }
  if (square) {
    const halfWidth = shape.width / 2;
    positive.push({ s: half, outline: { halfWidth, normalAlong: 1, normalAcross: 0 } });
    positive.push({ s: half, outline: { halfWidth: 0, normalAlong: 1, normalAcross: 0 } });
  } else {
    const startAngle = Math.asin(Math.min(1, (arcStart - arcCentre) / r));
    for (let j = 1; j <= endRings; j++) {
      const angle = startAngle + ((Math.PI / 2 - startAngle) * j) / endRings;
      const s = Math.min(half, arcCentre + r * Math.sin(angle));
      positive.push({ s, outline: stickOutline(shape, s) });
    }
  }
  const ringList = [
    ...positive
      .slice(1)
      .reverse()
      .map(({ s, outline }) => ({
        s: -s,
        outline: { ...outline, normalAlong: -outline.normalAlong },
      })),
    ...positive,
  ];
  const ringS = Float64Array.from(ringList, (ring) => ring.s);
  const rings = ringS.length;

  const vertexCount = rings * VERTICES_PER_RING;
  const vertexRing = new Uint16Array(vertexCount);
  const offsets = new Float32Array(vertexCount * 2);
  const normalCoefficients = new Float32Array(vertexCount * 3);
  const t2 = shape.thickness / 2;
  for (let k = 0; k < rings; k++) {
    const o = ringList[k]!.outline;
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

/** Where {@link StickMeshDeformer.boundingSphere} writes (a `THREE.Sphere` fits). */
export interface BoundingSphereLike {
  readonly center: { x: number; y: number; z: number };
  radius: number;
}

/** Floats per curve knot: point, unit tangent, unit width axis (3 each). */
const KNOT_STRIDE = 9;
/** Floats per ring frame: position, tangent, normal, binormal (3 each). */
const FRAME_STRIDE = 12;
/** Floats per ring of Hermite weights: 4 position, 4 derivative, then the width blend `u`. */
const WEIGHT_STRIDE = 9;

/**
 * The per-frame path for {@link StickCurve} + {@link deformStickMesh}, without allocations (#31).
 *
 * The same curve and mesh, computed with scalar arithmetic into typed arrays that live as long
 * as the deformer: knots in {@link setPoseBuffer} (or {@link setPoses}), ring frames and vertices
 * in {@link deform}. Each ring's Hermite piece and basis weights depend only on the template and
 * the segment count, so they are computed once (and again only if the pose count changes). Use
 * one per stick view.
 */
export class StickMeshDeformer {
  private segments = 0;
  private knots = new Float64Array(0);
  private ringPiece = new Uint32Array(0);
  private ringWeights = new Float64Array(0);
  /** {@link setPoses}'s poses, packed for {@link setPoseBuffer}. */
  private packed = new Float64Array(0);
  private readonly frames: Float64Array;
  /** Whether {@link frames} hold the current knots (see {@link ensureFrames}). */
  private framesValid = false;
  /** Largest distance of a vertex from its ring's centreline point, cm. */
  private readonly crossSectionRadius: number;

  constructor(
    private readonly template: StickMeshTemplate,
    private readonly segmentLength: number,
  ) {
    this.frames = new Float64Array(template.ringS.length * FRAME_STRIDE);
    let r2 = 0;
    const o = template.offsets;
    for (let v = 0; v < template.vertexCount; v++) {
      r2 = Math.max(r2, o[v * 2]! ** 2 + o[v * 2 + 1]! ** 2);
    }
    this.crossSectionRadius = Math.sqrt(r2);
  }

  /** Segment count of the last poses (0 before the first {@link setPoses}). */
  get segmentCount(): number {
    return this.segments;
  }

  /**
   * Loads the curve knots from segment poses, as `new StickCurve(poses, segmentLength)` does.
   * Packs them for {@link setPoseBuffer}, allocating only when the pose count changes.
   */
  setPoses(poses: readonly PoseLike[]): void {
    const n = poses.length;
    if (n < 1) throw new RangeError('StickMeshDeformer: need at least one segment pose.');
    if (this.packed.length !== n * SEGMENT_POSE_STRIDE) {
      this.packed = new Float64Array(n * SEGMENT_POSE_STRIDE);
    }
    packPoses(poses, this.packed);
    this.setPoseBuffer(this.packed, n);
  }

  /**
   * {@link setPoses} for `count` poses packed as `SegmentedStick.readSegmentPoses` writes them
   * ({@link SEGMENT_POSE_STRIDE} numbers each), so the render loop needs no pose objects (#36).
   */
  setPoseBuffer(poses: ArrayLike<number>, count: number): void {
    const n = count;
    if (!Number.isInteger(n) || n < 1) {
      throw new RangeError('StickMeshDeformer: need at least one segment pose.');
    }
    if (poses.length < n * SEGMENT_POSE_STRIDE) {
      throw new RangeError(
        `StickMeshDeformer: ${n} poses need ${n * SEGMENT_POSE_STRIDE} numbers, got ${poses.length}.`,
      );
    }
    if (n !== this.segments) this.resize(n);
    this.framesValid = false;
    const knots = this.knots;
    const half = this.segmentLength / 2;
    // The previous segment's +x end, x axis and z axis.
    let ex = 0;
    let ey = 0;
    let ez = 0;
    let pax = 0;
    let pay = 0;
    let paz = 0;
    let pzx = 0;
    let pzy = 0;
    let pzz = 0;
    const stride = SEGMENT_POSE_STRIDE; // read once: the hot loop touches no imports
    for (let i = 0; i < n; i++) {
      const b = i * stride;
      const px = poses[b]!;
      const py = poses[b + 1]!;
      const pz = poses[b + 2]!;
      const qx = poses[b + 3]!;
      const qy = poses[b + 4]!;
      const qz = poses[b + 5]!;
      const qw = poses[b + 6]!;
      // rotateVec3(q, X) and rotateVec3(q, Z), expanded.
      const ax = 1 - 2 * qy * qy - 2 * qz * qz;
      const ay = 2 * qw * qz + 2 * qx * qy;
      const az = -2 * qw * qy + 2 * qx * qz;
      const zx = 2 * qw * qy + 2 * qx * qz;
      const zy = -2 * qw * qx + 2 * qy * qz;
      const zz = 1 - 2 * qx * qx - 2 * qy * qy;
      // This segment's −x end.
      const sx = px - ax * half;
      const sy = py - ay * half;
      const sz = pz - az * half;
      const o = i * KNOT_STRIDE;
      if (i === 0) {
        writeTriple(knots, o, sx, sy, sz);
        writeTriple(knots, o + 3, ax, ay, az);
        writeTriple(knots, o + 6, zx, zy, zz);
      } else {
        // A joint: the mean of the two segment ends, and the mean of the two segments' axes.
        writeTriple(knots, o, (ex + sx) * 0.5, (ey + sy) * 0.5, (ez + sz) * 0.5);
        writeNormalized(knots, o + 3, pax + ax, pay + ay, paz + az, ax, ay, az);
        writeNormalized(knots, o + 6, pzx + zx, pzy + zy, pzz + zz, zx, zy, zz);
      }
      ex = px + ax * half;
      ey = py + ay * half;
      ez = pz + az * half;
      pax = ax;
      pay = ay;
      paz = az;
      pzx = zx;
      pzy = zy;
      pzz = zz;
    }
    const o = n * KNOT_STRIDE;
    writeTriple(knots, o, ex, ey, ez);
    writeTriple(knots, o + 3, pax, pay, paz);
    writeTriple(knots, o + 6, pzx, pzy, pzz);
  }

  /**
   * A sphere (× `scale`, as {@link deform}) containing every vertex of the mesh for the last
   * {@link setPoses} / {@link setPoseBuffer}, written into `out` (#36). It replaces three.js's
   * `computeBoundingSphere()`, which walks every vertex twice. Each vertex is its ring's
   * centreline point p plus n·oy + b·oz, where the binormal b is a unit vector and the normal
   * n = b × t is perpendicular to it with |n| ≤ 1 (also for the fallback frames of folded-back
   * joints), so it lies within √(oy² + oz²) ≤ the template's cross-section radius of p. The sphere
   * is centred on the bounding box of the ring points and reaches the farthest of them plus that
   * radius. Conservative, and at most one
   * cross-section radius (half the stick's diagonal section) larger than the tight sphere about
   * the same centre. Cheap after {@link deform}, which already computed the ring points.
   */
  boundingSphere(scale: number, out: BoundingSphereLike): void {
    this.ensureFrames();
    const f = this.frames;
    const rings = this.template.ringS.length;
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (let r = 0; r < rings; r++) {
      const o = r * FRAME_STRIDE;
      const x = f[o]!;
      const y = f[o + 1]!;
      const z = f[o + 2]!;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const cz = (minZ + maxZ) / 2;
    let d2 = 0;
    for (let r = 0; r < rings; r++) {
      const o = r * FRAME_STRIDE;
      const dx = f[o]! - cx;
      const dy = f[o + 1]! - cy;
      const dz = f[o + 2]! - cz;
      const d = dx * dx + dy * dy + dz * dz;
      if (d > d2) d2 = d;
    }
    out.center.x = cx * scale;
    out.center.y = cy * scale;
    out.center.z = cz * scale;
    out.radius = (Math.sqrt(d2) + this.crossSectionRadius) * Math.abs(scale);
  }

  /**
   * Writes the deformed vertex positions (× `scale`, e.g. cm → m) and unit normals for the last
   * {@link setPoses} into `positions` and `normals` (3 floats per vertex), as
   * {@link deformStickMesh} does.
   */
  deform(scale: number, positions: Float32Array, normals: Float32Array): void {
    this.ensureFrames();
    const { vertexCount, vertexRing, offsets, normalCoefficients: c } = this.template;
    const f = this.frames;
    for (let v = 0; v < vertexCount; v++) {
      const r = vertexRing[v]! * FRAME_STRIDE;
      const oy = offsets[v * 2]!;
      const oz = offsets[v * 2 + 1]!;
      const o = v * 3;
      // position + normal·oy + binormal·oz
      positions[o] = (f[r]! + (f[r + 6]! * oy + f[r + 9]! * oz)) * scale;
      positions[o + 1] = (f[r + 1]! + (f[r + 7]! * oy + f[r + 10]! * oz)) * scale;
      positions[o + 2] = (f[r + 2]! + (f[r + 8]! * oy + f[r + 11]! * oz)) * scale;
      const ct = c[o]!;
      const cn = c[o + 1]!;
      const cb = c[o + 2]!;
      // tangent·ct + normal·cn + binormal·cb, normalized (inline: this is the hot loop, and
      // `normals` is a Float32Array where the helpers write Float64Arrays).
      const nx = f[r + 3]! * ct + (f[r + 6]! * cn + f[r + 9]! * cb);
      const ny = f[r + 4]! * ct + (f[r + 7]! * cn + f[r + 10]! * cb);
      const nz = f[r + 5]! * ct + (f[r + 8]! * cn + f[r + 11]! * cb);
      const length = Math.sqrt(nx * nx + ny * ny + nz * nz);
      if (length > 1e-12) {
        const inv = 1 / length;
        normals[o] = nx * inv;
        normals[o + 1] = ny * inv;
        normals[o + 2] = nz * inv;
      } else {
        normals[o] = f[r + 6]!;
        normals[o + 1] = f[r + 7]!;
        normals[o + 2] = f[r + 8]!;
      }
    }
  }

  /** Sizes the knot buffer for `n` segments and precomputes each ring's Hermite weights. */
  private resize(n: number): void {
    const ringS = this.template.ringS;
    const l = this.segmentLength;
    this.knots = new Float64Array((n + 1) * KNOT_STRIDE);
    this.ringPiece = new Uint32Array(ringS.length);
    this.ringWeights = new Float64Array(ringS.length * WEIGHT_STRIDE);
    for (let r = 0; r < ringS.length; r++) {
      // As StickCurve.frameAt: the piece k and local parameter u of the ring's arc parameter.
      const t = Math.min(Math.max((ringS[r]! + (n * l) / 2) / l, 0), n);
      const k = Math.min(Math.floor(t), n - 1);
      const u = t - k;
      const u2 = u * u;
      const u3 = u2 * u;
      this.ringPiece[r] = k;
      this.ringWeights.set(
        [
          2 * u3 - 3 * u2 + 1,
          u3 - 2 * u2 + u,
          -2 * u3 + 3 * u2,
          u3 - u2,
          6 * u2 - 6 * u,
          3 * u2 - 4 * u + 1,
          -6 * u2 + 6 * u,
          3 * u2 - 2 * u,
          u,
        ],
        r * WEIGHT_STRIDE,
      );
    }
    this.segments = n;
  }

  /** Computes the ring frames for the current knots, once per pose update. */
  private ensureFrames(): void {
    if (this.segments === 0) throw new Error('StickMeshDeformer: call setPoses() first.');
    if (this.framesValid) return;
    this.computeFrames();
    this.framesValid = true;
  }

  /** Ring frames for the current knots: frame r is `StickCurve.frameAt(ringS[r])`. */
  private computeFrames(): void {
    const K = this.knots;
    const W = this.ringWeights;
    const f = this.frames;
    const l = this.segmentLength;
    const rings = this.template.ringS.length;
    for (let r = 0; r < rings; r++) {
      const a = this.ringPiece[r]! * KNOT_STRIDE; // knot k
      const b = a + KNOT_STRIDE; // knot k + 1
      const w = r * WEIGHT_STRIDE;
      const o = r * FRAME_STRIDE;
      const h00 = W[w]!;
      const h10 = W[w + 1]!;
      const h01 = W[w + 2]!;
      const h11 = W[w + 3]!;
      const d00 = W[w + 4]!;
      const d10 = W[w + 5]!;
      const d01 = W[w + 6]!;
      const d11 = W[w + 7]!;
      const u = W[w + 8]!;
      let dx = 0;
      let dy = 0;
      let dz = 0;
      for (let i = 0; i < 3; i++) {
        const p0 = K[a + i]!;
        const p1 = K[b + i]!;
        const m0 = K[a + 3 + i]! * l;
        const m1 = K[b + 3 + i]! * l;
        f[o + i] = p0 * h00 + m0 * h10 + (p1 * h01 + m1 * h11);
        const d = p0 * d00 + m0 * d10 + (p1 * d01 + m1 * d11);
        if (i === 0) dx = d;
        else if (i === 1) dy = d;
        else dz = d;
      }
      writeNormalized(f, o + 3, dx, dy, dz, K[a + 3]!, K[a + 4]!, K[a + 5]!);
      const tx = f[o + 3]!;
      const ty = f[o + 4]!;
      const tz = f[o + 5]!;
      // Width axis: blend the knots', then make it exactly perpendicular to the tangent.
      const wx = K[a + 6]! * (1 - u) + K[b + 6]! * u;
      const wy = K[a + 7]! * (1 - u) + K[b + 7]! * u;
      const wz = K[a + 8]! * (1 - u) + K[b + 8]! * u;
      const wt = wx * tx + wy * ty + wz * tz;
      writeNormalized(
        f,
        o + 9,
        wx - tx * wt,
        wy - ty * wt,
        wz - tz * wt,
        K[a + 6]!,
        K[a + 7]!,
        K[a + 8]!,
      );
      // normal = binormal × tangent (y = z × x)
      const bx = f[o + 9]!;
      const by = f[o + 10]!;
      const bz = f[o + 11]!;
      writeTriple(f, o + 6, by * tz - bz * ty, bz * tx - bx * tz, bx * ty - by * tx);
    }
  }
}

/** Packs pose objects into `out` in the {@link SEGMENT_POSE_STRIDE} layout. */
export function packPoses(poses: readonly PoseLike[], out: Float64Array): void {
  const stride = SEGMENT_POSE_STRIDE;
  for (let i = 0; i < poses.length; i++) {
    const { position: p, rotation: q } = poses[i]!;
    const o = i * stride;
    out[o] = p.x;
    out[o + 1] = p.y;
    out[o + 2] = p.z;
    out[o + 3] = q.x;
    out[o + 4] = q.y;
    out[o + 5] = q.z;
    out[o + 6] = q.w;
  }
}

function writeTriple(out: Float64Array, o: number, x: number, y: number, z: number) {
  out[o] = x;
  out[o + 1] = y;
  out[o + 2] = z;
}

/** Writes (x, y, z) normalized into `out` at `o`, or the fallback if it is ~zero (as normalizeVec3). */
function writeNormalized(
  out: Float64Array,
  o: number,
  x: number,
  y: number,
  z: number,
  fx: number,
  fy: number,
  fz: number,
): void {
  const n = Math.sqrt(x * x + y * y + z * z);
  if (n > 1e-12) {
    const inv = 1 / n;
    writeTriple(out, o, x * inv, y * inv, z * inv);
  } else {
    writeTriple(out, o, fx, fy, fz);
  }
}
