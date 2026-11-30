// The three-point-bend scene with sticks at the corners of `STICK_LIMITS` (#50). Its press depth
// is the constant-strain depth, capped at 10% of the span (`BEND_MAX_DEPTH_FRACTION`); before the
// cap, the longest, thinnest sticks were pressed 13.9 cm on a 26.3 cm span, through the supports.
// Each corner must hold a real bend on its supports and release without gaining energy. So must a
// frictionless stick (#55), which the centre press's guide holds against twisting off.
import { afterEach, describe, expect, it } from 'vitest';
import {
  BEND_MAX_DEPTH_FRACTION,
  DemoScene,
  THREE_POINT_BEND,
  threePointBendFor,
} from './demo-scene';
import { rotateVec3, vec3 } from './math';
import { DEFAULT_PRESS_RAMP_TIME } from './press-points';
import { SimController } from './sim-controller';
import type { SegmentedStick } from './stick-body';
import {
  STICK_LIMITS,
  createStickDefinition,
  mmToMetres,
  stickDefinitionToSI,
  type StickDefinition,
} from './stick-definition';
import { stickSimulationErrors } from './stick-mapping';
import { relativeError, stepFor } from './testing/helpers';
import { centrelineHeightAt } from './testing/stick-fixtures';
import { GRAVITY_SIM, energyFromSim, lengthFromSim, lengthToSim } from './units';

const { lengthMm: L, widthMm: W, thicknessMm: T, densityKgPerM3: RHO } = STICK_LIMITS;
const { youngsModulusGPa: E } = STICK_LIMITS;

const CORNERS: readonly {
  readonly name: string;
  readonly def: StickDefinition;
  readonly capped: boolean;
}[] = [
  {
    name: 'longest and thinnest (birch)',
    def: createStickDefinition({ lengthMm: L.max, thicknessMm: T.min }),
    capped: true,
  },
  {
    name: 'longest, thinnest, softest and densest',
    def: createStickDefinition({
      lengthMm: L.max,
      thicknessMm: T.min,
      youngsModulusGPa: E.min,
      densityKgPerM3: RHO.max,
    }),
    capped: true,
  },
  {
    name: 'longest, narrowest and thinnest',
    def: createStickDefinition({ lengthMm: L.max, widthMm: W.min, thicknessMm: T.min }),
    capped: true,
  },
  {
    // Where the cap takes over: the constant-strain depth is exactly 10% of the span at 57 × 0.5 mm.
    name: 'just past the cap (58 × 0.5 mm)',
    def: createStickDefinition({ lengthMm: 58, thicknessMm: T.min }),
    capped: true,
  },
  {
    name: 'longest, widest, thickest, stiffest and heaviest',
    def: createStickDefinition({
      lengthMm: L.max,
      widthMm: W.max,
      thicknessMm: T.max,
      youngsModulusGPa: E.max,
      densityKgPerM3: RHO.max,
    }),
    capped: false,
  },
  {
    name: 'shortest and thinnest',
    def: createStickDefinition({ lengthMm: L.min, thicknessMm: T.min }),
    capped: false,
  },
];

// The displacement-controlled press deflects the stick by its depth less the contact slop:
// measured 0.2–5.5% (the 0.25 cm press on the 40 mm stick loses most to the slop). 10%, as in
// press-points.test.ts, would still catch a stick pushed through its supports (δ ≫ depth).
const BEAM_THEORY_TOLERANCE = 0.1;
// Stored Σ½kθ² vs. the beam's 24·EI·δ²/L³ at the measured δ: within 4% at these corners. The
// same 10% as press-points.test.ts's energy check; a stick pushed through stores ≈ 0.
const STORED_ENERGY_TOLERANCE = 0.1;
// ADR 001's release margin: peak kinetic energy may overshoot the stored energy by ≤ 5%.
const RELEASE_ENERGY_MARGIN = 1.05;
// Ramp, then hold, as in press-points.test.ts.
const HOLD_TIME = DEFAULT_PRESS_RAMP_TIME + 0.6;
// Each case steps 4 s at 3840 Hz.
const SLOW_TEST = { timeout: 60_000 };

const scenes: DemoScene[] = [];
afterEach(() => {
  for (const scene of scenes.splice(0)) scene.dispose();
});

function heldBend(def: StickDefinition) {
  const scene = new DemoScene({ preset: 'three-point-bend', stick: def });
  scenes.push(scene);
  stepFor(scene.world, HOLD_TIME);
  return { scene, stick: scene.sticks[0]!.stick, press: scene.pressPoints! };
}

/** World x of the stick's two ends (the outer faces of its end segments), cm. */
function endsX(stick: SegmentedStick): [number, number] {
  const poses = stick.segmentPoses();
  const half = stick.params.segmentLength / 2;
  const end = (i: number, sign: number) => {
    const { position, rotation } = poses[i]!;
    return position.x + rotateVec3(rotation, vec3(sign * half, 0, 0)).x;
  };
  return [end(0, -1), end(poses.length - 1, 1)];
}

describe.each(CORNERS)('three-point bend at the limits: $name', ({ def, capped }) => {
  const [left, right, centre] = threePointBendFor(def);
  const span = right!.x - left!.x;

  it('is a valid stick, pressed no deeper than the cap', () => {
    expect(stickSimulationErrors(def)).toEqual([]);
    expect(centre!.depth).toBeLessThanOrEqual(BEND_MAX_DEPTH_FRACTION * span + 1e-5);
    if (capped) expect(centre!.depth).toBeCloseTo(BEND_MAX_DEPTH_FRACTION * span, 4);
    else expect(centre!.depth).toBeLessThan(BEND_MAX_DEPTH_FRACTION * span);
  });

  it('stays on its supports and holds a bend storing elastic energy', SLOW_TEST, () => {
    const { stick, press } = heldBend(def);

    // All three press points still touch the stick, and its ends have not been drawn in past
    // half of the straight stick's overhang beyond the supports (the bend takes ≈ 1.2% of the
    // span from each end; measured 10–20% of the overhang).
    expect(press.rampComplete).toBe(true);
    expect(press.list().every((p) => p.touching)).toBe(true);
    const overhang = lengthToSim(mmToMetres(def.lengthMm)) / 2 - right!.x;
    const [minX, maxX] = endsX(stick);
    expect(minX).toBeLessThan(left!.x - overhang / 2);
    expect(maxX).toBeGreaterThan(right!.x + overhang / 2);

    // Bent by the press depth (not pushed through the supports: before the cap the centre went
    // ≈ 10 cm down, to the table), and well above the table everywhere.
    const poses = stick.segmentPoses();
    const l = stick.params.segmentLength;
    const supportLine =
      (centrelineHeightAt(poses, l, left!.x) + centrelineHeightAt(poses, l, right!.x)) / 2;
    const delta = supportLine - centrelineHeightAt(poses, l, 0);
    expect(relativeError(delta, centre!.depth)).toBeLessThan(BEAM_THEORY_TOLERANCE);
    const lowest = Math.min(...poses.map((p) => p.position.y));
    expect(lowest).toBeGreaterThan(THREE_POINT_BEND.height - 2 * centre!.depth);

    // Stores the beam's 24·EI·δ²/L³ (measured within 4%) and is held at rest.
    const si = stickDefinitionToSI(def);
    const EI = (si.youngsModulus * si.width * si.thickness ** 3) / 12; // N·m²
    const theory = (24 * EI * lengthFromSim(delta) ** 2) / lengthFromSim(span) ** 3; // J
    const stored = stick.elasticEnergy();
    expect(relativeError(energyFromSim(stored), theory)).toBeLessThan(STORED_ENERGY_TOLERANCE);
    expect(stick.kineticEnergy('solver') / stored).toBeLessThan(1e-6); // measured ≤ 2e-8
  });

  it('releases cleanly when the centre press is removed', SLOW_TEST, () => {
    const { scene, stick, press } = heldBend(def);
    const stored = stick.elasticEnergy();
    const mg = stick.params.segmentMass * stick.segments.length * GRAVITY_SIM;
    const heldY = stick.centerOfMass().y;
    expect(press.remove('Centre press')).toBe(true);

    // What the springs released: kinetic energy plus the gain in gravitational energy.
    let peak = 0;
    const frames = Math.round(0.5 / scene.world.frameDt);
    for (let i = 0; i < frames; i++) {
      scene.world.step();
      peak = Math.max(peak, stick.kineticEnergy() + mg * (stick.centerOfMass().y - heldY));
    }
    expect(Number.isFinite(peak)).toBe(true);
    expect(peak / stored).toBeLessThan(RELEASE_ENERGY_MARGIN); // measured 0.18–0.77
    expect(peak / stored).toBeGreaterThan(0.1); // it does spring free

    // Then it comes to rest (on the supports or on the ground).
    stepFor(scene.world, 2.5);
    expect(stick.kineticEnergy('solver') / stored).toBeLessThan(1e-6); // measured ≤ 5e-8
  });
});

// The μ = 0 corner (#55). Without friction, a stick turned by ψ across the rollers stores
// E₀·cos³ψ, so it twists off (within 0.2 s, mid-ramp, before the guide); the segmented stick is
// also unstable along its length. The centre press's guide holds both, and does no work in the
// symmetric bend, so the bend is the same as with friction.
const FRICTIONLESS: readonly { readonly name: string; readonly def: StickDefinition }[] = [
  {
    name: 'standard stick',
    def: createStickDefinition({ staticFriction: 0, kineticFriction: 0 }),
  },
  {
    name: 'longest and thinnest',
    def: createStickDefinition({
      lengthMm: L.max,
      thicknessMm: T.min,
      staticFriction: 0,
      kineticFriction: 0,
    }),
  },
];
// A "stays stable" check runs at least 5 s (physics-testing skill).
const FRICTIONLESS_HOLD_TIME = 5;
// Off-centre drift allowed after the hold, cm (10 µm). Measured ≤ 1 µm along and across for the
// standard stick; before the guide it left the supports, i.e. moved by centimetres.
const CENTRING_TOLERANCE = 1e-3;
// Largest segment yaw, as the quaternion's y component (≈ ψ/2): 1 mrad. Measured ≤ 0.04 mrad; a
// stick twisting off the rollers passes 0.1 rad.
const YAW_TOLERANCE = 5e-4;

describe.each(FRICTIONLESS)('three-point bend without friction (#55): $name', ({ def }) => {
  const [left, right, centre] = threePointBendFor(def);
  const span = right!.x - left!.x;

  function frictionlessHold() {
    const scene = new DemoScene({ preset: 'three-point-bend', stick: def });
    scenes.push(scene);
    stepFor(scene.world, FRICTIONLESS_HOLD_TIME);
    return { scene, stick: scene.sticks[0]!.stick, press: scene.pressPoints! };
  }

  it('holds a centred, untwisted bend storing beam-theory energy', SLOW_TEST, () => {
    const { stick, press } = frictionlessHold();

    expect(press.list().every((p) => p.touching)).toBe(true);
    const com = stick.centerOfMass();
    expect(Math.abs(com.x)).toBeLessThan(CENTRING_TOLERANCE);
    expect(Math.abs(com.z)).toBeLessThan(CENTRING_TOLERANCE);
    const yaw = Math.max(...stick.segments.map((s) => Math.abs(s.rotation().y)));
    expect(yaw).toBeLessThan(YAW_TOLERANCE);

    const poses = stick.segmentPoses();
    const l = stick.params.segmentLength;
    const supportLine =
      (centrelineHeightAt(poses, l, left!.x) + centrelineHeightAt(poses, l, right!.x)) / 2;
    const delta = supportLine - centrelineHeightAt(poses, l, 0);
    expect(relativeError(delta, centre!.depth)).toBeLessThan(BEAM_THEORY_TOLERANCE);
    const si = stickDefinitionToSI(def);
    const EI = (si.youngsModulus * si.width * si.thickness ** 3) / 12; // N·m²
    const theory = (24 * EI * lengthFromSim(delta) ** 2) / lengthFromSim(span) ** 3; // J
    const stored = stick.elasticEnergy();
    expect(relativeError(energyFromSim(stored), theory)).toBeLessThan(STORED_ENERGY_TOLERANCE);
    expect(stick.kineticEnergy('solver') / stored).toBeLessThan(1e-6);
  });

  it('springs free when the centre press (and its guide) is removed', SLOW_TEST, () => {
    const { scene, stick, press } = frictionlessHold();
    const stored = stick.elasticEnergy();
    const mg = stick.params.segmentMass * stick.segments.length * GRAVITY_SIM;
    const heldY = stick.centerOfMass().y;
    expect(press.remove('Centre press')).toBe(true);

    let peak = 0;
    const frames = Math.round(0.5 / scene.world.frameDt);
    for (let i = 0; i < frames; i++) {
      scene.world.step();
      peak = Math.max(peak, stick.kineticEnergy() + mg * (stick.centerOfMass().y - heldY));
    }
    // No "comes to rest" check: on frictionless contacts the stick can keep sliding.
    expect(Number.isFinite(peak)).toBe(true);
    expect(peak / stored).toBeLessThan(RELEASE_ENERGY_MARGIN);
    expect(peak / stored).toBeGreaterThan(0.1);
  });

  it('holds again after a saved bend is restored (#11 reset restores the guide)', SLOW_TEST, () => {
    const { scene, stick, press } = frictionlessHold();
    const controller = new SimController(scene.world, { countContacts: false });
    controller.onReset(() => press.syncFromWorld());
    controller.saveState();
    const stored = stick.elasticEnergy();
    expect(press.remove('Centre press')).toBe(true);
    stepFor(scene.world, 0.3);

    expect(controller.reset()).toBe('saved');
    // The snapshot restores the guide's enabled state (Jolt saves it with the constraints), and
    // syncFromWorld re-reads it too; without it the stick would twist off again within 0.2 s.
    stepFor(scene.world, 1);
    expect(press.list().every((p) => !p.removed && p.touching)).toBe(true);
    expect(relativeError(stick.elasticEnergy(), stored)).toBeLessThan(0.01);
    expect(Math.abs(stick.centerOfMass().x)).toBeLessThan(CENTRING_TOLERANCE);
    controller.dispose();
  });
});
