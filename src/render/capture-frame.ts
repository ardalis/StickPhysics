/**
 * Framing for a clean image capture (#169): which part of the view to render, and at what size,
 * so the sticks fill the image at full resolution however far the camera is zoomed out.
 *
 * Pure (no Three.js): `scene.ts` projects the sticks' vertices and passes them here in view pixels
 * (CSS px, origin top left, y down). The result is a window for `PerspectiveCamera.setViewOffset`
 * in the same units, so the capture keeps the view's exact perspective.
 */

export interface CaptureFramePoint {
  readonly x: number;
  readonly y: number;
}

export interface CaptureFrameInput {
  /** The view's size, CSS px. */
  readonly viewWidth: number;
  readonly viewHeight: number;
  /** The subject's projected vertices, view px. Empty: nothing to frame. */
  readonly points: readonly CaptureFramePoint[];
  /** False if any vertex is behind the camera: its projection is meaningless, frame the view. */
  readonly allInFront: boolean;
  /** Longest edge of the output image, px. */
  readonly longEdge: number;
  /** Margin around the subject, as a share of its larger side. */
  readonly margin?: number;
}

export interface CaptureFrame {
  /** The window to render, view px (may extend past the view: sticks partly off screen). */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** Output image size, px (whole numbers, at least 1). */
  readonly outputWidth: number;
  readonly outputHeight: number;
  /** Whether the window is cropped to the subject (false: the whole view). */
  readonly cropped: boolean;
}

export const DEFAULT_CAPTURE_MARGIN = 0.04;
/** The window may reach this many view sizes past each edge of the view, no further. */
const MAX_OVERHANG = 1;
/** A subject smaller than this on screen, view px, is framed as the whole view. */
const MIN_SUBJECT_PX = 0.5;

export function captureFrame(input: CaptureFrameInput): CaptureFrame {
  const { viewWidth, viewHeight, points, allInFront, longEdge } = input;
  const margin = input.margin ?? DEFAULT_CAPTURE_MARGIN;
  const whole = { x: 0, y: 0, width: viewWidth, height: viewHeight, cropped: false };
  let window = whole;

  if (allInFront && points.length > 0) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const { x, y } of points) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    const subjectWidth = maxX - minX;
    const subjectHeight = maxY - minY;
    if (
      Number.isFinite(subjectWidth) &&
      Number.isFinite(subjectHeight) &&
      Math.max(subjectWidth, subjectHeight) >= MIN_SUBJECT_PX
    ) {
      const pad = margin * Math.max(subjectWidth, subjectHeight);
      const left = Math.max(minX - pad, -MAX_OVERHANG * viewWidth);
      const top = Math.max(minY - pad, -MAX_OVERHANG * viewHeight);
      const right = Math.min(maxX + pad, (1 + MAX_OVERHANG) * viewWidth);
      const bottom = Math.min(maxY + pad, (1 + MAX_OVERHANG) * viewHeight);
      if (right > left && bottom > top) {
        window = { x: left, y: top, width: right - left, height: bottom - top, cropped: true };
      }
    }
  }

  const scale = longEdge / Math.max(window.width, window.height);
  return {
    ...window,
    outputWidth: Math.max(1, Math.round(window.width * scale)),
    outputHeight: Math.max(1, Math.round(window.height * scale)),
  };
}
