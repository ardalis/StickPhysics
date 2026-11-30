// Bounces and resting contacts against Jolt's restitution velocity threshold (#63).
import { afterEach, describe, expect, it } from 'vitest';
import { GROUND_HALF_EXTENTS } from './ground';
import { vec3 } from './math';
import { createStick, type SegmentedStick } from './stick-body';
import { DEFAULT_STICK } from './stick-definition';
import { relativeError, stepFor } from './testing/helpers';
import { GRAVITY_SIM, lengthToSim } from './units';
import { PhysicsWorld, type PhysicsSettings } from './world';

// Measured rebound heights are a few % above e²·h: the stick's segments flex on impact and give
// a little of that energy back. 10% covers that and still fails if the threshold swallows the
// bounce (height 0) or e is not applied (height h at e = 1, 0.09·h at e = 0.3).
const BOUNCE_HEIGHT_TOLERANCE = 0.1;
/** Below 0.1 mm, 1/18 of the e = 0.3 rebound from 2 cm, a "bounce" is settling noise. */
const NO_BOUNCE_HEIGHT = 0.01; // cm

const HALF_THICKNESS = lengthToSim(DEFAULT_STICK.thicknessMm / 1000) / 2;

const worlds: PhysicsWorld[] = [];
afterEach(() => {
  for (const world of worlds.splice(0)) world.dispose();
});

function stickOnGround(
  height: number,
  restitution: number,
  physicsSettings?: Partial<PhysicsSettings>,
): { world: PhysicsWorld; stick: SegmentedStick } {
  const world = new PhysicsWorld(physicsSettings ? { physicsSettings } : {});
  worlds.push(world);
  // Ground restitution 0: Jolt combines a pair as max(e₁, e₂), so the stick's value governs.
  world.addBox({
    halfExtents: GROUND_HALF_EXTENTS,
    position: vec3(0, -GROUND_HALF_EXTENTS.y, 0),
    motion: 'static',
  });
  const stick = createStick(
    world,
    { ...DEFAULT_STICK, restitution },
    { position: vec3(0, height + HALF_THICKNESS, 0) },
  );
  return { world, stick };
}

/** Height of the stick's underside above the ground, from its segment centroid, cm. */
function bottomHeight(stick: SegmentedStick): number {
  const y = stick.segments.reduce((sum, b) => sum + b.position().y, 0) / stick.segments.length;
  return y - HALF_THICKNESS;
}

/** The stick's centre-of-mass vertical velocity (its segments have equal masses), cm/s. */
function meanVy(stick: SegmentedStick): number {
  return stick.segments.reduce((sum, b) => sum + b.linearVelocity().y, 0) / stick.segments.length;
}

/**
 * Drops a flat stick from `height` cm; returns its impact speed (cm/s, read the frame before
 * contact) and the peak height of its first rebound (cm).
 */
function dropAndBounce(
  height: number,
  restitution: number,
  physicsSettings?: Partial<PhysicsSettings>,
): { impactSpeed: number; reboundHeight: number } {
  const { world, stick } = stickOnGround(height, restitution, physicsSettings);
  let impactSpeed = 0;
  let reboundHeight = 0;
  let landed = false;
  const fallTime = Math.sqrt((2 * height) / GRAVITY_SIM);
  const frames = Math.round((fallTime + 0.15) / world.frameDt);
  for (let i = 0; i < frames; i++) {
    world.step();
    const vy = meanVy(stick);
    if (!landed && vy < 0) impactSpeed = Math.max(impactSpeed, -vy);
    if (!landed && impactSpeed > 0 && vy >= 0) landed = true;
    if (landed) reboundHeight = Math.max(reboundHeight, bottomHeight(stick));
  }
  return { impactSpeed, reboundHeight };
}

describe('restitution threshold (#63)', () => {
  const DROP = 2; // cm

  // A 2 cm drop hits at ~60 cm/s: below Jolt's intended 1 m/s threshold, so the threshold must not
  // be scaled to 100 cm/s, or a real bounce (e²·h ≈ 1.8 mm at e = 0.3) disappears.
  it.each([0.3, 0.5])('a stick dropped 2 cm rebounds to e²·h (e = %s)', (e) => {
    const { impactSpeed, reboundHeight } = dropAndBounce(DROP, e);

    expect(impactSpeed).toBeGreaterThan(55);
    expect(impactSpeed).toBeLessThan(100);
    expect(relativeError(reboundHeight, e * e * DROP)).toBeLessThan(BOUNCE_HEIGHT_TOLERANCE);
  });

  it('a stick with no restitution does not bounce', () => {
    const { reboundHeight } = dropAndBounce(DROP, 0);

    expect(reboundHeight).toBeLessThan(NO_BOUNCE_HEIGHT);
  });

  it('a threshold scaled to 100 cm/s would swallow the 2 cm bounce', () => {
    // Documents why the default is 1 cm/s, and that the drop test above can see the difference.
    const { reboundHeight } = dropAndBounce(DROP, 0.3, { minVelocityForRestitution: 100 });

    expect(reboundHeight).toBeLessThan(NO_BOUNCE_HEIGHT);
  });
});

describe('resting contact at high restitution', () => {
  // At high restitution a resting contact must still not bounce. (It also holds with the threshold
  // at 0, measured: Jolt's solver keeps a resting contact's approach speed near zero. So this
  // guards resting contacts in general, not the threshold's exact value.)
  it('a stick resting on the ground does not bounce or creep over 5 s', () => {
    const { world, stick } = stickOnGround(0, 0.9);
    stepFor(world, 0.5); // let the contacts form
    const start = stick.segments.map((b) => b.position());

    let maxSpeed = 0;
    let maxDisplacement = 0;
    const frames = Math.round(5 / world.frameDt);
    for (let i = 0; i < frames; i++) {
      world.step();
      stick.segments.forEach((b, j) => {
        const v = b.linearVelocity();
        const p = b.position();
        const s = start[j]!;
        maxSpeed = Math.max(maxSpeed, Math.hypot(v.x, v.y, v.z));
        maxDisplacement = Math.max(maxDisplacement, Math.hypot(p.x - s.x, p.y - s.y, p.z - s.z));
      });
    }

    // A bounce at e = 0.9 off even the 1 cm/s threshold would show as ≥ 0.9 cm/s.
    expect(maxSpeed).toBeLessThan(0.01); // cm/s
    expect(maxDisplacement).toBeLessThan(1e-3); // cm (10 µm)
  });
});
