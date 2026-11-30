import { describe, expect, it } from 'vitest';
import { EMPTY_SCENE, addStick, minimumHeight, updateStick } from '../sim/scene-description';
import { STICK_PRESETS } from '../sim/stick-definition';
import { MAX_BEND_POINTS } from '../sim/bend-profile';
import {
  addBendPointPatch,
  bendDisplayValue,
  bendFieldSpec,
  bendPatch,
  canAddBendPoint,
  removeBendPointPatch,
  displayValue,
  fieldSpec,
  formatDisplay,
  liftOf,
  nudgedValue,
  parseDisplay,
  posePatch,
  wrapDegrees,
} from './builder-format';

const standard = STICK_PRESETS.standard;
const resting = addStick(EMPTY_SCENE, standard).scene.sticks[0]!;

describe('builder pose fields', () => {
  it('shows positions in mm, angles in degrees, and lift 0 for a resting stick', () => {
    const stick = updateStick(addStick(EMPTY_SCENE, standard).scene, 'stick-1', {
      pose: { x: 1.5, z: -2, yaw: Math.PI / 4 },
    }).sticks[0]!;
    expect(displayValue(stick, 'x')).toBeCloseTo(15, 10);
    expect(displayValue(stick, 'z')).toBeCloseTo(-20, 10);
    expect(displayValue(stick, 'yaw')).toBeCloseTo(45, 10);
    expect(displayValue(stick, 'lift')).toBeCloseTo(0, 10);
  });

  it('lift sets the centre height above the lowest clearance', () => {
    const patch = posePatch(resting, 'lift', 12);
    expect(patch.height).toBeCloseTo(minimumHeight(standard, 0) + 1.2, 10);
  });

  it('changing the tilt keeps the lift, so a tilted stick never starts in the ground', () => {
    const lifted = { ...resting, pose: { ...resting.pose, height: resting.pose.height + 0.5 } };
    const patch = posePatch(lifted, 'tilt', 20);
    const tilted = { ...lifted, pose: { ...lifted.pose, ...patch } };
    expect(tilted.pose.tilt).toBeCloseTo((20 * Math.PI) / 180, 12);
    expect(liftOf(tilted)).toBeCloseTo(0.5, 10);
  });

  it('turn wraps to (−180°, 180°]', () => {
    expect(posePatch(resting, 'yaw', 270).yaw).toBeCloseTo(-Math.PI / 2, 12);
    expect(wrapDegrees(-180)).toBe(180);
    expect(wrapDegrees(540)).toBe(180);
    expect(wrapDegrees(-190)).toBe(170);
  });

  it('nudges snap to the step grid and stay in range', () => {
    const x = fieldSpec('x');
    expect(nudgedValue(x, 12.3, 1, false)).toBe(13);
    expect(nudgedValue(x, 12.3, -1, false)).toBe(12);
    expect(nudgedValue(x, 12, 1, false)).toBe(13);
    expect(nudgedValue(x, 12, 1, true)).toBe(20);
    expect(nudgedValue(x, 900, 1, true)).toBe(900);
    expect(nudgedValue(fieldSpec('lift'), 0, -1, false)).toBe(0);
    expect(nudgedValue(fieldSpec('yaw'), 180, 1, true)).toBe(-135);
  });

  it('formats and parses display values', () => {
    expect(formatDisplay(1.23456)).toBe('1.23');
    expect(formatDisplay(-0.001)).toBe('0');
    expect(parseDisplay(' 4.5 ')).toBe(4.5);
    expect(parseDisplay('')).toBeUndefined();
    expect(parseDisplay('abc')).toBeUndefined();
  });
});

describe('builder bend fields (#47)', () => {
  const half = 57; // mm, the standard stick's half length
  const withBend = (bend: { at: number; offset: number }[], lift = 0) => {
    const height = minimumHeight(standard, 0, bend) + lift;
    return updateStick(EMPTY_SCENE_WITH_ONE, 'stick-1', { pose: { bend, height } }).sticks[0]!;
  };
  const EMPTY_SCENE_WITH_ONE = addStick(EMPTY_SCENE, standard).scene;

  it('adds points at the centre, then the ends, then between, without moving the stick', () => {
    let stick = resting;
    const ats: number[] = [];
    for (let i = 0; i < MAX_BEND_POINTS; i++) {
      const patch = addBendPointPatch(stick)!;
      stick = updateStick(EMPTY_SCENE_WITH_ONE, 'stick-1', { pose: { ...stick.pose, ...patch } })
        .sticks[0]!;
      ats.push(bendDisplayValue(stick, i, 'at'));
    }
    expect(ats.slice(0, 3)).toEqual([0, -half, half]);
    expect(ats.slice(3).map(Math.abs)).toEqual([28.5, 28.5, 42.75]);
    // Added on the straight stick's line, so it is still straight and still resting.
    expect(stick.pose.bend!.every((p) => Math.abs(p.offset) < 1e-9)).toBe(true);
    expect(liftOf(stick)).toBeCloseTo(0, 9);
    expect(canAddBendPoint(stick)).toBe(false);
    expect(addBendPointPatch(stick)).toBeUndefined();
  });

  it('adds a point on the current shape', () => {
    const arch = withBend([
      { at: -5.7, offset: 0 },
      { at: 0, offset: 0.3 },
      { at: 5.7, offset: 0 },
    ]);
    const patch = addBendPointPatch(arch)!;
    const added = patch.bend!.at(-1)!;
    expect(Math.abs(added.at)).toBeCloseTo(2.85, 9);
    expect(added.offset).toBeGreaterThan(0.1); // on the arch, not back on the straight line
  });

  it('edits a point in mm and keeps the lift', () => {
    const stick = withBend(
      [
        { at: -5.7, offset: 0 },
        { at: 0, offset: 0 },
        { at: 5.7, offset: 0 },
      ],
      0.5,
    );
    const patch = bendPatch(stick, 1, 'offset', -3);
    expect(patch.bend![1]).toEqual({ at: 0, offset: -0.3 });
    const edited = updateStick(EMPTY_SCENE_WITH_ONE, 'stick-1', { pose: patch }).sticks[0]!;
    expect(liftOf(edited)).toBeCloseTo(0.5, 9);
    expect(bendDisplayValue(edited, 1, 'offset')).toBeCloseTo(-3, 9);
    expect(() => bendPatch(stick, 5, 'at', 0)).toThrow(RangeError);
    const removed = removeBendPointPatch(edited, 1);
    expect(removed.bend).toHaveLength(2);
    expect(removed.height).toBeCloseTo(minimumHeight(standard, 0, removed.bend) + 0.5, 9);
  });

  it('nudges an offset by 0.1 mm and an along by 1 mm, within range', () => {
    expect(nudgedValue(bendFieldSpec('offset'), 0.25, 1, false)).toBeCloseTo(0.3, 9);
    expect(nudgedValue(bendFieldSpec('at'), 12.3, -1, true)).toBe(10);
    expect(nudgedValue(bendFieldSpec('offset'), 50, 1, true)).toBe(50);
  });
});
