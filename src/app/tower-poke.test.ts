import { describe, expect, it } from 'vitest';
import { quatFromAxisAngle, vec3, type Quat } from '../sim/math';
import { towerLayout } from '../sim/tower-status';
import { TOWER_VIEW_SIDE, towerBlockName, towerKeyLabels, towerPushDirection } from './tower-poke';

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
