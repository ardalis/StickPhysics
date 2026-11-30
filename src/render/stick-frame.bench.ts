/**
 * The stick render loop's per-frame cost (#36), on real Jolt sticks, for 1 and 50 sticks: the
 * frame before #36 (`segmentPoses()` objects, `setPoses` / `colorize`, three.js's
 * `computeBoundingSphere()` over every vertex) against the frame `syncViews` runs now
 * (`readSegmentPoses` into a reused buffer, `setPoseBuffer` / `colorizeBuffer`, the deformer's
 * ring-point bounding sphere). Both deform the mesh with #31's `StickMeshDeformer`. The two
 * changed steps are also timed on their own.
 *
 * Run with `npm run bench`. Benchmarks report numbers only; they are not part of
 * `npm run verify`. Before the timings, this file prints each frame's heap growth, measured right
 * after a full GC (see `testing/heap.ts`).
 */
import * as THREE from 'three';
import { afterAll, test } from 'vitest';
import { loadJolt } from '../sim/jolt';
import { quatFromAxisAngle, vec3 } from '../sim/math';
import { createStick, type SegmentedStick } from '../sim/stick-body';
import { DEFAULT_STICK } from '../sim/stick-definition';
import { stressRatioPerRadian } from '../sim/tension';
import { stepFor } from '../sim/testing/helpers';
import { PhysicsWorld } from '../sim/world';
import { SEGMENT_POSE_STRIDE, StickMeshDeformer, buildStickMeshTemplate } from './stick-curve';
import { TensionColorizer } from './tension-colors';
import { heapGrowthPerCall } from './testing/heap';

await loadJolt();

const SCALE = 0.01; // cm → m, as the scene does

interface StickFixture {
  stick: SegmentedStick;
  deformer: StickMeshDeformer;
  colorizer: TensionColorizer;
  poses: Float64Array;
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  geometry: THREE.BufferGeometry;
  sphere: THREE.Sphere;
}

const cache = new Map<number, StickFixture[]>();
afterAll(() => {
  for (const sticks of cache.values()) sticks[0]?.stick.world.dispose();
});
/**
 * `count` bent sticks in one world, each with the buffers `addStickView` gives a view. Built once
 * per count and shared by the benches (a world per bench would exhaust Jolt's WASM heap).
 */
function fixtures(count: number): StickFixture[] {
  const cached = cache.get(count);
  if (cached) return cached;
  const built = buildFixtures(count);
  cache.set(count, built);
  return built;
}

function buildFixtures(count: number): StickFixture[] {
  const world = new PhysicsWorld({ gravity: vec3(0, 0, 0) });
  const sticks = Array.from({ length: count }, (_, i) => {
    const stick = createStick(world, DEFAULT_STICK, {
      position: vec3(15 * (i % 10), 10, 15 * Math.floor(i / 10)),
      rotation: quatFromAxisAngle(vec3(Math.sin(i), 1, Math.cos(i)), 0.1 * i),
    });
    stick.setRestAngles(stick.joints.map((_, k) => 0.05 + 0.01 * ((i + k) % 7)));
    return stick;
  });
  stepFor(world, 0.1); // let them bend
  return sticks.map((stick) => {
    const p = stick.params;
    const template = buildStickMeshTemplate({
      length: p.length,
      segmentLength: p.segmentLength,
      thickness: 2 * p.segmentHalfExtents.y,
      width: 2 * p.segmentHalfExtents.z,
      endRadius: p.endRadius,
    });
    const positions = new Float32Array(template.vertexCount * 3);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    return {
      stick,
      deformer: new StickMeshDeformer(template, p.segmentLength),
      colorizer: new TensionColorizer(
        template.ringS,
        template.vertexRing,
        p.segmentLength,
        stressRatioPerRadian(p),
        { relaxed: [0.8, 0.7, 0.5], half: [1, 0.5, 0], full: [1, 0, 0] },
      ),
      poses: new Float64Array(stick.segmentCount * SEGMENT_POSE_STRIDE),
      positions,
      normals: new Float32Array(template.vertexCount * 3),
      colors: new Float32Array(template.vertexCount * 3),
      geometry,
      sphere: new THREE.Sphere(),
    };
  });
}

const beforeFrame = (sticks: readonly StickFixture[]) => {
  for (const s of sticks) {
    const poses = s.stick.segmentPoses();
    s.deformer.setPoses(poses);
    s.deformer.deform(SCALE, s.positions, s.normals);
    s.colorizer.colorize(poses, s.colors);
    s.geometry.computeBoundingSphere();
  }
};

const afterFrame = (sticks: readonly StickFixture[]) => {
  for (const s of sticks) {
    const count = s.stick.readSegmentPoses(s.poses);
    s.deformer.setPoseBuffer(s.poses, count);
    s.deformer.deform(SCALE, s.positions, s.normals);
    s.colorizer.colorizeBuffer(s.poses, count, s.colors);
    s.deformer.boundingSphere(SCALE, s.sphere);
  }
};

const kB = (bytes: number) => `${(bytes / 1024).toFixed(2)} kB`;
for (const count of [1, 50]) {
  const sticks = fixtures(count);
  const growth = (frame: (s: readonly StickFixture[]) => void) => {
    for (let i = 0; i < 2000 / count; i++) frame(sticks); // warm up the JIT
    return heapGrowthPerCall(() => frame(sticks), 20);
  };
  console.log(
    `heap growth per frame, ${count} stick(s): before ${kB(growth(beforeFrame))},` +
      ` after ${kB(growth(afterFrame))}`,
  );
}

for (const count of [1, 50]) {
  const label = `${count} stick${count === 1 ? '' : 's'}`;

  test(`stick render frame, ${label}`, async ({ bench }) => {
    const sticks = fixtures(count);
    await bench.compare(
      bench('before: segmentPoses() + computeBoundingSphere()', () => beforeFrame(sticks)),
      bench('after: readSegmentPoses() + deformer.boundingSphere()', () => afterFrame(sticks)),
    );
  });

  test(`pose read, ${label}`, async ({ bench }) => {
    const sticks = fixtures(count);
    await bench.compare(
      bench('segmentPoses()', () => {
        for (const s of sticks) s.stick.segmentPoses();
      }),
      bench('readSegmentPoses()', () => {
        for (const s of sticks) s.stick.readSegmentPoses(s.poses);
      }),
    );
  });

  test(`bounds, ${label}`, async ({ bench }) => {
    const sticks = fixtures(count);
    afterFrame(sticks); // frames and vertices in place
    await bench.compare(
      bench('geometry.computeBoundingSphere()', () => {
        for (const s of sticks) s.geometry.computeBoundingSphere();
      }),
      bench('deformer.boundingSphere()', () => {
        // Frames are computed once per pose update; the bounds pass alone is what replaced
        // computeBoundingSphere in syncViews (deform() has just computed the frames there).
        for (const s of sticks) s.deformer.boundingSphere(SCALE, s.sphere);
      }),
    );
  });
}
