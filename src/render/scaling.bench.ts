/**
 * Render CPU cost against scene size (#17): the per-frame work `syncStickView` in `scene.ts`
 * does for every stick (interpolate the segment poses, #30; deform the mesh, #31; colour it by
 * tension; update its bounding sphere, #36) for 10, 50, 100 and 250 sticks of the physics
 * benchmark's scene (`src/sim/testing/stick-field.ts`). The physics step is timed separately in
 * `src/sim/scaling.bench.ts`.
 *
 * Not measured: uploading the buffers to the GPU and drawing them, which need a browser.
 * three.js draws one mesh per stick (one draw call each), with its vertex buffers re-uploaded
 * every frame the poses change.
 *
 * Run with `npm run bench`. Benchmarks report numbers only; they are not part of
 * `npm run verify`.
 */
import * as THREE from 'three';
import { test } from 'vitest';
import { loadJolt } from '../sim/jolt';
import type { SegmentedStick } from '../sim/stick-body';
import { stressRatioPerRadian } from '../sim/tension';
import { STICK_COUNTS, stickField } from '../sim/testing/stick-field';
import { SegmentPoseInterpolator } from './pose-interpolation';
import { StickMeshDeformer, buildStickMeshTemplate } from './stick-curve';
import { TensionColorizer } from './tension-colors';

await loadJolt();

const SCALE = 0.01; // cm → m, as the scene does
/** Draw halfway between two physics frames, as slow motion does on most display frames. */
const ALPHA = 0.5;

interface StickView {
  readonly stick: SegmentedStick;
  readonly interpolator: SegmentPoseInterpolator;
  readonly deformer: StickMeshDeformer;
  readonly colorizer: TensionColorizer;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly colors: Float32Array;
  readonly sphere: THREE.Sphere;
}

/** The buffers `addStickView` gives one stick. */
function viewFor(stick: SegmentedStick): StickView {
  const p = stick.params;
  const template = buildStickMeshTemplate({
    length: p.length,
    segmentLength: p.segmentLength,
    thickness: 2 * p.segmentHalfExtents.y,
    width: 2 * p.segmentHalfExtents.z,
    endRadius: p.endRadius,
  });
  return {
    stick,
    interpolator: new SegmentPoseInterpolator(stick.segmentCount),
    deformer: new StickMeshDeformer(template, p.segmentLength),
    colorizer: new TensionColorizer(
      template.ringS,
      template.vertexRing,
      p.segmentLength,
      stressRatioPerRadian(p),
      { relaxed: [0.8, 0.7, 0.5], half: [1, 0.5, 0], full: [1, 0, 0] },
    ),
    positions: new Float32Array(template.vertexCount * 3),
    normals: new Float32Array(template.vertexCount * 3),
    colors: new Float32Array(template.vertexCount * 3),
    sphere: new THREE.Sphere(),
  };
}

/** One display frame that sees a new physics frame, for every stick. */
function drawFrame(views: readonly StickView[], frame: number): void {
  for (const v of views) {
    const count = v.interpolator.update(v.stick, frame, ALPHA);
    const poses = v.interpolator.output;
    v.deformer.setPoseBuffer(poses, count);
    v.deformer.deform(SCALE, v.positions, v.normals);
    v.colorizer.colorizeBuffer(poses, count, v.colors);
    v.deformer.boundingSphere(SCALE, v.sphere);
  }
}

for (const count of STICK_COUNTS) {
  test(`stick render CPU per frame, ${count} sticks`, { timeout: 600_000 }, async ({ bench }) => {
    const { world, sticks } = stickField(count);
    try {
      const views = sticks.map(viewFor);
      let frame = 0;
      drawFrame(views, frame); // the first update snaps; time the blending ones
      await bench('interpolate + deform + colour + bounds', () => drawFrame(views, ++frame)).run();
    } finally {
      world.dispose();
    }
  });
}
