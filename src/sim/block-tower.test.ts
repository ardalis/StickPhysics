import { afterEach, describe, expect, it } from 'vitest';
import { mapBlockToSim } from './block-tower';
import {
  BLOCK_DEFINITION,
  BLOCKS_PER_LEVEL,
  FALL_DROP,
  LOOSE_BLOCK_UNDERSIZE_MM,
  PULLED_CLEARANCE,
  TOWER_BLOCK_COUNT,
  TOWER_LEVELS,
  towerBlockThicknesses,
  towerLayout,
  towerStatus,
  towerStatusText,
  type TowerBlockState,
} from './tower-status';
import { DemoScene } from './demo-scene';
import { SURFACES, combinedFriction } from './ground';
import { vec3, type Vec3 } from './math';
import { pokeStick } from './poke';
import { readContacts } from './contact-forces';
import { STANDARD_GRAVITY_SI, forceFromSim } from './units';
import { createStickDefinition, type StickDefinition } from './stick-definition';
import { relativeError, stepFor } from './testing/helpers';

// These tests step seconds of sim time at 3840 Hz with 54 blocks.
const SLOW_TEST = { timeout: 120_000 };
// "Standing still" (physics-testing rule 6): after half a second to settle, five more seconds in which
// no block moves more than 0.1 mm and the tower's kinetic energy stays below 1 µJ.
const STILL_DRIFT = 0.01; // cm
const STILL_KINETIC_ENERGY = 0.01; // sim energy units (1e-4 J): 1 µJ
// A full-thickness block a few levels from the top carries the levels above: a few default
// pokes free it.
const MAX_POKES = 30;
// A low level whose middle block is thinner than the others (#177): loose under 16 levels.
const LOW_LOOSE_LEVEL = 2;

const scenes: DemoScene[] = [];
function towerScene(stick?: StickDefinition): DemoScene {
  const scene = new DemoScene({ preset: 'block-tower', ...(stick && { stick }) });
  scenes.push(scene);
  return scene;
}

afterEach(() => {
  for (const scene of scenes.splice(0)) scene.dispose();
});

const distance = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const kineticEnergy = (scene: DemoScene) =>
  scene.sticks.reduce((sum, s) => sum + s.stick.kineticEnergy(), 0);

/** The status of `scene`'s tower, with `touched` blocks poked. */
function statusOf(scene: DemoScene, touched: ReadonlySet<string> = new Set()) {
  return towerStatus(
    scene.sticks.map((s): TowerBlockState => ({
      spawnPosition: s.spawnPosition,
      position: s.stick.centerOfMass(),
      touched: touched.has(s.name),
    })),
  );
}

describe('tower blocks', () => {
  it('are rigid 75 × 25 × 15 mm birch blocks with mass ρ·L·w·t', () => {
    const p = mapBlockToSim();
    expect(p.segmentCount).toBe(1);
    expect(p.jointCount).toBe(0);
    expect(p.segmentHalfExtents).toEqual({ x: 3.75, y: 0.75, z: 1.25 });
    // 650 kg/m³ × 0.075 × 0.025 × 0.015 m³ ≈ 18.3 g
    expect(relativeError(p.segmentMass, 650 * 0.075 * 0.025 * 0.015)).toBeLessThan(1e-12);
    expect(p.friction).toBe(BLOCK_DEFINITION.staticFriction);
    expect(p.restitution).toBe(BLOCK_DEFINITION.restitution);
  });

  it('follow their own thickness: mass ρ·L·w·t and half extents', () => {
    const p = mapBlockToSim(14.8);
    expect(p.segmentHalfExtents).toEqual({ x: 3.75, y: 0.74, z: 1.25 });
    expect(relativeError(p.segmentMass, 650 * 0.075 * 0.025 * 0.0148)).toBeLessThan(1e-12);
    expect(() => mapBlockToSim(0)).toThrow(RangeError);
    expect(() => mapBlockToSim(Number.NaN)).toThrow(RangeError);
  });

  it('stack 54 blocks in 18 touching levels of 3, each turned 90° from the one below', () => {
    const layout = towerLayout();
    expect(layout).toHaveLength(TOWER_BLOCK_COUNT);
    expect(TOWER_BLOCK_COUNT).toBe(54);
    let base = 0;
    for (let level = 0; level < TOWER_LEVELS; level++) {
      const blocks = layout.filter((b) => b.level === level);
      expect(blocks).toHaveLength(3);
      // Each block lies on the level below: its centre half its own thickness above that
      // level's top, which is the top of its thickest block (cm = mm / 10).
      for (const b of blocks) expect(b.position.y).toBeCloseTo(base + b.thicknessMm / 20, 12);
      base += Math.max(...blocks.map((b) => b.thicknessMm)) / 10;
      // Side by side across the level: one block width (2.5 cm) apart.
      const across = blocks.map((b) => (level % 2 === 0 ? b.position.z : b.position.x));
      expect(across).toEqual([-2.5, 0, 2.5]);
      expect(blocks.every((b) => b.rotation.y === (level % 2 === 0 ? 0 : Math.SQRT1_2))).toBe(true);
    }
    expect(new Set(layout.map((b) => b.name)).size).toBe(layout.length);
  });
});

describe('tower block sizes (#177)', () => {
  const full = BLOCK_DEFINITION.thicknessMm;
  const [minUndersize, maxUndersize] = LOOSE_BLOCK_UNDERSIZE_MM;

  it('are the same on every build', () => {
    expect(towerLayout()).toEqual(towerLayout());
    expect(towerBlockThicknesses()).toEqual(towerBlockThicknesses());
    // Another seed gives another tower.
    expect(towerBlockThicknesses(TOWER_LEVELS, 1)).not.toEqual(towerBlockThicknesses());
  });

  it('leave at most one block a level loose, never a lone block holding the level above', () => {
    for (const seed of [177, 1, 2, 3, 42]) {
      for (const level of towerBlockThicknesses(TOWER_LEVELS, seed)) {
        expect(level).toHaveLength(BLOCKS_PER_LEVEL);
        const thin = level.filter((t) => t < full);
        expect(thin.length).toBeLessThanOrEqual(1);
        for (const t of thin) {
          expect(full - t).toBeGreaterThanOrEqual(minUndersize);
          expect(full - t).toBeLessThan(maxUndersize);
        }
        // The full-thickness blocks carry the level above: at least two of the three.
        expect(level.filter((t) => t === full).length).toBeGreaterThanOrEqual(2);
      }
    }
  });

  it('leave loose blocks low in the tower, not only near the top', () => {
    const loose = towerBlockThicknesses()
      .map((level, i) => ({ level: i + 1, thin: level.some((t) => t < full) }))
      .filter((l) => l.thin)
      .map((l) => l.level);
    expect(loose.filter((l) => l <= 6).length).toBeGreaterThanOrEqual(2);
    // …and not every level: some still hold all three blocks hard.
    expect(loose.length).toBeLessThan(TOWER_LEVELS);
    expect(loose).toContain(LOW_LOOSE_LEVEL);
  });
});

describe('the block tower scene', () => {
  it('builds the tower as 54 one-segment bodies and keeps the blocks’ own friction', () => {
    // The stick panel's stick grips twice as hard; the blocks keep their wood's μ.
    const scene = towerScene(createStickDefinition({ staticFriction: 0.8, kineticFriction: 0.6 }));
    expect(scene.sticks).toHaveLength(54);
    expect(scene.bodies).toHaveLength(54);
    expect(scene.sticks.every((s) => s.stick.segmentCount === 1)).toBe(true);
    // Ground friction is solved against the blocks' μ, as it is for sticks.
    // Jolt stores the coefficient as a float32.
    expect(combinedFriction(scene.ground.friction, BLOCK_DEFINITION.staticFriction)).toBeCloseTo(
      SURFACES.table.stickPairFriction,
      6,
    );
  });

  it('stands still on its own for 5 s', SLOW_TEST, () => {
    const scene = towerScene();
    stepFor(scene.world, 0.5);
    const settled = scene.sticks.map((s) => s.stick.centerOfMass());
    let peakKe = 0;
    for (let i = 0; i < 50; i++) {
      stepFor(scene.world, 0.1);
      peakKe = Math.max(peakKe, kineticEnergy(scene));
    }
    const drift = Math.max(
      ...scene.sticks.map((s, i) => distance(s.stick.centerOfMass(), settled[i]!)),
    );
    expect(drift).toBeLessThan(STILL_DRIFT);
    expect(peakKe).toBeLessThan(STILL_KINETIC_ENERGY);
    // It has not sunk either: every block is within a hair of where it was built.
    const sink = Math.max(...scene.sticks.map((s) => s.spawnPosition.y - s.stick.centerOfMass().y));
    expect(sink).toBeLessThan(0.05);
    expect(statusOf(scene)).toEqual({ pulled: 0, fallen: false });
  });

  it('stays standing when a middle block is poked out, and counts it pulled', SLOW_TEST, () => {
    const scene = towerScene();
    stepFor(scene.world, 0.5);
    // Level 13 is all full thickness, so its middle block carries the five levels above; it lies
    // along x. Push that block out along +x with the poke slider's default 10 mN·s (1 kg·cm/s),
    // poke after poke, as a player would.
    expect(towerBlockThicknesses()[12]!.every((t) => t === BLOCK_DEFINITION.thicknessMm)).toBe(
      true,
    );
    const target = scene.sticks.find((s) => s.name === 'level-13/block-2')!;
    const touched = new Set([target.name]);
    let pokes = 0;
    while (statusOf(scene, touched).pulled === 0 && pokes < MAX_POKES) {
      const c = target.stick.centerOfMass();
      pokeStick(target.stick, vec3(c.x - 3.5, c.y, c.z), vec3(1, 0, 0));
      pokes++;
      stepFor(scene.world, 0.2);
    }
    stepFor(scene.world, 2);
    expect(statusOf(scene, touched)).toEqual({ pulled: 1, fallen: false });
    // The levels above it did not drop.
    const top = scene.sticks.filter((s) => s.name.startsWith(`level-${TOWER_LEVELS}/`));
    for (const s of top) {
      expect(s.spawnPosition.y - s.stick.centerOfMass().y).toBeLessThan(FALL_DROP / 5);
    }
  });

  it('leaves every thinner block unloaded by the level above once settled', SLOW_TEST, () => {
    const scene = towerScene();
    stepFor(scene.world, 0.5);
    const layout = towerLayout();
    const contacts = readContacts(scene.world);
    const levelOf = new Map(
      scene.sticks.map((s) => [s.stick.segments[0]!, layout.find((b) => b.name === s.name)!]),
    );
    // Σ normal force on each block from blocks of the level above, N.
    const fromAbove = (name: string) =>
      contacts
        .filter((c) => {
          const a = c.body1 && levelOf.get(c.body1);
          const b = c.body2 && levelOf.get(c.body2);
          if (!a || !b) return false;
          return (a.name === name && b.level > a.level) || (b.name === name && a.level > b.level);
        })
        .reduce((sum, c) => sum + forceFromSim(c.normalForce), 0);
    const weight = mapBlockToSim().si.mass * STANDARD_GRAVITY_SI; // one block's weight, N
    const thin = layout.filter((b) => b.thicknessMm < BLOCK_DEFINITION.thicknessMm);
    expect(thin.length).toBeGreaterThan(0);
    for (const b of thin) expect(fromAbove(b.name)).toBeLessThan(0.01 * weight);
    // A full-thickness block under many levels carries much more than its own weight.
    expect(fromAbove('level-4/block-2')).toBeGreaterThan(2 * weight);
  });

  it('lets one default poke move a loose low block further than a loaded one', SLOW_TEST, () => {
    // Level 2's middle block is thinner (loose); level 4's blocks are all full thickness, so its
    // middle block carries the 14 levels above. Both lie along z.
    const firstPoke = (name: string) => {
      const scene = towerScene();
      stepFor(scene.world, 0.5);
      const block = scene.sticks.find((s) => s.name === name)!.stick;
      const c = block.centerOfMass();
      pokeStick(block, vec3(c.x, c.y, c.z - 3.5), vec3(0, 0, 1));
      stepFor(scene.world, 0.3);
      return block.centerOfMass().z - c.z;
    };
    expect(towerBlockThicknesses()[3]!.every((t) => t === BLOCK_DEFINITION.thicknessMm)).toBe(true);
    // Measured: 3.3 cm loose, 1.6 cm loaded (1.7 cm for level 2 before #177's variation).
    expect(firstPoke(`level-${LOW_LOOSE_LEVEL}/block-2`)).toBeGreaterThan(
      1.5 * firstPoke('level-4/block-2'),
    );
  });

  it('lets a loose block low in the tower be poked out with default pokes', SLOW_TEST, () => {
    const scene = towerScene();
    stepFor(scene.world, 0.5);
    const name = `level-${LOW_LOOSE_LEVEL}/block-2`;
    const placement = towerLayout().find((b) => b.name === name)!;
    expect(placement.thicknessMm).toBeLessThan(BLOCK_DEFINITION.thicknessMm);
    // Level 2 lies along z: push its middle block out along +z with the default 10 mN·s.
    const target = scene.sticks.find((s) => s.name === name)!;
    const touched = new Set([target.name]);
    let pokes = 0;
    while (statusOf(scene, touched).pulled === 0 && pokes < MAX_POKES) {
      const c = target.stick.centerOfMass();
      pokeStick(target.stick, vec3(c.x, c.y, c.z - 3.5), vec3(0, 0, 1));
      pokes++;
      stepFor(scene.world, 0.2);
    }
    stepFor(scene.world, 2);
    expect(statusOf(scene, touched)).toEqual({ pulled: 1, fallen: false });
    const top = scene.sticks.filter((s) => s.name.startsWith(`level-${TOWER_LEVELS}/`));
    for (const s of top) {
      expect(s.spawnPosition.y - s.stick.centerOfMass().y).toBeLessThan(FALL_DROP / 5);
    }
  });

  it('reports a tower knocked over as fallen', SLOW_TEST, () => {
    const scene = towerScene();
    stepFor(scene.world, 0.5);
    const top = scene.sticks.find((s) => s.name === `level-${TOWER_LEVELS}/block-2`)!;
    const bottom = scene.sticks.find((s) => s.name === 'level-1/block-2')!;
    // Shove a level-9 edge block sideways, hard (200 mN·s), into its neighbours: the levels
    // above lose their support and come down, though the player touched none of them.
    const mid = scene.sticks.find((s) => s.name === 'level-9/block-1')!;
    const c = mid.stick.centerOfMass();
    pokeStick(mid.stick, c, vec3(0, 0, 20));
    stepFor(scene.world, 3);
    const status = statusOf(scene, new Set([mid.name]));
    expect(status.fallen).toBe(true);
    expect(top.spawnPosition.y - top.stick.centerOfMass().y).toBeGreaterThan(FALL_DROP);
    expect(bottom.stick.centerOfMass().y).toBeGreaterThan(0);
  });
});

describe('towerStatus', () => {
  const at = (x: number, y: number, z: number) => vec3(x, y, z);
  const block = (position: Vec3, touched: boolean, spawn = at(0, 10, 0)): TowerBlockState => ({
    spawnPosition: spawn,
    position,
    touched,
  });

  it('counts touched blocks clear of the footprint or fallen out of it', () => {
    expect(
      towerStatus([
        block(at(PULLED_CLEARANCE + 0.1, 10, 0), true), // clear, at its level
        block(at(4, 0.75, 0), true), // fell out next to the tower
        block(at(PULLED_CLEARANCE - 0.1, 10, 0), true), // still partly over the tower
        block(at(0, 10, 0), false),
      ]),
    ).toEqual({ pulled: 2, fallen: false });
  });

  it('is fallen once an untouched block drops from its level', () => {
    expect(towerStatus([block(at(0, 10 - FALL_DROP * 0.9, 0), false)]).fallen).toBe(false);
    expect(towerStatus([block(at(0, 10 - FALL_DROP * 1.1, 0), false)]).fallen).toBe(true);
  });

  it('describes the status for the scene hint', () => {
    expect(towerStatusText({ pulled: 0, fallen: false })).toBe(
      '0 blocks pulled. The tower is standing.',
    );
    expect(towerStatusText({ pulled: 1, fallen: false })).toBe(
      '1 block pulled. The tower is standing.',
    );
    expect(towerStatusText({ pulled: 3, fallen: true })).toBe(
      'The tower fell after 3 blocks pulled. Reset simulation to rebuild it.',
    );
    expect(towerStatusText({ pulled: 0, fallen: true })).toBe(
      'The tower fell before any block was pulled. Reset simulation to rebuild it.',
    );
  });
});
