import { describe, expect, it } from 'vitest';
import {
  cameraZoomAllowed,
  holdCamera,
  releaseCamera,
  type CameraInputSwitches,
} from './camera-hold';

const freshControls = (): CameraInputSwitches => ({
  enabled: true,
  enableRotate: true,
  enableZoom: true,
  enablePan: true,
});

describe('camera hold', () => {
  it('a mouse press turns the controls off entirely', () => {
    const controls = freshControls();
    holdCamera(controls, false);
    expect(controls.enabled).toBe(false);
    expect(cameraZoomAllowed(controls)).toBe(false);
  });

  it('a finger keeps the controls tracking it, with rotation, zoom and pan off (#150)', () => {
    const controls = freshControls();
    holdCamera(controls, true);
    expect(controls).toEqual({
      enabled: true,
      enableRotate: false,
      enableZoom: false,
      enablePan: false,
    });
    expect(cameraZoomAllowed(controls)).toBe(false);
  });

  it('releasing gives every input back, after either kind of press', () => {
    for (const touch of [false, true]) {
      const controls = freshControls();
      holdCamera(controls, touch);
      releaseCamera(controls);
      expect(controls).toEqual(freshControls());
      expect(cameraZoomAllowed(controls)).toBe(true);
    }
  });

  it('the zoom keys work when nothing holds the camera', () => {
    expect(cameraZoomAllowed(freshControls())).toBe(true);
  });
});
