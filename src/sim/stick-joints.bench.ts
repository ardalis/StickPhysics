/**
 * Joint cost per substep (#62, ADR 005): ADR 001's spring hinges against ADR 004's twisting
 * six-DOF joints (`StickSimOptions.torsion`), on
 *
 * - 40 free standard sticks with no gravity and no contacts (320 joints), where the joints are
 *   most of the work, and
 * - a pile: `FREE_STICKS` standard sticks dropped criss-cross onto the ground and left to land,
 *   where contacts between sticks are a large share, and
 * - the basket weave (`BASKET_WEAVE`, six sticks) on the ground while it tensions, where the
 *   contacts are.
 *
 * Each iteration is one frame (`world.step()`, `SUBSTEPS` substeps). Run with `npm run bench`.
 * Benchmarks report numbers only; they are not part of `npm run verify` (machine speed must not
 * fail CI). Other processes on the machine move these numbers a lot: compare the two models
 * within one run, not across runs.
 */
import { test } from 'vitest';
import { GROUND_HALF_EXTENTS } from './ground';
import { quatFromAxisAngle, vec3 } from './math';
import { createStick } from './stick-body';
import { STICK_PRESETS } from './stick-definition';
import { stepFor } from './testing/helpers';
import { BASKET_WEAVE, buildWeave } from './weave';
import { PhysicsWorld } from './world';

const FREE_STICKS = 40;

/** `FREE_STICKS` standard sticks 20 cm apart in zero gravity, bending towards a 0.02 rad rest. */
function freeSticks(torsion: boolean): PhysicsWorld {
  const world = new PhysicsWorld({ gravity: vec3(0, 0, 0) });
  for (let i = 0; i < FREE_STICKS; i++) {
    const stick = createStick(world, STICK_PRESETS.standard, {
      position: vec3((i % 8) * 20, Math.floor(i / 8) * 20, 0),
      sim: { torsion },
    });
    stick.setRestAngles(stick.joints.map(() => 0.02));
  }
  stepFor(world, 0.1);
  return world;
}

/** `FREE_STICKS` standard sticks dropped in a criss-cross column onto the ground, after 1 s. */
function pile(torsion: boolean): PhysicsWorld {
  const world = new PhysicsWorld();
  addGround(world);
  for (let i = 0; i < FREE_STICKS; i++) {
    createStick(world, STICK_PRESETS.standard, {
      position: vec3((i % 4) * 0.3 - 0.45, 1 + i * 0.4, ((i * 7) % 5) * 0.4 - 0.8),
      rotation: quatFromAxisAngle(vec3(0, 1, 0), i * 0.9),
      sim: { torsion },
    });
  }
  stepFor(world, 1);
  return world;
}

function addGround(world: PhysicsWorld): void {
  world.addBox({
    halfExtents: GROUND_HALF_EXTENTS,
    position: vec3(0, -GROUND_HALF_EXTENTS.y, 0),
    motion: 'static',
  });
}

/** The basket weave on the ground, built with `torsion` and stepped into its tensioning ramp. */
function weave(torsion: boolean): PhysicsWorld {
  const world = new PhysicsWorld();
  addGround(world);
  buildWeave(world, BASKET_WEAVE, { sim: { torsion } });
  stepFor(world, 0.1);
  return world;
}

const SCENES = [
  { name: `${FREE_STICKS} free sticks (${FREE_STICKS * 8} joints)`, build: freeSticks },
  { name: `a pile of ${FREE_STICKS} sticks on the ground`, build: pile },
  { name: 'basket weave on the ground', build: weave },
];

// The pile alone steps ≈ 1 s of 40 sticks per model before timing (tens of seconds of wall time),
// and a loaded machine can be several times slower.
const BENCH_TIMEOUT = { timeout: 600_000 };

for (const scene of SCENES) {
  test(`one frame: ${scene.name}`, BENCH_TIMEOUT, async ({ bench }) => {
    const hinge = scene.build(false);
    const twist = scene.build(true);
    try {
      await bench.compare(
        bench('hinges (ADR 001, default)', () => hinge.step()),
        bench('twisting joints (ADR 004)', () => twist.step()),
      );
    } finally {
      hinge.dispose();
      twist.dispose();
    }
  });
}
