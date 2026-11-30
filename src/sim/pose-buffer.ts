/**
 * The packed segment-pose layout shared by `SegmentedStick.readSegmentPoses` and the renderer
 * (#36). Its own module, free of Jolt, so the render code can import it without pulling the
 * lazy-loaded physics chunk into the initial bundle.
 *
 * Segment i occupies `[i·SEGMENT_POSE_STRIDE, (i + 1)·SEGMENT_POSE_STRIDE)`: position x, y, z,
 * then rotation x, y, z, w, in sim units.
 */
export const SEGMENT_POSE_STRIDE = 7;
