import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../sim/math';
import type { ResetTarget } from '../sim/sim-controller';
import { FALL_DROP, PULLED_CLEARANCE, type TowerStatus } from '../sim/tower-status';
import { followTowerGame, type TowerGameScene } from './tower-game';

/** A stand-in for `RemoteScene`: two blocks whose positions the test moves. */
function fakeScene() {
  const spawn = (y: number): Vec3 => ({ x: 0, y, z: 0 });
  const bodies = [
    { name: 'level-1/block-1/segment-0', spawnPosition: spawn(0.75), position: spawn(0.75) },
    { name: 'level-2/block-1/segment-0', spawnPosition: spawn(2.25), position: spawn(2.25) },
  ];
  const poked = new Set<(p: { stick: string }) => void>();
  const state = new Set<() => void>();
  const reset = new Set<(t: ResetTarget) => void>();
  const scene: TowerGameScene = {
    bodies: () => bodies,
    onPoked: (l) => (poked.add(l), () => poked.delete(l)),
    onState: (l) => (state.add(l), () => state.delete(l)),
    controller: { onReset: (l) => (reset.add(l), () => reset.delete(l)) },
  };
  return {
    scene,
    bodies,
    poke: (stick: string) => poked.forEach((l) => l({ stick })),
    tick: () => state.forEach((l) => l()),
    reset: (t: ResetTarget) => reset.forEach((l) => l(t)),
    listeners: () => poked.size + state.size + reset.size,
  };
}

describe('followTowerGame', () => {
  it('reports the start, then each change: a poked block pulled, then the tower falling', () => {
    const f = fakeScene();
    const seen: TowerStatus[] = [];
    followTowerGame(f.scene, (s) => seen.push(s));
    expect(seen).toEqual([{ pulled: 0, fallen: false }]);

    f.poke('level-1/block-1');
    f.bodies[0]!.position = { x: PULLED_CLEARANCE + 1, y: 0.75, z: 0 };
    f.tick();
    f.tick(); // no change, no report
    expect(seen).toEqual([
      { pulled: 0, fallen: false },
      { pulled: 1, fallen: false },
    ]);

    f.bodies[1]!.position = { x: 0, y: 2.25 - 2 * FALL_DROP, z: 0 }; // never poked
    f.tick();
    expect(seen.at(-1)).toEqual({ pulled: 1, fallen: true });
  });

  it('after a Reset, counts blocks already out of place as pulled', () => {
    const f = fakeScene();
    const seen: TowerStatus[] = [];
    followTowerGame(f.scene, (s) => seen.push(s));
    // A saved state taken with one block out, restored: it was pulled, not knocked down.
    f.bodies[0]!.position = { x: PULLED_CLEARANCE + 1, y: 0.75, z: 0 };
    f.reset('saved');
    expect(seen.at(-1)).toEqual({ pulled: 1, fallen: false });
    // Back to the fresh tower: nothing pulled.
    f.bodies[0]!.position = f.bodies[0]!.spawnPosition;
    f.reset('initial');
    expect(seen.at(-1)).toEqual({ pulled: 0, fallen: false });
  });

  it('stays fallen once the tower falls: later pokes and rubble change nothing', () => {
    const f = fakeScene();
    const seen: TowerStatus[] = [];
    followTowerGame(f.scene, (s) => seen.push(s));
    // Block 1 was poked but is still in the tower when block 2 (untouched) drops.
    f.poke('level-1/block-1');
    f.bodies[1]!.position = { x: 0, y: 2.25 - 2 * FALL_DROP, z: 0 };
    f.tick();
    expect(seen.at(-1)).toEqual({ pulled: 0, fallen: true });
    // The poked block then falls out with the rubble, and the player pokes the fallen one.
    f.bodies[0]!.position = { x: PULLED_CLEARANCE + 1, y: 0.1, z: 0 };
    f.poke('level-2/block-1');
    f.tick();
    expect(seen.at(-1)).toEqual({ pulled: 0, fallen: true });
    expect(seen).toHaveLength(2);
  });

  it('a Reset to a state saved after the fall still reports it fallen', () => {
    const f = fakeScene();
    const seen: TowerStatus[] = [];
    followTowerGame(f.scene, (s) => seen.push(s));
    // Rubble inside the footprint: dropped, but not pulled out.
    f.bodies[1]!.position = { x: 1, y: 0.75, z: -1 };
    f.reset('saved');
    expect(seen.at(-1)).toEqual({ pulled: 0, fallen: true });
  });

  it('stops listening when stopped', () => {
    const f = fakeScene();
    const stop = followTowerGame(f.scene, () => {});
    expect(f.listeners()).toBe(3);
    stop();
    expect(f.listeners()).toBe(0);
  });
});
