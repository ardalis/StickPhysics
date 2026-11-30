/**
 * Stick mesh deformation cost (#31): the reference path (a new `StickCurve` + `deformStickMesh`
 * every frame) against the reusable, allocation-free `StickMeshDeformer`, for 1 and 50 sticks.
 *
 * Run with `npm run bench`. Benchmarks report numbers only; they are not part of
 * `npm run verify` (machine speed must not fail CI). Before the timings, this file also prints
 * the heap growth per frame of each path, measured right after a full GC.
 *
 * Caveat: under Vitest's module runner every call to an imported function (`addVec3`, …) goes
 * through an export getter, which the reference path does thousands of times per stick, so its
 * timings here are several times slower than in a bundled build (Vitest warns about this). The
 * deformer's hot path calls no imported functions, so its numbers are representative. The PR for
 * #31 also lists timings from a production (Vite) bundle run in plain Node.
 */
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { test } from 'vitest';
import { addVec3, multiplyQuat, quatFromAxisAngle, rotateVec3, scaleVec3, vec3 } from '../sim/math';
import {
  StickCurve,
  StickMeshDeformer,
  buildStickMeshTemplate,
  deformStickMesh,
  type PoseLike,
  type StickMeshShape,
} from './stick-curve';

// The standard stick in cm, N = 9 (as in stick-curve.test.ts).
const N = 9;
const SHAPE: StickMeshShape = {
  length: 11.4,
  segmentLength: 11.4 / N,
  thickness: 0.2,
  width: 1,
  endRadius: 0.5,
};
const l = SHAPE.segmentLength;
const SCALE = 0.01; // cm → m, as the scene does
const template = buildStickMeshTemplate(SHAPE);

/** A bent, tilted stick; `i` varies the bend and placement so every stick differs. */
function bentPoses(i: number): PoseLike[] {
  const base = quatFromAxisAngle(vec3(Math.sin(i), 1, Math.cos(i)), 0.1 * i);
  const poses: PoseLike[] = [];
  let joint = vec3(i % 10, 0.5, Math.floor(i / 10));
  let total = 0;
  for (let k = 0; k < N; k++) {
    total += k === 0 ? 0 : 0.05 + 0.01 * ((i + k) % 7);
    const rotation = multiplyQuat(base, quatFromAxisAngle(vec3(0, 0, 1), total));
    const axis = rotateVec3(rotation, vec3(1, 0, 0));
    poses.push({ position: addVec3(joint, scaleVec3(axis, l / 2)), rotation });
    joint = addVec3(joint, scaleVec3(axis, l));
  }
  return poses;
}

interface StickFixture {
  poses: PoseLike[];
  deformer: StickMeshDeformer;
  positions: Float32Array;
  normals: Float32Array;
}

function fixtures(count: number): StickFixture[] {
  return Array.from({ length: count }, (_, i) => ({
    poses: bentPoses(i),
    deformer: new StickMeshDeformer(template, l),
    positions: new Float32Array(template.vertexCount * 3),
    normals: new Float32Array(template.vertexCount * 3),
  }));
}

const referenceFrame = (sticks: readonly StickFixture[]) => {
  for (const s of sticks) {
    deformStickMesh(template, new StickCurve(s.poses, l), SCALE, s.positions, s.normals);
  }
};

const deformerFrame = (sticks: readonly StickFixture[]) => {
  for (const s of sticks) {
    s.deformer.setPoses(s.poses);
    s.deformer.deform(SCALE, s.positions, s.normals);
  }
};

function heapBytesPerFrame(frame: (sticks: readonly StickFixture[]) => void, count: number) {
  const sticks = fixtures(count);
  for (let i = 0; i < 2000 / count; i++) frame(sticks); // warm up the JIT
  setFlagsFromString('--expose-gc');
  (runInNewContext('gc') as () => void)();
  // Short, so the reference's lower bound is not hidden by many GCs. The deformer's figure is
  // noise from the measurement itself (process.memoryUsage and loop bookkeeping), not mesh work.
  const frames = 20;
  const before = process.memoryUsage().heapUsed;
  for (let i = 0; i < frames; i++) frame(sticks);
  return (process.memoryUsage().heapUsed - before) / frames;
}

for (const count of [1, 50]) {
  const kB = (bytes: number) => `${(bytes / 1024).toFixed(1)} kB`;
  console.log(
    `heap growth per frame, ${count} stick(s): reference ${kB(heapBytesPerFrame(referenceFrame, count))}` +
      ` (a lower bound if a GC ran), deformer ${kB(heapBytesPerFrame(deformerFrame, count))}`,
  );
}

for (const count of [1, 50]) {
  test(`deform ${count} stick${count === 1 ? '' : 's'} (${template.vertexCount} vertices each)`, async ({
    bench,
  }) => {
    const sticks = fixtures(count);
    await bench.compare(
      bench('reference: new StickCurve + deformStickMesh', () => referenceFrame(sticks)),
      bench('StickMeshDeformer (allocation-free)', () => deformerFrame(sticks)),
    );
  });
}
