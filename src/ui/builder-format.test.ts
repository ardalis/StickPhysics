import { describe, expect, it } from 'vitest';
import { EMPTY_SCENE, addStick, minimumHeight, updateStick } from '../sim/scene-description';
import { STICK_PRESETS } from '../sim/stick-definition';
import {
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
