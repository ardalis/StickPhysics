import { describe, expect, it } from 'vitest';
import { quatFromAxisAngle, vec3 } from '../sim/math';
import { TensionColorizer, stressRatioAt, tensionColor, type TensionStops } from './tension-colors';

const STOPS: TensionStops = { relaxed: [1, 1, 1], half: [1, 0.5, 0], full: [1, 0, 0] };

const color = (ratio: number) => {
  const out = new Float32Array(3);
  tensionColor(ratio, STOPS, out, 0);
  return [...out];
};

describe('tensionColor', () => {
  it('runs from the relaxed colour through the half stop to the full stop, clamped', () => {
    expect(color(0)).toEqual([1, 1, 1]);
    expect(color(0.25)).toEqual([1, 0.75, 0.5]);
    expect(color(0.5)).toEqual([1, 0.5, 0]);
    expect(color(1)).toEqual([1, 0, 0]);
    expect(color(3)).toEqual([1, 0, 0]);
    expect(color(-1)).toEqual([1, 1, 1]);
    expect(color(Number.NaN)).toEqual([1, 1, 1]);
  });
});

describe('stressRatioAt', () => {
  // Three joints on a 4-segment stick of ℓ = 1: joints at s = −1, 0, 1; tips at ±2.
  const joints = [0.2, 0.6, 0.4];

  it('is the joint value at each joint and 0 at the tips', () => {
    expect(stressRatioAt(-1, 1, joints)).toBeCloseTo(0.2, 12);
    expect(stressRatioAt(0, 1, joints)).toBeCloseTo(0.6, 12);
    expect(stressRatioAt(1, 1, joints)).toBeCloseTo(0.4, 12);
    expect(stressRatioAt(-2, 1, joints)).toBe(0);
    expect(stressRatioAt(2, 1, joints)).toBe(0);
    expect(stressRatioAt(5, 1, joints)).toBe(0);
  });

  it('interpolates linearly in between', () => {
    expect(stressRatioAt(-0.5, 1, joints)).toBeCloseTo(0.4, 12);
    expect(stressRatioAt(1.5, 1, joints)).toBeCloseTo(0.2, 12);
  });
});

describe('TensionColorizer', () => {
  it('colours each vertex by its ring, from the bend between segments', () => {
    // Two segments of ℓ = 1, bent 0.1 rad at their joint (s = 0); rings at the tips and joint.
    const poses = [
      { position: vec3(-0.5, 0, 0), rotation: quatFromAxisAngle(vec3(0, 0, 1), 0) },
      { position: vec3(0.5, 0, 0), rotation: quatFromAxisAngle(vec3(0, 0, 1), 0.1) },
    ];
    const ringS = [-1, 0, 1];
    const vertexRing = [0, 1, 1, 2];
    // 5 per radian: the joint is at 0.5, the half stop.
    const colorizer = new TensionColorizer(ringS, vertexRing, 1, 5, STOPS);
    const out = new Float32Array(vertexRing.length * 3);
    expect(colorizer.colorize(poses, out)).toBe(true);
    expect(colorizer.jointRatios[0]).toBeCloseTo(0.5, 9);
    expect([...out.slice(0, 3)]).toEqual([1, 1, 1]);
    expect([...out.slice(3, 6)].map((v) => Number(v.toFixed(6)))).toEqual([1, 0.5, 0]);
    expect([...out.slice(6, 9)]).toEqual([...out.slice(3, 6)]);
    expect([...out.slice(9, 12)]).toEqual([1, 1, 1]);
    // Unchanged poses: nothing to upload.
    expect(colorizer.colorize(poses, out)).toBe(false);
  });

  it('repaints with a new relaxed colour from the held ratios, keeping the tension colours (#171)', () => {
    const poses = [
      { position: vec3(-0.5, 0, 0), rotation: quatFromAxisAngle(vec3(0, 0, 1), 0) },
      { position: vec3(0.5, 0, 0), rotation: quatFromAxisAngle(vec3(0, 0, 1), 0.05) },
    ];
    const ringS = [-1, 0, 1];
    const vertexRing = [0, 1, 1, 2];
    // 5 per radian: the joint is at 0.25, halfway to the half stop.
    const colorizer = new TensionColorizer(ringS, vertexRing, 1, 5, STOPS);
    const out = new Float32Array(vertexRing.length * 3);
    colorizer.colorize(poses, out);
    const round = (a: Float32Array) => [...a].map((v) => Number(v.toFixed(6)));
    expect(round(out.slice(3, 6))).toEqual([1, 0.75, 0.5]);

    colorizer.setRelaxedColor([0, 0, 1]);
    colorizer.repaint(out);
    expect(colorizer.jointRatios[0]).toBeCloseTo(0.25, 9);
    expect([...out.slice(0, 3)]).toEqual([0, 0, 1]); // unstressed tip: the new relaxed colour
    expect(round(out.slice(3, 6))).toEqual([0.5, 0.25, 0.5]); // the joint: blended from it
    expect([...out.slice(9, 12)]).toEqual([0, 0, 1]);

    colorizer.setRelaxedColor([1, 1, 1]);
    colorizer.repaint(out);
    expect(round(out.slice(3, 6))).toEqual([1, 0.75, 0.5]);
    // The poses did not move, so the next frame has nothing to upload.
    expect(colorizer.colorize(poses, out)).toBe(false);
  });

  it('repaint writes nothing before the first colorize', () => {
    const colorizer = new TensionColorizer([-1, 1], [0, 1], 1, 5, STOPS);
    const out = new Float32Array(6).fill(7);
    colorizer.repaint(out);
    expect([...out]).toEqual([7, 7, 7, 7, 7, 7]);
  });
});
