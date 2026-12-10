import { describe, expect, it } from 'vitest';
import {
  normalizeVec3,
  quatFromAxisAngle,
  rotateVec3,
  subVec3,
  vec3,
  type Quat,
  type Vec3,
} from '../sim/math';
import { TOWER_HOME_CAMERA, towerLayout } from '../sim/tower-status';
import {
  TOWER_VIEW_SIDE,
  towerBlockName,
  towerKeyLabels,
  towerPointerPushDirection,
  towerPushDirection,
} from './tower-poke';

const layout = towerLayout();
const placement = (name: string) => {
  const p = layout.find((b) => b.name === name);
  if (!p) throw new Error(`no ${name}`);
  return p;
};
const towardCamera = (d: { x: number; z: number }) =>
  d.x * TOWER_VIEW_SIDE.x + d.z * TOWER_VIEW_SIDE.z;

describe('towerBlockName', () => {
  it('names the blocks as the tower layout does', () => {
    const names = new Set(layout.map((b) => b.name));
    for (let level = 1; level <= 18; level++) {
      for (let block = 1; block <= 3; block++) {
        expect(names.has(towerBlockName(level, block))).toBe(true);
      }
    }
    expect(towerBlockName(18, 2)).toBe('level-18/block-2');
  });

  it('rejects levels and blocks the tower does not have', () => {
    expect(() => towerBlockName(0, 1)).toThrow(RangeError);
    expect(() => towerBlockName(19, 1)).toThrow(RangeError);
    expect(() => towerBlockName(1, 4)).toThrow(RangeError);
    expect(() => towerBlockName(1.5, 1)).toThrow(RangeError);
    expect(() => towerBlockName(Number.NaN, 1)).toThrow(RangeError);
  });

  it('numbers blocks from the back, as seen from the starting view', () => {
    for (const level of [1, 2]) {
      const back = placement(towerBlockName(level, 1)).position;
      const front = placement(towerBlockName(level, 3)).position;
      expect(towardCamera(front)).toBeGreaterThan(towardCamera(back));
    }
  });
});

describe('towerPushDirection', () => {
  it('pushes a block of a level along x along x, either way', () => {
    const rotation = placement('level-1/block-2').rotation;
    expect(towerPushDirection(rotation, 'toward', 1)).toEqual(vec3(1, 0, 0));
    expect(towerPushDirection(rotation, 'away', 1)).toEqual(vec3(-1, 0, 0));
  });

  it('pushes a block of a level along z along z, either way', () => {
    const rotation = placement('level-2/block-2').rotation;
    const toward = towerPushDirection(rotation, 'toward', 2);
    const away = towerPushDirection(rotation, 'away', 2);
    expect(toward.x).toBeCloseTo(0, 12);
    expect(toward.z).toBeCloseTo(1, 12);
    expect(away.z).toBeCloseTo(-1, 12);
  });

  it('follows a block that has turned', () => {
    const turned = quatFromAxisAngle(vec3(0, 1, 0), Math.PI / 6); // 30° about y
    const d = towerPushDirection(turned, 'toward', 1);
    expect(Math.hypot(d.x, d.z)).toBeCloseTo(1, 12);
    expect(d.y).toBe(0);
    // Along the block's axis (x turned 30° about y: (cos 30°, 0, −sin 30°)), up to sign.
    expect(Math.abs(d.x * Math.cos(Math.PI / 6) - d.z * Math.sin(Math.PI / 6))).toBeCloseTo(1, 12);
    expect(towardCamera(d)).toBeGreaterThan(0);
    expect(towardCamera(towerPushDirection(turned, 'away', 1))).toBeLessThan(0);
  });

  it('keeps the push horizontal for a tilted block', () => {
    const tilted = quatFromAxisAngle(vec3(0, 0, 1), Math.PI / 4); // nose up 45°
    expect(towerPushDirection(tilted, 'toward', 1)).toEqual(vec3(1, 0, 0));
  });

  it("falls back to the level's axis for a block standing on end", () => {
    const upright: Quat = quatFromAxisAngle(vec3(0, 0, 1), Math.PI / 2);
    expect(towerPushDirection(upright, 'toward', 1)).toEqual(vec3(1, 0, 0));
    expect(towerPushDirection(upright, 'away', 2)).toEqual(vec3(0, 0, -1));
  });
});

describe('towerKeyLabels', () => {
  it('names the blocks and pushes of a level along x as seen from the starting view', () => {
    expect(towerKeyLabels(1)).toEqual({
      blocks: ['back right', 'middle', 'front left'],
      away: 'away from you and left',
      toward: 'toward you and right',
    });
  });

  it('names the blocks and pushes of a level along z as seen from the starting view', () => {
    expect(towerKeyLabels(18)).toEqual({
      blocks: ['back left', 'middle', 'front right'],
      away: 'away from you and right',
      toward: 'toward you and left',
    });
  });

  it('agrees with towerPushDirection on which way is toward you', () => {
    for (const level of [1, 2]) {
      const rotation = placement(towerBlockName(level, 2)).rotation;
      expect(towardCamera(towerPushDirection(rotation, 'toward', level))).toBeGreaterThan(0);
    }
  });

  it('rejects a level the tower does not have', () => {
    expect(() => towerKeyLabels(0)).toThrow(RangeError);
  });
});

describe('towerPointerPushDirection (#191)', () => {
  const ray = (from: Vec3, to: Vec3) => normalizeVec3(subVec3(to, from));
  // The starting camera (cm), as a click at a block's centre sees it.
  const camera = vec3(
    TOWER_HOME_CAMERA.x * 100,
    TOWER_HOME_CAMERA.y * 100,
    TOWER_HOME_CAMERA.z * 100,
  );

  it('turns a corner-view click onto the block’s length, flat, pushing away from the camera', () => {
    for (const name of ['level-9/block-2', 'level-10/block-2']) {
      const p = placement(name);
      const asked = ray(camera, p.position);
      const d = towerPointerPushDirection(p.rotation, asked);
      const axis = rotateVec3(p.rotation, vec3(1, 0, 0));
      expect(d.y).toBe(0);
      expect(Math.hypot(d.x, d.z)).toBeCloseTo(1, 12);
      // Along the block's length (parallel to its axis) ...
      expect(Math.abs(d.x * axis.x + d.z * axis.z)).toBeCloseTo(1, 12);
      // ... and the way the click points: away from the camera.
      expect(d.x * asked.x + d.z * asked.z).toBeGreaterThan(0);
      expect(towardCamera(d)).toBeLessThan(0);
    }
  });

  it('follows the asked way along the block: a drag back toward the camera pulls it that way', () => {
    const p = placement('level-9/block-2'); // along x
    expect(towerPointerPushDirection(p.rotation, vec3(1, 0.3, 0.2))).toEqual(vec3(1, 0, 0));
    expect(towerPointerPushDirection(p.rotation, vec3(-1, -0.5, 0.9))).toEqual(vec3(-1, 0, 0));
  });

  it('uses the block’s axis as it lies now, not as it was laid', () => {
    const turned = quatFromAxisAngle(vec3(0, 1, 0), Math.PI / 6);
    const d = towerPointerPushDirection(turned, vec3(1, -0.4, 0));
    const axis = rotateVec3(turned, vec3(1, 0, 0));
    expect(d.x).toBeCloseTo(axis.x, 12);
    expect(d.z).toBeCloseTo(axis.z, 12);
    expect(d.y).toBe(0);
  });

  it('pushes a block standing on end horizontally, the way the pointer asked', () => {
    const upright: Quat = quatFromAxisAngle(vec3(0, 0, 1), Math.PI / 2);
    const d = towerPointerPushDirection(upright, vec3(3, -4, 4));
    expect(d.x).toBeCloseTo(0.6, 12);
    expect(d.y).toBe(0);
    expect(d.z).toBeCloseTo(0.8, 12);
  });

  it('keeps a straight-down push on a block standing on end, having no better way', () => {
    const upright: Quat = quatFromAxisAngle(vec3(0, 0, 1), Math.PI / 2);
    expect(towerPointerPushDirection(upright, vec3(0, -1, 0))).toEqual(vec3(0, -1, 0));
  });
});

describe('towerPointerPushDirection, square to the block (#191)', () => {
  const p = placement('level-9/block-2'); // along x
  // The view faces the block's long side: the ask has (almost) nothing along it.
  const square = vec3(0.05, -0.3, -1);

  it('pushes in from the end the click landed nearer', () => {
    expect(towerPointerPushDirection(p.rotation, square, vec3(3, 0.5, 1))).toEqual(vec3(-1, 0, 0));
    expect(towerPointerPushDirection(p.rotation, square, vec3(-3, 0.5, 1))).toEqual(vec3(1, 0, 0));
  });

  it('follows the ask once it leans clearly along the block, wherever the click landed', () => {
    expect(towerPointerPushDirection(p.rotation, vec3(0.5, -0.3, -1), vec3(3, 0, 0))).toEqual(
      vec3(1, 0, 0),
    );
  });
});
