import { describe, expect, it } from 'vitest';
import { rotateVec3, vec3 } from './math';
import {
  EMPTY_SCENE,
  MAX_SCENE_STICKS,
  addStick,
  duplicateStick,
  minimumHeight,
  nextStickId,
  poseErrors,
  removeStick,
  restingPose,
  sceneDescriptionErrors,
  setAllHeld,
  stickRotation,
  updateStick,
  type SceneDescription,
} from './scene-description';
import { STICK_PRESETS } from './stick-definition';

const standard = STICK_PRESETS.standard;
const jumbo = STICK_PRESETS.jumbo;
// Standard stick: 114 mm long, 2 mm thick, 10 mm wide → 5.7 cm half length, 0.1 cm half thickness.
const HALF_LENGTH = 5.7;
const HALF_THICKNESS = 0.1;

function sceneWith(n: number): SceneDescription {
  let scene = EMPTY_SCENE;
  for (let i = 0; i < n; i++) scene = addStick(scene, standard).scene;
  return scene;
}

describe('scene description', () => {
  it('adds held sticks lying on the ground, spaced along z so they do not overlap', () => {
    const scene = sceneWith(3);
    expect(scene.sticks.map((s) => s.id)).toEqual(['stick-1', 'stick-2', 'stick-3']);
    expect(scene.sticks.every((s) => s.held)).toBe(true);
    expect(scene.sticks.map((s) => s.pose.height)).toEqual([
      HALF_THICKNESS,
      HALF_THICKNESS,
      HALF_THICKNESS,
    ]);
    // 1 cm width + 1 cm gap between neighbours.
    expect(scene.sticks.map((s) => s.pose.z)).toEqual([0, 2, 4]);
    expect(sceneDescriptionErrors(scene)).toEqual([]);
  });

  it('is immutable and JSON-safe', () => {
    const before = sceneWith(1);
    const after = updateStick(before, 'stick-1', { pose: { x: 3 } });
    expect(before.sticks[0]!.pose.x).toBe(0);
    expect(after.sticks[0]!.pose.x).toBe(3);
    expect(Object.isFrozen(after.sticks)).toBe(true);
    expect(JSON.parse(JSON.stringify(after))).toEqual(after);
  });

  it('never reuses an id after a removal', () => {
    let scene = sceneWith(2);
    scene = removeStick(scene, 'stick-2');
    expect(nextStickId(scene)).toBe('stick-2');
    scene = removeStick(sceneWith(3), 'stick-1');
    expect(addStick(scene, standard).id).toBe('stick-4');
  });

  it('updates part of a pose and keeps the rest', () => {
    const scene = updateStick(sceneWith(1), 'stick-1', {
      pose: { height: 2, yaw: 0.5 },
      held: false,
      definition: jumbo,
    });
    expect(scene.sticks[0]).toMatchObject({
      held: false,
      definition: jumbo,
      pose: { x: 0, z: 0, height: 2, yaw: 0.5, tilt: 0 },
    });
  });

  it('duplicates a stick one width plus 1 cm beside it, across its heading, with its held flag', () => {
    let scene = updateStick(sceneWith(1), 'stick-1', { pose: { x: 2, yaw: 1 }, held: false });
    const dup = duplicateStick(scene, 'stick-1');
    scene = dup.scene;
    expect(dup.id).toBe('stick-2');
    expect(scene.sticks[1]).toMatchObject({ held: false, pose: { yaw: 1 }, definition: standard });
    // Across the stick: its z axis turned by the yaw, (sin yaw, cos yaw) in plan (#160).
    const { x, z } = scene.sticks[1]!.pose;
    expect(x).toBeCloseTo(2 + 2 * Math.sin(1), 12);
    expect(z).toBeCloseTo(2 * Math.cos(1), 12);
    // An unturned stick's copy still goes along +z.
    const flat = duplicateStick(sceneWith(1), 'stick-1').scene.sticks[1]!.pose;
    expect(flat).toMatchObject({ x: 0, z: 2 });
  });

  it('keeps a bend frozen and leaves a straight one out (#47)', () => {
    const bend = [{ at: 1, offset: 0.1 }];
    let scene = updateStick(sceneWith(1), 'stick-1', { pose: { bend } });
    const pose = scene.sticks[0]!.pose;
    expect(pose.bend).toEqual(bend);
    expect(pose.bend).not.toBe(bend);
    expect(Object.isFrozen(pose.bend) && Object.isFrozen(pose.bend![0])).toBe(true);
    scene = updateStick(scene, 'stick-1', { pose: { bend: [] } });
    expect('bend' in scene.sticks[0]!.pose).toBe(false);
  });

  it('holds or releases every stick', () => {
    const released = setAllHeld(sceneWith(2), false);
    expect(released.sticks.every((s) => !s.held)).toBe(true);
    expect(setAllHeld(released, true).sticks.every((s) => s.held)).toBe(true);
  });

  it('throws on an unknown id', () => {
    expect(() => updateStick(EMPTY_SCENE, 'nope', {})).toThrow(RangeError);
    expect(() => removeStick(EMPTY_SCENE, 'nope')).toThrow(RangeError);
    expect(() => duplicateStick(EMPTY_SCENE, 'nope')).toThrow(RangeError);
  });

  it('rotation: yaw turns about +y, tilt raises the +x end', () => {
    const end = vec3(HALF_LENGTH, 0, 0);
    const tilted = rotateVec3(stickRotation({ yaw: 0, tilt: Math.PI / 6 }), end);
    expect(tilted.y).toBeCloseTo(HALF_LENGTH / 2, 10);
    const turned = rotateVec3(stickRotation({ yaw: Math.PI / 2, tilt: 0 }), end);
    expect(turned.x).toBeCloseTo(0, 10);
    expect(turned.z).toBeCloseTo(-HALF_LENGTH, 10);
    // Tilt is about the stick's own width axis, so a turned and tilted stick still rises.
    const both = rotateVec3(stickRotation({ yaw: Math.PI / 2, tilt: Math.PI / 6 }), end);
    expect(both.y).toBeCloseTo(HALF_LENGTH / 2, 10);
  });

  it('minimum height clears the lowest corner of a tilted stick', () => {
    expect(minimumHeight(standard, 0)).toBeCloseTo(HALF_THICKNESS, 12);
    const tilt = 0.2;
    expect(minimumHeight(standard, tilt)).toBeCloseTo(
      HALF_LENGTH * Math.sin(tilt) + HALF_THICKNESS * Math.cos(tilt),
      12,
    );
    expect(minimumHeight(standard, -tilt)).toBeCloseTo(minimumHeight(standard, tilt), 12);
    expect(restingPose(standard, 1, 2, 3)).toEqual({
      x: 1,
      z: 2,
      height: HALF_THICKNESS,
      yaw: 3,
      tilt: 0,
    });
  });

  describe('validation', () => {
    const stick = sceneWith(1).sticks[0]!;
    const errorsFor = (pose: Partial<typeof stick.pose>) =>
      poseErrors({ ...stick, pose: { ...stick.pose, ...pose } });

    it('accepts a stick resting on the ground', () => {
      expect(errorsFor({})).toEqual([]);
    });

    it('rejects a stick that would start inside the ground', () => {
      expect(errorsFor({ height: 0.05 })).toEqual([
        'the stick would start inside the ground: raise it or reduce the tilt',
      ]);
      expect(errorsFor({ tilt: 0.3 })).toHaveLength(1);
      expect(errorsFor({ tilt: 0.3, height: minimumHeight(standard, 0.3) })).toEqual([]);
    });

    it('rejects out-of-range and non-finite values', () => {
      expect(errorsFor({ x: 91 })).toEqual(['x must be within ±90 cm']);
      expect(errorsFor({ z: -91 })).toEqual(['z must be within ±90 cm']);
      expect(errorsFor({ height: 101 })).toEqual(['height must be at most 100 cm']);
      expect(errorsFor({ tilt: 2, height: 50 })).toEqual(['tilt must be within ±90°']);
      expect(errorsFor({ yaw: Number.NaN })).toEqual(['yaw must be a finite number']);
    });

    it('checks a bend (#47): its points, and the ground under the bent shape', () => {
      const bend = [
        { at: -HALF_LENGTH, offset: -0.3 },
        { at: 0, offset: 0 },
        { at: HALF_LENGTH, offset: -0.3 },
      ];
      // An arch reaches 3 mm below its centre at the ends: resting height is not enough.
      expect(errorsFor({ bend })).toEqual([
        'the stick would start inside the ground: raise it or reduce the tilt',
      ]);
      expect(errorsFor({ bend, height: minimumHeight(standard, 0, bend) })).toEqual([]);
      expect(errorsFor({ bend: [{ at: 9, offset: 0 }] })).toEqual([
        'bend point 1 must be on the stick',
      ]);
    });

    it('rejects duplicate ids, bad definitions, too many sticks and other versions', () => {
      const scene = sceneWith(1);
      const dupIds = { ...scene, sticks: [stick, stick] };
      expect(sceneDescriptionErrors(dupIds)).toEqual(['duplicate stick id stick-1']);
      const bad = { ...scene, sticks: [{ ...stick, definition: { ...standard, lengthMm: -1 } }] };
      expect(sceneDescriptionErrors(bad).some((e) => e.startsWith('stick-1: lengthMm'))).toBe(true);
      expect(sceneDescriptionErrors(sceneWith(MAX_SCENE_STICKS + 1))).toEqual([
        `at most ${MAX_SCENE_STICKS} sticks (got ${MAX_SCENE_STICKS + 1})`,
      ]);
      const other = { ...scene, version: 2 } as unknown as SceneDescription;
      expect(sceneDescriptionErrors(other)).toEqual(['unsupported scene version 2']);
    });
  });
});
