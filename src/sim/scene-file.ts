/**
 * Saved configurations (#16): what a user set up, as a versioned JSON document that can be
 * exported to a file, imported again, or shared in a link (`app/share-link.ts`).
 *
 * A configuration holds the scene preset, the Stick panel's applied stick, the builder's scene
 * description (each stick's definition, pose and held flag, and a woven scene's crossings, #14)
 * and the scene settings (surface, gravity). It never holds physics state: loading one rebuilds the world from the description,
 * as every builder edit does.
 *
 * Units: stick definitions are in real-world units (mm, kg/m³, GPa) as in `stick-definition.ts`;
 * poses are in sim units (cm, rad) as in `scene-description.ts`; gravity is in m/s², the UI's
 * unit.
 *
 * Files and links are untrusted input. {@link parseSceneFile} never throws: it checks the size,
 * the JSON, the shape and every limit the app enforces when a user types values (#41: field
 * ranges and the stiffness ceiling; #12: stick count, ids and poses), and builds a fresh frozen
 * configuration from the checked values, so nothing of the parsed object (unknown keys,
 * `__proto__`) is kept.
 *
 * Versions: {@link SCENE_FILE_VERSION} is the version written. Older versions are migrated
 * forward one step at a time ({@link MIGRATIONS}) before validation, so old files keep loading;
 * a newer version is refused with a message saying so. Adding a field to the format bumps the
 * version and adds a migration that fills the field's default.
 *
 * - Version 1 (#16): the first.
 * - Version 2 (#47): a builder stick's pose may have a `bend`, a list of `{ at, offset }` points
 *   (cm, written to 1 µm, `bend-profile.ts`); absent or `[]` is straight. Version 1 files load
 *   with straight sticks.
 * - Version 3 (#14): the builder scene's `crossings`.
 * - Version 4 (#35): `pressLayout`, the three-point bend's press points (`press-layout.ts`): `null`
 *   for the default layout scaled to the stick, or a list of `{ name, x, side, depth }` (cm, to
 *   0.1 µm), checked against the file's Stick panel stick. Version 3 files load with the default.
 */
import { MAX_BEND_POINTS, type BendPoint } from './bend-profile';
import { SURFACES, isSurfaceId, type SurfaceId } from './ground';
import {
  MAX_PRESS_NAME_LENGTH,
  MAX_PRESS_POINTS,
  pressLayoutErrors,
  roundPressCm,
  type PressLayout,
  type PressLayoutPoint,
} from './press-layout';
import {
  MAX_SCENE_STICKS,
  SCENE_DESCRIPTION_VERSION,
  sceneDescriptionErrors,
  type SceneCrossing,
  type SceneDescription,
  type SceneStickDescription,
  type StickPose,
} from './scene-description';
import { SCENE_PRESETS, isScenePreset, type ScenePreset } from './scene-presets';
import { STICK_LIMITS, STICK_PRESETS, type StickDefinition } from './stick-definition';
import { stickSimulationErrors } from './stick-mapping';

/** The `format` field: tells a StickPhysics configuration from other JSON. */
export const SCENE_FILE_FORMAT = 'stick-physics-scene';
/**
 * The version this app writes, and the newest it reads. Version 2 (#47) adds a builder stick's
 * pre-bend; version 3 (#14) adds the builder scene's `crossings` (woven scenes); version 4 (#35)
 * adds the three-point bend's `pressLayout`.
 */
export const SCENE_FILE_VERSION = 4;
/**
 * Longest configuration text accepted, characters. A 40-stick scene, pretty-printed, is about
 * 20 000; the cap leaves room while keeping a hostile file or link from costing much to parse.
 */
export const MAX_SCENE_FILE_CHARS = 200_000;
/** Longest stick name accepted (the presets are one word; "Custom" for edited sticks). */
export const MAX_STICK_NAME_LENGTH = 40;
/** Gravity range, m/s²: the same as the Gravity field's. */
export const GRAVITY_LIMITS = Object.freeze({ min: 0, max: 100 });

export interface SceneSettings {
  readonly surface: SurfaceId;
  /** Gravity magnitude, m/s². */
  readonly gravitySI: number;
}

/** Everything a saved configuration restores. */
export interface SceneConfiguration {
  readonly preset: ScenePreset;
  /** The Stick panel's applied stick (the single-stick scenes, and the builder's "Add stick"). */
  readonly stick: StickDefinition;
  readonly settings: SceneSettings;
  /** The builder's sticks. */
  readonly description: SceneDescription;
  /** The three-point bend's press points (#35); undefined for the default layout. */
  readonly pressLayout?: PressLayout | undefined;
}

export type ParseResult =
  | { readonly ok: true; readonly configuration: SceneConfiguration }
  | { readonly ok: false; readonly errors: readonly string[] };

/** Most problems a failed parse reports; the rest are summarised in one line. */
export const MAX_REPORTED_ERRORS = 5;

const DEFINITION_KEYS = [
  'lengthMm',
  'widthMm',
  'thicknessMm',
  'endRadiusMm',
  'densityKgPerM3',
  'youngsModulusGPa',
  'dampingRatio',
  'staticFriction',
  'kineticFriction',
  'restitution',
] as const satisfies readonly (keyof typeof STICK_LIMITS)[];
/** The pose's numbers; its `bend` (version 2) is read separately. */
const POSE_KEYS = [
  'x',
  'z',
  'height',
  'yaw',
  'tilt',
] as const satisfies readonly (keyof StickPose)[];
const STICK_ID = /^stick-[1-9]\d{0,5}$/;

/**
 * Upgrades a document of version N to N + 1, indexed by N. A migration receives a plain JSON
 * object (untrusted: it has not been validated yet) and returns one; validation happens after the
 * last step, so a migration leaves anything it does not recognise for validation to report.
 */
const MIGRATIONS: Migrations = Object.freeze({
  /** 1 → 2 (#47): every builder stick starts straight. */
  1: (doc: Record<string, unknown>) => {
    const scene = doc.scene;
    if (!isRecord(scene) || !Array.isArray(scene.sticks)) return doc;
    const sticks: unknown[] = scene.sticks;
    return {
      ...doc,
      scene: {
        ...scene,
        sticks: sticks.map((stick) =>
          isRecord(stick) && isRecord(stick.pose)
            ? { ...stick, pose: { ...stick.pose, bend: [] } }
            : stick,
        ),
      },
    };
  },
  /** 2 → 3 (#14): there were no woven scenes, so the builder scene crosses nothing. */
  2: (doc: Record<string, unknown>) =>
    isRecord(doc.scene) ? { ...doc, scene: { ...doc.scene, crossings: [] } } : doc,
  /** 3 → 4 (#35): press points could not be placed, so the bend used the default layout. */
  3: (doc: Record<string, unknown>) => ({ ...doc, pressLayout: null }),
});

export type Migrations = Readonly<
  Record<number, (doc: Record<string, unknown>) => Record<string, unknown>>
>;

/** The versions {@link parseSceneFile} reads; tests swap in a future version's. */
export interface SceneFileSchema {
  /** The newest version read; older ones are migrated up to it. */
  readonly version: number;
  readonly migrations: Migrations;
}

const SCHEMA: SceneFileSchema = Object.freeze({
  version: SCENE_FILE_VERSION,
  migrations: MIGRATIONS,
});

/**
 * The configuration as a JSON document: pretty-printed by default, so a saved file is readable;
 * `compact` for a share link.
 */
export function serializeSceneFile(
  configuration: SceneConfiguration,
  { compact = false }: { compact?: boolean } = {},
): string {
  const { preset, stick, settings, description, pressLayout } = configuration;
  return JSON.stringify(
    {
      format: SCENE_FILE_FORMAT,
      version: SCENE_FILE_VERSION,
      preset,
      settings: { surface: settings.surface, gravity: settings.gravitySI },
      stick: definitionJson(stick),
      scene: {
        sticks: description.sticks.map((s) => ({
          id: s.id,
          definition: definitionJson(s.definition),
          pose: {
            ...Object.fromEntries(POSE_KEYS.map((k) => [k, s.pose[k]])),
            // Only when it has points, to 1 µm: it keeps share links short (#16's hash limit).
            ...(s.pose.bend?.length && {
              bend: s.pose.bend.map((p) => ({
                at: micrometres(p.at),
                offset: micrometres(p.offset),
              })),
            }),
          },
          held: s.held,
        })),
        crossings: (description.crossings ?? []).map(({ a, b, over }) => ({ a, b, over })),
      },
      pressLayout: pressLayout
        ? pressLayout.map((p) => ({
            name: p.name,
            // On the layout's own 0.1 µm grid: coarser, a support at the edge of its reach
            // could round past it and the file would not load.
            x: roundPressCm(p.x),
            side: p.side,
            depth: roundPressCm(p.depth),
          }))
        : null,
    },
    null,
    compact ? undefined : 2,
  );
}

/**
 * Reads a configuration from untrusted text (a file or a share link). Never throws; on failure
 * the errors are readable sentences, at most {@link MAX_REPORTED_ERRORS} plus a summary line.
 */
export function parseSceneFile(text: string, schema: SceneFileSchema = SCHEMA): ParseResult {
  try {
    if (typeof text !== 'string') return fail(['The configuration is not text.']);
    if (text.length > MAX_SCENE_FILE_CHARS) {
      return fail([
        `The configuration is too large (${text.length} characters; at most ${MAX_SCENE_FILE_CHARS}).`,
      ]);
    }
    let doc: unknown;
    try {
      doc = JSON.parse(text);
    } catch {
      return fail(['The configuration is not valid JSON.']);
    }
    return readDocument(doc, schema);
  } catch (error) {
    // A bug in the checks above must not escape: report it as a failed load.
    return fail([`The configuration could not be read (${String(error)}).`]);
  }
}

function readDocument(doc: unknown, schema: SceneFileSchema): ParseResult {
  if (!isRecord(doc) || doc.format !== SCENE_FILE_FORMAT) {
    return fail(['This is not a StickPhysics configuration file.']);
  }
  const version = doc.version;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    return fail(['The configuration has no valid version number.']);
  }
  if (version > schema.version) {
    return fail([
      `The configuration was made by a newer version of StickPhysics (format version ${version}; ` +
        `this one reads up to ${schema.version}). Reload the page to get the latest version.`,
    ]);
  }
  let current: Record<string, unknown> = doc;
  for (let v = version; v < schema.version; v++) {
    const migrate = schema.migrations[v];
    if (!migrate) return fail([`Format version ${v} is not supported.`]);
    current = migrate(current);
  }

  const errors: string[] = [];
  const preset = readPreset(current.preset, errors);
  const settings = readSettings(current.settings, errors);
  const stick = readDefinition(current.stick, 'Stick panel stick', errors);
  const description = readDescription(current.scene, errors);
  const pressLayout = readPressLayout(current.pressLayout, stick, errors);
  if (errors.length > 0 || !preset || !settings || !stick || !description || !pressLayout) {
    return fail(errors.length > 0 ? errors : ['The configuration could not be read.']);
  }
  return {
    ok: true,
    configuration: Object.freeze({
      preset,
      stick,
      settings,
      description,
      pressLayout: pressLayout === 'default' ? undefined : pressLayout,
    }),
  };
}

function readPreset(value: unknown, errors: string[]): ScenePreset | undefined {
  if (typeof value === 'string' && isScenePreset(value)) return value;
  errors.push(
    `Scene must be one of ${Object.keys(SCENE_PRESETS).join(', ')} (got ${describe(value)}).`,
  );
  return undefined;
}

function readSettings(value: unknown, errors: string[]): SceneSettings | undefined {
  if (!isRecord(value)) {
    errors.push('Settings are missing.');
    return undefined;
  }
  const { surface, gravity } = value;
  let ok = true;
  if (typeof surface !== 'string' || !isSurfaceId(surface)) {
    errors.push(
      `Surface must be one of ${Object.keys(SURFACES).join(', ')} (got ${describe(surface)}).`,
    );
    ok = false;
  }
  const { min, max } = GRAVITY_LIMITS;
  if (!isFiniteNumber(gravity) || gravity < min || gravity > max) {
    errors.push(`Gravity must be between ${min} and ${max} m/s² (got ${describe(gravity)}).`);
    ok = false;
  }
  return ok
    ? Object.freeze({ surface: surface as SurfaceId, gravitySI: gravity as number })
    : undefined;
}

/** A stick definition, checked against the #41 limits and the stiffness ceiling. */
function readDefinition(
  value: unknown,
  label: string,
  errors: string[],
): StickDefinition | undefined {
  if (!isRecord(value)) {
    errors.push(`${label}: the stick definition is missing.`);
    return undefined;
  }
  const { name } = value;
  const before = errors.length;
  if (typeof name !== 'string' || name.trim() === '' || name.length > MAX_STICK_NAME_LENGTH) {
    errors.push(`${label}: name must be text of 1 to ${MAX_STICK_NAME_LENGTH} characters.`);
  }
  const fields: Record<string, number> = {};
  for (const key of DEFINITION_KEYS) {
    const v = value[key];
    if (!isFiniteNumber(v)) {
      errors.push(`${label}: ${key} must be a number (got ${describe(v)}).`);
    } else {
      fields[key] = v;
    }
  }
  if (errors.length > before) return undefined;
  const definition = Object.freeze({ name: name as string, ...fields }) as StickDefinition;
  const problems = stickSimulationErrors(definition);
  for (const p of problems) errors.push(`${label}: ${p}.`);
  return problems.length > 0 ? undefined : (samePreset(definition) ?? definition);
}

function readDescription(value: unknown, errors: string[]): SceneDescription | undefined {
  if (!isRecord(value) || !Array.isArray(value.sticks)) {
    errors.push('The builder scene is missing its list of sticks.');
    return undefined;
  }
  const before = errors.length;
  const raw: unknown[] = value.sticks;
  // Checked before reading each one, so a huge list is refused without doing the work.
  const max = MAX_SCENE_STICKS;
  if (raw.length > max) {
    errors.push(`The builder scene may hold at most ${max} sticks (got ${raw.length}).`);
    return undefined;
  }
  const sticks: SceneStickDescription[] = [];
  raw.forEach((entry, i) => {
    const stick = readStick(entry, i, errors);
    if (stick) sticks.push(stick);
  });
  const crossings = readCrossings(value.crossings, raw.length, errors);
  if (errors.length > before || !crossings) return undefined;
  const problems = sceneDescriptionErrors({
    version: SCENE_DESCRIPTION_VERSION,
    sticks,
    crossings,
  });
  for (const p of problems) errors.push(`${capitalize(readableIds(p))}.`);
  if (problems.length > 0) return undefined;
  // Renumbered stick-1, stick-2, … in order: the ids only need to be unique, and the builder
  // numbers new sticks after the highest, so a file's ids (say stick-999999) must not carry over.
  // The crossings are renumbered with them.
  const renumbered = new Map(sticks.map((s, i) => [s.id, `stick-${i + 1}`]));
  const id = (old: string) => renumbered.get(old)!;
  return Object.freeze({
    version: SCENE_DESCRIPTION_VERSION,
    sticks: Object.freeze(sticks.map((s) => Object.freeze({ ...s, id: id(s.id) }))),
    ...(crossings.length > 0 && {
      crossings: Object.freeze(
        crossings.map((c) => Object.freeze({ a: id(c.a), b: id(c.b), over: id(c.over) })),
      ),
    }),
  });
}

/**
 * The three-point bend's press points (#35): `'default'` for `null`, else fresh frozen points,
 * at most {@link MAX_PRESS_POINTS} (checked before reading them), that can bend `stick` (the
 * file's Stick panel stick; not checked when that stick is itself invalid).
 */
function readPressLayout(
  value: unknown,
  stick: StickDefinition | undefined,
  errors: string[],
): PressLayout | 'default' | undefined {
  // Absent: a file from a build that wrote no layout (as for crossings).
  if (value === null || value === undefined) return 'default';
  if (!Array.isArray(value)) {
    errors.push(`Press points must be a list or null (got ${describe(value)}).`);
    return undefined;
  }
  const raw: unknown[] = value;
  if (raw.length > MAX_PRESS_POINTS) {
    errors.push(`A layout has at most ${MAX_PRESS_POINTS} press points (got ${raw.length}).`);
    return undefined;
  }
  const before = errors.length;
  const points: PressLayoutPoint[] = [];
  raw.forEach((p, i) => {
    const at = `Press point ${i + 1}`;
    if (
      !isRecord(p) ||
      typeof p.name !== 'string' ||
      p.name.trim() === '' ||
      p.name.length > MAX_PRESS_NAME_LENGTH ||
      (p.side !== 'above' && p.side !== 'below') ||
      !isFiniteNumber(p.x) ||
      !isFiniteNumber(p.depth)
    ) {
      errors.push(
        `${at} must have a name (1 to ${MAX_PRESS_NAME_LENGTH} characters), a side (above or ` +
          'below) and numbers x and depth.',
      );
      return;
    }
    points.push(Object.freeze({ name: p.name, x: p.x, side: p.side, depth: p.depth }));
  });
  if (errors.length > before || !stick) return undefined;
  const problems = pressLayoutErrors(points, stick);
  for (const problem of problems) errors.push(`Press points: ${problem}.`);
  return problems.length > 0 ? undefined : Object.freeze(points);
}

/**
 * A woven scene's crossings (#14), shape only: {@link sceneDescriptionErrors} checks they name
 * the scene's sticks. At most one per pair of sticks.
 */
function readCrossings(
  value: unknown,
  stickCount: number,
  errors: string[],
): SceneCrossing[] | undefined {
  // Absent: a scene that crosses nothing (a file from a build that wrote no crossings).
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    errors.push('The builder scene’s crossings must be a list.');
    return undefined;
  }
  const raw: unknown[] = value;
  const max = (stickCount * (stickCount - 1)) / 2;
  if (raw.length > max) {
    errors.push(`The builder scene lists more crossings (${raw.length}) than its sticks can make.`);
    return undefined;
  }
  const before = errors.length;
  const crossings: SceneCrossing[] = [];
  raw.forEach((entry, i) => {
    const at = `Crossing ${i + 1}`;
    if (!isRecord(entry)) {
      errors.push(`${at} is not a crossing.`);
      return;
    }
    const { a, b, over } = entry;
    if (![a, b, over].every((v) => typeof v === 'string' && STICK_ID.test(v))) {
      errors.push(`${at}: a, b and over must be stick ids like stick-1.`);
      return;
    }
    crossings.push({ a: a as string, b: b as string, over: over as string });
  });
  return errors.length > before ? undefined : crossings;
}

function readStick(
  entry: unknown,
  index: number,
  errors: string[],
): SceneStickDescription | undefined {
  const at = `Builder stick ${index + 1}`;
  if (!isRecord(entry)) {
    errors.push(`${at} is not a stick.`);
    return undefined;
  }
  const { id, pose, held } = entry;
  const before = errors.length;
  if (typeof id !== 'string' || !STICK_ID.test(id)) {
    errors.push(`${at}: id must look like stick-1 (got ${describe(id)}).`);
  }
  const label = typeof id === 'string' && STICK_ID.test(id) ? readableIds(id) : at;
  if (typeof held !== 'boolean') errors.push(`${label}: held must be true or false.`);
  const readPose: Record<string, number> = {};
  let bend: readonly BendPoint[] = [];
  if (!isRecord(pose)) {
    errors.push(`${label}: the pose is missing.`);
  } else {
    for (const key of POSE_KEYS) {
      const v = pose[key];
      if (!isFiniteNumber(v)) {
        errors.push(`${label}: pose ${key} must be a number (got ${describe(v)}).`);
      } else {
        readPose[key] = v;
      }
    }
    bend = readBend(pose.bend, label, errors) ?? [];
  }
  const definition = readDefinition(entry.definition, label, errors);
  if (errors.length > before || !definition) return undefined;
  const frozenPose = bend.length > 0 ? { ...readPose, bend: Object.freeze(bend) } : readPose;
  return Object.freeze({
    id: id as string,
    definition,
    pose: Object.freeze(frozenPose) as unknown as StickPose,
    held: held as boolean,
  });
}

/**
 * A pose's bend points as fresh frozen objects (none when it has no `bend`): a list of at most {@link MAX_BEND_POINTS} (checked
 * before reading it), each with numeric `at` and `offset`. Whether they make a valid bend for the
 * stick is `sceneDescriptionErrors`' job.
 */
function readBend(value: unknown, label: string, errors: string[]): BendPoint[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    errors.push(`${label}: pose bend must be a list of points (got ${describe(value)}).`);
    return undefined;
  }
  const raw: unknown[] = value;
  if (raw.length > MAX_BEND_POINTS) {
    errors.push(`${label}: a bend has at most ${MAX_BEND_POINTS} points (got ${raw.length}).`);
    return undefined;
  }
  const points: BendPoint[] = [];
  const before = errors.length;
  raw.forEach((p, i) => {
    if (!isRecord(p) || !isFiniteNumber(p.at) || !isFiniteNumber(p.offset)) {
      errors.push(`${label}: bend point ${i + 1} must have numbers at and offset.`);
      return;
    }
    points.push(Object.freeze({ at: p.at, offset: p.offset }));
  });
  return errors.length > before ? undefined : points;
}

/**
 * The preset object itself when `def` has exactly a preset's values and name: the Stick panel
 * recognises presets by identity, so a loaded Jumbo shows as Jumbo, not Custom.
 */
function samePreset(def: StickDefinition): StickDefinition | undefined {
  return Object.values(STICK_PRESETS).find(
    (p) => p.name === def.name && DEFINITION_KEYS.every((k) => p[k] === def[k]),
  );
}

/** `cm` rounded to the micrometre (1e-4 cm), never "-0". */
function micrometres(cm: number): number {
  const rounded = Math.round(cm * 1e4) / 1e4;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function definitionJson(def: StickDefinition): Record<string, unknown> {
  return { name: def.name, ...Object.fromEntries(DEFINITION_KEYS.map((k) => [k, def[k]])) };
}

/** "stick-3: x must be…" → "Stick 3: x must be…". */
function readableIds(message: string): string {
  return message.replace(/(?<![\w-])stick-(\d+)/g, 'Stick $1');
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** A short, safe rendering of an untrusted value for an error message. */
function describe(value: unknown): string {
  if (value === undefined) return 'nothing';
  if (typeof value === 'string') {
    return JSON.stringify(value.length > 30 ? `${value.slice(0, 30)}…` : value);
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
    return String(value);
  }
  return Array.isArray(value) ? 'a list' : 'an object';
}

function fail(errors: string[]): ParseResult {
  const shown = errors.slice(0, MAX_REPORTED_ERRORS);
  if (errors.length > MAX_REPORTED_ERRORS) {
    shown.push(`…and ${errors.length - MAX_REPORTED_ERRORS} more problems.`);
  }
  return { ok: false, errors: Object.freeze(shown) };
}
