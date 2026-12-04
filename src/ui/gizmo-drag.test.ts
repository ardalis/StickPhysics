import { describe, expect, it } from 'vitest';
import {
  EMPTY_SCENE,
  MAX_START_HEIGHT,
  addStick,
  minimumHeight,
  updateStick,
  type SceneStickDescription,
  type StickPose,
} from '../sim/scene-description';
import { sceneLap, syncCrossings, unweaveScene } from '../sim/scene-crossings';
import { STICK_PRESETS } from '../sim/stick-definition';
import { T_BAND_STICK, tBandWeave } from '../sim/testing/crowded-weave';
import { liftOf } from './builder-format';
import {
  CLEAR_RELEASE,
  GIZMO_SNAP,
  clearDragRelease,
  gizmoDragMessage,
  gizmoPosePatch,
  snapTo,
} from './gizmo-drag';

const deg = (d: number) => (d * Math.PI) / 180;

/** A standard stick at `pose` (merged over one resting at the origin). */
function stickAt(pose: Partial<StickPose> = {}): SceneStickDescription {
  const { scene, id } = addStick(EMPTY_SCENE, STICK_PRESETS.standard);
  const s = scene.sticks.find((x) => x.id === id)!;
  return updateStick(scene, id, { pose: { ...s.pose, x: 0, z: 0, ...pose } }).sticks[0]!;
}

const applied = (s: SceneStickDescription, patch: Partial<StickPose>) => ({
  ...s,
  pose: { ...s.pose, ...patch },
});

describe('snapTo', () => {
  it('rounds to the nearest multiple of the step', () => {
    expect(snapTo(12.3, 10)).toBe(10);
    expect(snapTo(15, 10)).toBe(20);
    expect(snapTo(-14.9, 10)).toBe(-10);
    expect(snapTo(7.4, 15)).toBe(0);
    expect(snapTo(7.6, 15)).toBe(15);
  });

  it('never gives −0', () => {
    expect(Object.is(snapTo(-0.2, 10), 0)).toBe(true);
  });
});

describe('gizmoPosePatch: move', () => {
  it('adds the drag and snaps x and z to the 10 mm grid', () => {
    const start = stickAt({ x: 0.3, z: -0.2 }); // 3 mm, −2 mm
    // Drag 2.4 cm along x and 1.6 cm along z: 27 mm and 14 mm, snapped to 30 and 10 mm.
    const patch = gizmoPosePatch(start, { handle: 'move', dx: 2.4, dz: 1.6 }, true);
    expect(patch.x).toBeCloseTo(3, 9);
    expect(patch.z).toBeCloseTo(1, 9);
    expect(GIZMO_SNAP.positionMm).toBe(10);
  });

  it('moves freely without snapping', () => {
    const start = stickAt({ x: 0.3 });
    const patch = gizmoPosePatch(start, { handle: 'move', dx: 2.4, dz: -1.6 }, false);
    expect(patch.x).toBeCloseTo(2.7, 9);
    expect(patch.z).toBeCloseTo(-1.6, 9);
  });

  it('stays on the ground area (±900 mm)', () => {
    const patch = gizmoPosePatch(stickAt(), { handle: 'move', dx: 500, dz: -500 }, true);
    expect(patch.x).toBeCloseTo(90, 9);
    expect(patch.z).toBeCloseTo(-90, 9);
  });

  it('leaves the height, turn and tilt alone', () => {
    const patch = gizmoPosePatch(stickAt(), { handle: 'move', dx: 1, dz: 1 }, true);
    expect(Object.keys(patch).sort()).toEqual(['x', 'z']);
  });
});

describe('gizmoPosePatch: lift', () => {
  it('snaps the lift (the gap under the stick) to 5 mm', () => {
    const start = stickAt();
    const patch = gizmoPosePatch(start, { handle: 'lift', dy: 1.3 }, true); // 13 mm → 15 mm
    expect(liftOf(applied(start, patch))).toBeCloseTo(1.5, 9);
  });

  it('never goes into the ground', () => {
    const start = stickAt();
    const patch = gizmoPosePatch(start, { handle: 'lift', dy: -5 }, false);
    expect(patch.height).toBeCloseTo(minimumHeight(start.definition, 0), 9);
  });

  it('stops at the highest start height', () => {
    const patch = gizmoPosePatch(stickAt(), { handle: 'lift', dy: 500 }, true);
    expect(patch.height).toBeCloseTo(MAX_START_HEIGHT, 9);
  });
});

describe('gizmoPosePatch: turn', () => {
  it('snaps the turn to 15°', () => {
    const start = stickAt({ yaw: deg(10) });
    const patch = gizmoPosePatch(start, { handle: 'turn', angle: deg(28) }, true); // 38° → 45°
    expect(patch.yaw).toBeCloseTo(deg(45), 9);
  });

  it('wraps past half a turn', () => {
    const start = stickAt({ yaw: deg(170) });
    const patch = gizmoPosePatch(start, { handle: 'turn', angle: deg(25) }, true); // 195° → −165°
    expect(patch.yaw).toBeCloseTo(deg(-165), 9);
  });

  it('turns freely without snapping', () => {
    const patch = gizmoPosePatch(stickAt(), { handle: 'turn', angle: deg(7) }, false);
    expect(patch.yaw).toBeCloseTo(deg(7), 9);
  });
});

describe('gizmoPosePatch: tilt', () => {
  it('snaps the tilt to 15° and keeps the lift', () => {
    const start = applied(stickAt(), { height: minimumHeight(STICK_PRESETS.standard, 0) + 1 });
    const patch = gizmoPosePatch(start, { handle: 'tilt', angle: deg(20) }, true);
    expect(patch.tilt).toBeCloseTo(deg(15), 9);
    expect(liftOf(applied(start, patch))).toBeCloseTo(1, 9);
  });

  it('stays within ±90°', () => {
    const patch = gizmoPosePatch(stickAt(), { handle: 'tilt', angle: deg(-200) }, false);
    expect(patch.tilt).toBeCloseTo(deg(-90), 9);
  });

  it('keeps the centre at most 100 cm up', () => {
    const start = applied(stickAt(), { height: MAX_START_HEIGHT });
    const patch = gizmoPosePatch(start, { handle: 'tilt', angle: deg(45) }, true);
    expect(patch.height).toBeLessThanOrEqual(MAX_START_HEIGHT);
  });
});

describe('gizmoDragMessage', () => {
  it('says where the drag left the stick, in the panel’s units', () => {
    const s = stickAt({ x: 3, z: -1, yaw: deg(45), tilt: deg(-15) });
    expect(gizmoDragMessage('Stick 2', 'move', s)).toBe('Moved Stick 2 to X 30 mm, Z -10 mm.');
    expect(gizmoDragMessage('Stick 2', 'turn', s)).toBe('Turned Stick 2 to 45°.');
    expect(gizmoDragMessage('Stick 2', 'tilt', s)).toBe('Tilted Stick 2 to -15°.');
    expect(gizmoDragMessage('Stick 2', 'lift', stickAt())).toBe('Lifted Stick 2 to 0 mm.');
  });
});

describe('clearDragRelease: a woven stick released lying on another (#166)', () => {
  const T_BAND = tBandWeave();
  const column = T_BAND.sticks.find((s) => s.id === T_BAND_STICK)!;
  /** {@link T_BAND} with the column moved by `pose`, crossings kept in step. */
  const released = (pose: Partial<StickPose>) =>
    syncCrossings(updateStick(T_BAND, T_BAND_STICK, { pose }), T_BAND.crossings);
  const withPatch = (scene: ReturnType<typeof released>, patch: Partial<StickPose>) =>
    syncCrossings(updateStick(scene, T_BAND_STICK, { pose: patch }), T_BAND.crossings);
  /** The column as it was before a drag, at `x` cm. */
  const startAt = (x: number) => ({ ...column, pose: { ...column.pose, x } });

  it('moves a snapped release past the band, on the grid, going on with the drag', () => {
    const scene = released({ x: 6 });
    expect(sceneLap(scene)).toBeDefined();
    const patch = clearDragRelease(scene, T_BAND_STICK, startAt(4), 'move', true)!;
    expect(patch.x).toBeCloseTo(7, 9);
    expect(patch.z).toBeCloseTo(column.pose.z, 9);
    expect(sceneLap(withPatch(scene, patch))).toBeUndefined();
  });

  it('moves a snapped release back before the band when dragged the other way', () => {
    const scene = released({ x: 6 });
    const patch = clearDragRelease(scene, T_BAND_STICK, startAt(8), 'move', true)!;
    expect(patch.x).toBeCloseTo(5, 9);
    expect(patch.z).toBeCloseTo(column.pose.z, 9);
  });

  it('moves a free release to the nearest clear spot, just outside the band', () => {
    const scene = released({ x: 6 });
    const patch = clearDragRelease(scene, T_BAND_STICK, startAt(4), 'move', false)!;
    expect(patch.z).toBeCloseTo(column.pose.z, 9);
    expect(Math.abs(patch.x! - 6)).toBeLessThanOrEqual(0.3);
    expect(sceneLap(withPatch(scene, patch))).toBeUndefined();
    // The nearest: half a search step closer would still lie on the row.
    const step = CLEAR_RELEASE.freePositionMm / 10;
    const closer = patch.x! + (patch.x! > 6 ? -step : step);
    expect(sceneLap(withPatch(scene, { x: closer }))).toBeDefined();
  });

  it('turns a release that lies on a row to the nearest clear angle', () => {
    // At x = 7 cm the column turned 105° and more lays its side on the rows' ends.
    const scene = released({ x: 7, yaw: deg(105) });
    expect(sceneLap(scene)).toBeDefined();
    const start = { ...column, pose: { ...column.pose, x: 7 } };
    // Snapped: back to 90° (120° still lies on them).
    const snapped = clearDragRelease(scene, T_BAND_STICK, start, 'turn', true)!;
    expect(Object.keys(snapped)).toEqual(['yaw']);
    expect(snapped.yaw).toBeCloseTo(deg(90), 9);
    // Free: a few degrees back, clear.
    const free = clearDragRelease(scene, T_BAND_STICK, start, 'turn', false)!;
    expect(free.yaw!).toBeLessThan(deg(105));
    expect(free.yaw!).toBeGreaterThanOrEqual(deg(90));
    expect(sceneLap(withPatch(scene, free))).toBeUndefined();
  });

  it('gives up when nothing within reach is clear', () => {
    // In the band, turning the column up to 30° either way still lays it on a row's end.
    const scene = released({ x: 6 });
    expect(clearDragRelease(scene, T_BAND_STICK, startAt(6), 'turn', true)).toBeUndefined();
  });

  it('leaves a clear release, a plain scene, and the lift and tilt handles alone', () => {
    expect(
      clearDragRelease(released({ x: 6.5 }), T_BAND_STICK, startAt(4), 'move', true),
    ).toBeUndefined();
    const plain = unweaveScene(released({ x: 6 }));
    expect(clearDragRelease(plain, T_BAND_STICK, startAt(4), 'move', true)).toBeUndefined();
    for (const handle of ['lift', 'tilt'] as const) {
      expect(
        clearDragRelease(released({ x: 6 }), T_BAND_STICK, startAt(4), handle, true),
      ).toBeUndefined();
    }
  });
});
