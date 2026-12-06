import { describe, expect, it } from 'vitest';
import { captureFrame } from './capture-frame';

const view = { viewWidth: 800, viewHeight: 600 };

describe('captureFrame (#169)', () => {
  it('crops to the projected points with a margin of the larger side', () => {
    const frame = captureFrame({
      ...view,
      points: [
        { x: 300, y: 250 },
        { x: 500, y: 350 },
        { x: 400, y: 300 },
      ],
      allInFront: true,
      longEdge: 1000,
      margin: 0.1,
    });
    // Subject 200 × 100; margin 0.1 × 200 = 20 on every side.
    expect(frame).toMatchObject({ x: 280, y: 230, width: 240, height: 140, cropped: true });
  });

  it('scales the window so its longer side is the long edge, keeping its aspect', () => {
    const frame = captureFrame({
      ...view,
      points: [
        { x: 100, y: 100 },
        { x: 140, y: 200 },
      ],
      allInFront: true,
      longEdge: 3000,
      margin: 0,
    });
    expect(frame.outputHeight).toBe(3000);
    expect(frame.outputWidth).toBe(1200);
  });

  it('renders a small on-screen subject at the full long edge (zoomed-out camera)', () => {
    const frame = captureFrame({
      ...view,
      points: [
        { x: 399, y: 299 },
        { x: 401, y: 300 },
      ],
      allInFront: true,
      longEdge: 3000,
      margin: 0,
    });
    expect(frame.outputWidth).toBe(3000);
    expect(frame.outputHeight).toBe(1500);
  });

  it('frames the whole view when a point is behind the camera', () => {
    const frame = captureFrame({
      ...view,
      points: [{ x: 1, y: 1 }],
      allInFront: false,
      longEdge: 1600,
    });
    expect(frame).toEqual({
      x: 0,
      y: 0,
      width: 800,
      height: 600,
      outputWidth: 1600,
      outputHeight: 1200,
      cropped: false,
    });
  });

  it('frames the whole view with no points or a single point', () => {
    for (const points of [[], [{ x: 5, y: 5 }]]) {
      const frame = captureFrame({ ...view, points, allInFront: true, longEdge: 800 });
      expect(frame.cropped).toBe(false);
      expect([frame.outputWidth, frame.outputHeight]).toEqual([800, 600]);
    }
  });

  it('keeps sticks partly off screen, but no more than one view size past an edge', () => {
    const frame = captureFrame({
      ...view,
      points: [
        { x: -100, y: 100 },
        { x: 100_000, y: 200 },
      ],
      allInFront: true,
      longEdge: 1000,
      margin: 0,
    });
    expect(frame.x).toBe(-100);
    expect(frame.x + frame.width).toBe(1600);
  });

  it('ignores non-finite points', () => {
    const frame = captureFrame({
      ...view,
      points: [
        { x: 10, y: 10 },
        { x: Number.NaN, y: 5 },
        { x: 20, y: 30 },
      ],
      allInFront: true,
      longEdge: 100,
      margin: 0,
    });
    expect(frame).toMatchObject({ x: 10, y: 10, width: 10, height: 20 });
  });

  it('never returns a zero-sized image', () => {
    const frame = captureFrame({
      ...view,
      points: [
        { x: 0, y: 0 },
        { x: 1000, y: 0.001 },
      ],
      allInFront: true,
      longEdge: 100,
      margin: 0,
    });
    expect(frame.outputHeight).toBeGreaterThanOrEqual(1);
  });
});
