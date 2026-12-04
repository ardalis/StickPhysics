/**
 * A scene description (#12, story #3): the sticks a user builds, as plain data. Each stick has a
 * definition, a pose and a "held" flag. The builder edits a description; `DemoScene`'s
 * `'builder'` preset builds the world from it. It is JSON-safe, so save/load (#16) can
 * serialise it as is.
 *
 * Immutable: every edit returns a new description, which makes undo/redo a list of
 * descriptions (`scene-history.ts`).
 *
 * Units are the simulation's (cm, rad; `units.ts`), like the rest of `src/sim`. The UI shows mm
 * and degrees and converts at its boundary. No Jolt imports, so the UI can use this module
 * before the physics chunk loads.
 */
import { bendErrors, bentMinimumHeight, isStraight, type BendPoint } from './bend-profile';
import { multiplyQuat, quatFromAxisAngle, vec3, type Quat } from './math';
import { lapsWithoutCrossing, stickFootprint } from './scene-crossings';
import { mmToMetres, stickDefinitionErrors, type StickDefinition } from './stick-definition';
import { lengthToSim } from './units';

/**
 * Where a stick starts. The stick frame has x along the stick, y through its thickness and z
 * across its width; a pose of all zeros lies flat along the world x axis, centred on the origin.
 */
export interface StickPose {
  /** Centre, along the ground, cm. */
  readonly x: number;
  /** Centre, along the ground, cm. */
  readonly z: number;
  /** Height of the stick's centre above the ground's top face, cm. */
  readonly height: number;
  /** Turn about the vertical axis, rad (positive turns +x towards −z, right-handed about +y). */
  readonly yaw: number;
  /** Tilt about the stick's width axis, rad: positive raises the stick's +x end. */
  readonly tilt: number;
  /**
   * The stick's starting bend (#47): points its centreline passes through, in the stick frame
   * (`bend-profile.ts`), before the tilt and turn. Absent, or fewer than three points: straight
   * (the points are kept for the next edit). A bent stick is
   * built on that shape with straight rest angles, so it stores its bending energy from the start.
   */
  readonly bend?: readonly BendPoint[];
}

export interface SceneStickDescription {
  /** Unique within its description, e.g. `stick-3`; also the stick's name in the world. */
  readonly id: string;
  readonly definition: StickDefinition;
  readonly pose: StickPose;
  /** Held in place (kinematic) while building; Settle releases it. */
  readonly held: boolean;
}

/** Where two sticks of a woven scene cross (#14): which one goes over. */
export interface SceneCrossing {
  /** Stick ids. */
  readonly a: string;
  readonly b: string;
  /** `a` or `b`: the stick on top. */
  readonly over: string;
}

export interface SceneDescription {
  /** Schema version, for save/load (#16). */
  readonly version: typeof SCENE_DESCRIPTION_VERSION;
  readonly sticks: readonly SceneStickDescription[];
  /**
   * Present and non-empty in a **woven** scene (#14): every pair of sticks that cross in plan
   * view, and which goes over. A woven scene is built as a weave (`weave.ts`): each stick at its
   * pose's x, z and yaw, bent over and under its neighbours, and Settle loads it. Every other
   * pose field (height, tilt, and any pre-bend #47 adds) is ignored there: the weave sets the
   * shape. Whether the listed pairs really cross is checked when it is built.
   */
  readonly crossings?: readonly SceneCrossing[];
}

export const SCENE_DESCRIPTION_VERSION = 1;

/** Most sticks a description may hold. The builder's world steps every one of them. */
export const MAX_SCENE_STICKS = 40;
/** How far a stick's centre may be from the origin along x or z, cm (inside the 200 cm ground). */
export const MAX_HORIZONTAL_OFFSET = 90;
/** Highest a stick's centre may start, cm. */
export const MAX_START_HEIGHT = 100;
/** Steepest tilt, rad (±90°: standing on end). */
export const MAX_TILT = Math.PI / 2;
/** A stick's lowest point may start this far into the ground at most, cm (rounding slack). */
const GROUND_TOLERANCE = 1e-6;

export const EMPTY_SCENE: SceneDescription = Object.freeze({
  version: SCENE_DESCRIPTION_VERSION,
  sticks: Object.freeze([]) as readonly SceneStickDescription[],
});

/** The stick's orientation: yaw about world y, applied after the tilt about the stick's z. */
export function stickRotation(pose: Pick<StickPose, 'yaw' | 'tilt'>): Quat {
  return multiplyQuat(
    quatFromAxisAngle(vec3(0, 1, 0), pose.yaw),
    quatFromAxisAngle(vec3(0, 0, 1), pose.tilt),
  );
}

/**
 * Lowest centre height at which a stick with this tilt (and bend) clears the ground, cm: for a
 * straight stick the box corner reaches (L/2)·|sin θ| + (t/2)·cos θ below the centre; a bent one
 * reaches as low as its bent outline does (`bentMinimumHeight`).
 */
export function minimumHeight(
  definition: StickDefinition,
  tilt: number,
  bend?: readonly BendPoint[],
): number {
  if (!isStraight(bend)) return bentMinimumHeight(definition, tilt, bend!);
  const halfLength = lengthToSim(mmToMetres(definition.lengthMm)) / 2;
  const halfThickness = lengthToSim(mmToMetres(definition.thicknessMm)) / 2;
  return halfLength * Math.abs(Math.sin(tilt)) + halfThickness * Math.abs(Math.cos(tilt));
}

/** The pose of a stick lying flat on the ground at (x, z). */
export function restingPose(definition: StickDefinition, x = 0, z = 0, yaw = 0): StickPose {
  return Object.freeze({ x, z, height: minimumHeight(definition, 0), yaw, tilt: 0 });
}

/** The first `stick-N` id not used in `scene` (N counts up from 1; ids are never reused). */
export function nextStickId(scene: SceneDescription): string {
  let max = 0;
  for (const s of scene.sticks) {
    const match = /^stick-(\d+)$/.exec(s.id);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `stick-${max + 1}`;
}

/**
 * Adds a held stick. Without a pose it lies flat on the ground, a little further along +z than
 * the last stick, so new sticks do not start inside each other. In a woven scene, if that spot
 * lies on another stick without crossing it (which the weave cannot plan, #149), it goes further
 * along +z, a step at a time, to the first spot clear of them all (#160).
 */
export function addStick(
  scene: SceneDescription,
  definition: StickDefinition,
  pose?: StickPose,
): { scene: SceneDescription; id: string } {
  const id = nextStickId(scene);
  const placed =
    pose ??
    clearPlacement(scene, definition, (step) => {
      const last = scene.sticks.at(-1);
      const z = last
        ? last.pose.z + (step + 1) * stickSpacing(definition)
        : step * stickSpacing(definition);
      return restingPose(definition, 0, z);
    });
  const stick: SceneStickDescription = Object.freeze({
    id,
    definition,
    pose: freezePose(placed),
    held: true,
  });
  return { scene: withSticks(scene, [...scene.sticks, stick]), id };
}

/** How far apart Add stick and Duplicate set sticks side by side: one width plus 1 cm. */
function stickSpacing(definition: StickDefinition): number {
  return lengthToSim(mmToMetres(definition.widthMm)) + 1;
}

/** Most spots {@link clearPlacement} tries before giving up. */
const PLACEMENT_TRIES = 2 * MAX_SCENE_STICKS;

/**
 * Where to put a new stick: `candidate(0)` in a plain scene. In a woven scene, the first of
 * `candidate(0)`, `candidate(1)`, … that stays within {@link MAX_HORIZONTAL_OFFSET} and lies on no
 * stick without crossing it (`lapsWithoutCrossing`, the rule `planWeave` refuses by, #149); if none of
 * the first {@link PLACEMENT_TRIES} is, `candidate(0)`, which the builder then refuses as before.
 */
function clearPlacement(
  scene: SceneDescription,
  definition: StickDefinition,
  candidate: (step: number) => StickPose,
): StickPose {
  if (!isWoven(scene)) return candidate(0);
  const others = scene.sticks.map(stickFootprint);
  for (let step = 0; step < PLACEMENT_TRIES; step++) {
    const pose = candidate(step);
    if (Math.abs(pose.x) > MAX_HORIZONTAL_OFFSET || Math.abs(pose.z) > MAX_HORIZONTAL_OFFSET) {
      continue;
    }
    const footprint = stickFootprint({ definition, pose });
    if (!others.some((o) => lapsWithoutCrossing(footprint, o))) return pose;
  }
  return candidate(0);
}

export interface StickPatch {
  readonly pose?: Partial<StickPose>;
  readonly held?: boolean;
  readonly definition?: StickDefinition;
}

/** Applies `patch` to the stick `id`. Throws if there is no such stick. */
export function updateStick(
  scene: SceneDescription,
  id: string,
  patch: StickPatch,
): SceneDescription {
  const index = indexOf(scene, id);
  const old = scene.sticks[index]!;
  const stick: SceneStickDescription = Object.freeze({
    id,
    definition: patch.definition ?? old.definition,
    pose: freezePose({ ...old.pose, ...patch.pose }),
    held: patch.held ?? old.held,
  });
  const sticks = [...scene.sticks];
  sticks[index] = stick;
  return withSticks(scene, sticks);
}

/** Removes the stick `id`, and any crossings it was in. Throws if there is no such stick. */
export function removeStick(scene: SceneDescription, id: string): SceneDescription {
  const index = indexOf(scene, id);
  const next = withSticks(
    scene,
    scene.sticks.filter((_, i) => i !== index),
  );
  if (!scene.crossings) return next;
  return Object.freeze({
    ...next,
    crossings: Object.freeze(scene.crossings.filter((c) => c.a !== id && c.b !== id)),
  });
}

/** Whether `scene` is woven (#14): it lists crossings. */
export function isWoven(scene: SceneDescription): boolean {
  return (scene.crossings?.length ?? 0) > 0;
}

/**
 * Copies the stick `id` (definition, pose, held), moved one stick width plus 1 cm beside it, at
 * right angles to its heading (+z for an unturned stick), so the copy does not start inside the
 * original (#160: before, always along +z, which laid a turned stick's copy along it). In a
 * woven scene, if that spot lies on another stick without crossing it, the copy tries the other
 * side, then two widths out on either side, and so on, to the first clear spot. The copy goes
 * last.
 */
export function duplicateStick(
  scene: SceneDescription,
  id: string,
): { scene: SceneDescription; id: string } {
  const source = scene.sticks[indexOf(scene, id)]!;
  const offset = stickSpacing(source.definition);
  // Across the stick in plan view: its z axis turned by its yaw (+z for an unturned stick).
  const acrossX = withoutNoise(Math.sin(source.pose.yaw));
  const acrossZ = withoutNoise(Math.cos(source.pose.yaw));
  // Beside the original: 1, −1, 2, −2, … spacings across it.
  const pose = clearPlacement(scene, source.definition, (step) => {
    const k = (step % 2 === 0 ? 1 : -1) * (Math.floor(step / 2) + 1);
    return {
      ...source.pose,
      x: source.pose.x + k * offset * acrossX,
      z: source.pose.z + k * offset * acrossZ,
    };
  });
  const added = addStick(scene, source.definition, pose);
  return { scene: updateStick(added.scene, added.id, { held: source.held }), id: added.id };
}

/**
 * `v`, or 0 if it is rounding noise (cos 90° is 6e-17, not 0), so a turned stick's copy keeps
 * the original's exact x or z rather than one a few ulps off.
 */
const withoutNoise = (v: number): number => (Math.abs(v) < 1e-12 ? 0 : v);

/** Holds or releases every stick. */
export function setAllHeld(scene: SceneDescription, held: boolean): SceneDescription {
  return withSticks(
    scene,
    scene.sticks.map((s) => (s.held === held ? s : Object.freeze({ ...s, held }))),
  );
}

/** Problems with `scene`, each naming the stick; empty when it is valid. */
export function sceneDescriptionErrors(scene: SceneDescription): string[] {
  const errors: string[] = [];
  if (scene.version !== SCENE_DESCRIPTION_VERSION) {
    errors.push(`unsupported scene version ${String(scene.version)}`);
  }
  if (scene.sticks.length > MAX_SCENE_STICKS) {
    errors.push(`at most ${MAX_SCENE_STICKS} sticks (got ${scene.sticks.length})`);
  }
  const ids = new Set<string>();
  for (const s of scene.sticks) {
    if (ids.has(s.id)) errors.push(`duplicate stick id ${s.id}`);
    ids.add(s.id);
    for (const e of stickDefinitionErrors(s.definition)) errors.push(`${s.id}: ${e}`);
    errors.push(...poseErrors(s).map((e) => `${s.id}: ${e}`));
  }
  errors.push(...crossingErrors(scene, ids));
  return errors;
}

/** Problems with a scene's crossings, given its stick ids. */
function crossingErrors(scene: SceneDescription, ids: ReadonlySet<string>): string[] {
  const errors: string[] = [];
  const crossings = scene.crossings ?? [];
  const pairs = new Set<string>();
  for (const { a, b, over } of crossings) {
    const known = [a, b].filter((id) => ids.has(id));
    if (known.length < 2) {
      errors.push(`a crossing names a stick that is not in the scene (${a} and ${b})`);
      continue;
    }
    if (a === b) {
      errors.push(`${a} cannot cross itself`);
      continue;
    }
    if (over !== a && over !== b)
      errors.push(`the crossing of ${a} and ${b} must put one of them over`);
    const key = a < b ? `${a} ${b}` : `${b} ${a}`;
    if (pairs.has(key)) errors.push(`the crossing of ${a} and ${b} is listed twice`);
    pairs.add(key);
  }
  return errors;
}

/** Problems with one stick's pose (unprefixed); empty when it is valid. */
export function poseErrors(stick: Pick<SceneStickDescription, 'definition' | 'pose'>): string[] {
  const { pose } = stick;
  const errors: string[] = [];
  const finite = (key: Exclude<keyof StickPose, 'bend'>) => {
    if (!Number.isFinite(pose[key])) errors.push(`${key} must be a finite number`);
    return Number.isFinite(pose[key]);
  };
  if (finite('x') && Math.abs(pose.x) > MAX_HORIZONTAL_OFFSET) {
    errors.push(`x must be within ±${MAX_HORIZONTAL_OFFSET} cm`);
  }
  if (finite('z') && Math.abs(pose.z) > MAX_HORIZONTAL_OFFSET) {
    errors.push(`z must be within ±${MAX_HORIZONTAL_OFFSET} cm`);
  }
  finite('yaw');
  const bend = pose.bend ?? [];
  const bendProblems = bendErrors(stick.definition, bend);
  errors.push(...bendProblems);
  const tiltOk = finite('tilt') && Math.abs(pose.tilt) <= MAX_TILT;
  if (Number.isFinite(pose.tilt) && !tiltOk) errors.push('tilt must be within ±90°');
  if (finite('height')) {
    if (pose.height > MAX_START_HEIGHT) {
      errors.push(`height must be at most ${MAX_START_HEIGHT} cm`);
    } else if (
      tiltOk &&
      bendProblems.length === 0 &&
      pose.height < minimumHeight(stick.definition, pose.tilt, bend) - GROUND_TOLERANCE
    ) {
      errors.push('the stick would start inside the ground: raise it or reduce the tilt');
    }
  }
  return errors;
}

/** A frozen copy of `pose`, its bend points too; a bend with no points is left out. */
function freezePose(pose: StickPose): StickPose {
  const { bend, ...rest } = pose;
  if (!bend || bend.length === 0) return Object.freeze(rest);
  return Object.freeze({
    ...rest,
    bend: Object.freeze(bend!.map((p) => Object.freeze({ at: p.at, offset: p.offset }))),
  });
}

function indexOf(scene: SceneDescription, id: string): number {
  const index = scene.sticks.findIndex((s) => s.id === id);
  if (index < 0) throw new RangeError(`No stick with id ${id}`);
  return index;
}

function withSticks(
  scene: SceneDescription,
  sticks: readonly SceneStickDescription[],
): SceneDescription {
  return Object.freeze({ ...scene, sticks: Object.freeze(sticks) });
}
