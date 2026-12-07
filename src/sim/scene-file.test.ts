/* eslint-disable @typescript-eslint/no-explicit-any -- malformed and migrated documents */
import { describe, expect, it } from 'vitest';
import {
  EMPTY_SCENE,
  MAX_SCENE_STICKS,
  addStick,
  restingPose,
  updateStick,
  type SceneDescription,
} from './scene-description';
import {
  MAX_REPORTED_ERRORS,
  MAX_SCENE_FILE_CHARS,
  SCENE_FILE_FORMAT,
  SCENE_FILE_VERSION,
  parseSceneFile,
  serializeSceneFile,
  type SceneConfiguration,
} from './scene-file';
import { basketWeaveDescription } from './woven-scenes';
import { STICK_LIMITS, STICK_PRESETS, mergeStickDefinition } from './stick-definition';
import { defaultPressLayout, pressLayoutErrors, roundPressCm } from './press-layout';

const standard = STICK_PRESETS.standard;
const jumbo = STICK_PRESETS.jumbo;

function builderScene(): SceneDescription {
  let scene = addStick(EMPTY_SCENE, standard).scene;
  scene = addStick(scene, jumbo, {
    ...restingPose(jumbo, 10, -5, 0.5),
    height: 3,
    tilt: 0.2,
  }).scene;
  return updateStick(scene, 'stick-2', { held: false });
}

const configuration: SceneConfiguration = {
  preset: 'builder',
  stick: mergeStickDefinition({ lengthMm: 120, youngsModulusGPa: 10 }),
  settings: { surface: 'carpet', gravitySI: 3.7 },
  description: builderScene(),
};

/** The serialised configuration as a mutable object, for building bad documents. */
function doc(): Record<string, any> {
  return JSON.parse(serializeSceneFile(configuration));
}

function errorsFor(document: unknown): readonly string[] {
  const result = parseSceneFile(JSON.stringify(document));
  expect(result.ok).toBe(false);
  return result.ok ? [] : result.errors;
}

describe('serializeSceneFile / parseSceneFile', () => {
  it('round-trips a configuration exactly', () => {
    const result = parseSceneFile(serializeSceneFile(configuration));
    expect(result).toEqual({ ok: true, configuration });
  });

  it('round-trips every preset scene with each preset stick and an empty builder', () => {
    for (const preset of ['drop', 'three-point-bend', 'builder'] as const) {
      for (const stick of Object.values(STICK_PRESETS)) {
        const c: SceneConfiguration = {
          preset,
          stick,
          settings: { surface: 'table', gravitySI: 9.81 },
          description: EMPTY_SCENE,
        };
        expect(parseSceneFile(serializeSceneFile(c))).toEqual({ ok: true, configuration: c });
      }
    }
  });

  it('writes the format marker, the schema version and readable JSON', () => {
    const text = serializeSceneFile(configuration);
    const parsed = JSON.parse(text);
    expect(parsed.format).toBe(SCENE_FILE_FORMAT);
    expect(parsed.version).toBe(SCENE_FILE_VERSION);
    expect(parsed.settings).toEqual({ surface: 'carpet', gravity: 3.7 });
    expect(text).toContain('\n  "preset": "builder"');
  });

  it('returns a frozen configuration', () => {
    const result = parseSceneFile(serializeSceneFile(configuration));
    if (!result.ok) throw new Error('expected a configuration');
    const c = result.configuration;
    expect(Object.isFrozen(c)).toBe(true);
    expect(Object.isFrozen(c.stick)).toBe(true);
    expect(Object.isFrozen(c.settings)).toBe(true);
    expect(Object.isFrozen(c.description.sticks)).toBe(true);
    expect(Object.isFrozen(c.description.sticks[0]!.pose)).toBe(true);
  });

  it('drops unknown keys and never keeps prototype keys from the input', () => {
    const text = serializeSceneFile(configuration)
      .replace('"preset"', '"__proto__": { "polluted": true }, "extra": 1, "preset"')
      .replace('"held": true', '"held": true, "constructor": { "prototype": { "x": 1 } }');
    const result = parseSceneFile(text);
    expect(result).toEqual({ ok: true, configuration });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    if (result.ok)
      expect(Object.keys(result.configuration.description.sticks[0]!)).toEqual([
        'id',
        'definition',
        'pose',
        'held',
      ]);
  });
});

describe('parseSceneFile: presets, ids and versions', () => {
  it('returns the preset objects themselves for preset sticks', () => {
    const result = parseSceneFile(serializeSceneFile({ ...configuration, stick: jumbo }));
    if (!result.ok) throw new Error(result.errors.join(' '));
    // The Stick panel recognises a preset by identity (`presetIdOf`).
    expect(result.configuration.stick).toBe(jumbo);
    expect(result.configuration.description.sticks[0]!.definition).toBe(standard);
    expect(result.configuration.description.sticks[1]!.definition).toBe(jumbo);
  });

  it('keeps a renamed or edited preset custom', () => {
    const d = doc();
    d.stick = { ...d.scene.sticks[1].definition, name: 'My jumbo' };
    const result = parseSceneFile(JSON.stringify(d));
    if (!result.ok) throw new Error(result.errors.join(' '));
    expect(result.configuration.stick).not.toBe(jumbo);
    expect(result.configuration.stick).toEqual({ ...jumbo, name: 'My jumbo' });
  });

  it('renumbers builder sticks in order, so new sticks get small ids again', () => {
    const d = doc();
    d.scene.sticks[0].id = 'stick-999999';
    d.scene.sticks[1].id = 'stick-4';
    const result = parseSceneFile(JSON.stringify(d));
    if (!result.ok) throw new Error(result.errors.join(' '));
    expect(result.configuration.description.sticks.map((s) => s.id)).toEqual([
      'stick-1',
      'stick-2',
    ]);
    expect(result.configuration.description.sticks[1]!.definition).toBe(jumbo);
  });

  it('migrates an older version step by step before validating it', () => {
    // A pretend future version V + 2 that renamed `settings.gravity` (V + 1) and back (V + 2).
    const V = SCENE_FILE_VERSION;
    const schema = {
      version: V + 2,
      migrations: {
        [V]: (old: Record<string, any>) => ({
          ...old,
          settings: { surface: old.settings.surface, g: old.settings.gravity },
        }),
        [V + 1]: (old: Record<string, any>) => ({
          ...old,
          settings: { surface: old.settings.surface, gravity: old.settings.g },
        }),
      },
    };
    expect(parseSceneFile(serializeSceneFile(configuration), schema)).toEqual({
      ok: true,
      configuration,
    });
    expect(
      parseSceneFile(JSON.stringify({ ...doc(), version: V + 1 }), {
        version: V + 2,
        migrations: {},
      }),
    ).toEqual({ ok: false, errors: [`Format version ${V + 1} is not supported.`] });
  });
});

describe('version 2: bent builder sticks (#47)', () => {
  const bend = [
    { at: -3.8, offset: 0.105 },
    { at: 0, offset: -0.105 },
    { at: 3.8, offset: 0.105 },
  ];
  const bent: SceneConfiguration = {
    ...configuration,
    description: updateStick(configuration.description, 'stick-1', {
      pose: { bend, height: 1 },
    }),
  };

  it('is written since version 2', () => {
    expect(SCENE_FILE_VERSION).toBeGreaterThanOrEqual(2);
  });

  it('round-trips a bend, to the micrometre, and writes none for a straight stick', () => {
    const text = serializeSceneFile(bent);
    expect(JSON.parse(text).scene.sticks.map((s: any) => s.pose.bend)).toEqual([bend, undefined]);
    const noisy = updateStick(bent.description, 'stick-1', {
      pose: { bend: bend.map((p) => ({ ...p, offset: p.offset + 1e-12 })) },
    });
    const written = JSON.parse(serializeSceneFile({ ...bent, description: noisy }));
    expect(written.scene.sticks[0].pose.bend).toEqual(bend);
    const result = parseSceneFile(text);
    expect(result).toEqual({ ok: true, configuration: bent });
    expect(
      result.ok && Object.isFrozen(result.configuration.description.sticks[0]!.pose.bend),
    ).toBe(true);
  });

  it('loads a version 1 file with straight sticks', () => {
    const v1 = doc();
    v1.version = 1;
    for (const stick of v1.scene.sticks) delete stick.pose.bend;
    expect(parseSceneFile(JSON.stringify(v1))).toEqual({ ok: true, configuration });
    // A malformed version 1 file is still reported by validation, not by the migration.
    const broken = { ...v1, scene: { sticks: [42] } };
    expect(errorsFor(broken)).toEqual(['Builder stick 1 is not a stick.']);
  });

  it('rejects a malformed, oversized or invalid bend', () => {
    const malformed = doc();
    malformed.scene.sticks[0].pose.bend = { at: 0 };
    expect(errorsFor(malformed)).toEqual([
      'Stick 1: pose bend must be a list of points (got an object).',
    ]);
    const huge = doc();
    huge.scene.sticks[0].pose.bend = Array.from({ length: 1000 }, () => ({ at: 0, offset: 0 }));
    expect(errorsFor(huge)).toEqual(['Stick 1: a bend has at most 6 points (got 1000).']);
    const notNumbers = doc();
    notNumbers.scene.sticks[0].pose.bend = [{ at: '1', offset: 0 }];
    expect(errorsFor(notNumbers)).toEqual([
      'Stick 1: bend point 1 must have numbers at and offset.',
    ]);
    const tooTight = doc();
    tooTight.scene.sticks[0].pose.height = 5;
    tooTight.scene.sticks[0].pose.bend = bend.map((p, i) => ({
      ...p,
      offset: i === 1 ? -0.5 : 0.5,
    }));
    expect(errorsFor(tooTight)[0]).toMatch(/^Stick 1: the bend is too tight/);
  });
});

describe('version 3: woven scenes (#14)', () => {
  it('reads a version 2 file (#47, before woven scenes) as a scene without crossings', () => {
    const v2 = doc();
    v2.version = 2;
    delete v2.scene.crossings;
    expect(parseSceneFile(JSON.stringify(v2))).toEqual({ ok: true, configuration });
    const v1 = doc();
    v1.version = 1;
    delete v1.scene.crossings;
    for (const stick of v1.scene.sticks) delete stick.pose.bend;
    expect(parseSceneFile(JSON.stringify(v1))).toEqual({ ok: true, configuration });
  });

  const woven: SceneConfiguration = {
    ...configuration,
    preset: 'builder',
    description: basketWeaveDescription(standard),
  };

  it('round-trips a woven description, crossings included', () => {
    const text = serializeSceneFile(woven);
    expect(JSON.parse(text).scene.crossings).toHaveLength(9);
    expect(parseSceneFile(text)).toEqual({ ok: true, configuration: woven });
    expect(JSON.parse(serializeSceneFile(configuration)).scene.crossings).toEqual([]);
  });

  it('renumbers the crossings with the sticks', () => {
    const d = JSON.parse(serializeSceneFile(woven));
    const renamed = (id: string) => `stick-${100 + Number(id.slice(6))}`;
    for (const stick of d.scene.sticks) stick.id = renamed(stick.id);
    for (const c of d.scene.crossings)
      Object.assign(c, { a: renamed(c.a), b: renamed(c.b), over: renamed(c.over) });
    expect(parseSceneFile(JSON.stringify(d))).toEqual({ ok: true, configuration: woven });
  });

  it('refuses crossings that are malformed, unknown, or more than the sticks can make', () => {
    const withCrossings = (crossings: unknown) => {
      const d = JSON.parse(serializeSceneFile(woven));
      d.scene.crossings = crossings;
      return d;
    };
    expect(errorsFor(withCrossings({}))).toEqual(['The builder scene’s crossings must be a list.']);
    // Absent reads as none: a woven scene without them is a plain one.
    const plain = parseSceneFile(JSON.stringify(withCrossings(undefined)));
    expect(plain.ok && plain.configuration.description.crossings).toBeUndefined();
    expect(errorsFor(withCrossings([{ a: 'stick-1', b: 3, over: 'stick-1' }]))).toEqual([
      'Crossing 1: a, b and over must be stick ids like stick-1.',
    ]);
    expect(errorsFor(withCrossings(['x']))).toEqual(['Crossing 1 is not a crossing.']);
    expect(errorsFor(withCrossings([{ a: 'stick-1', b: 'stick-9', over: 'stick-1' }]))[0]).toMatch(
      /not in the scene/,
    );
    expect(errorsFor(withCrossings(new Array(16).fill(woven.description.crossings![0])))).toEqual([
      'The builder scene lists more crossings (16) than its sticks can make.',
    ]);
  });
});

describe('parseSceneFile rejects bad input without throwing', () => {
  it('rejects text that is not JSON, too large, or not a configuration', () => {
    expect(parseSceneFile('{ nope')).toEqual({
      ok: false,
      errors: ['The configuration is not valid JSON.'],
    });
    const big = parseSceneFile(' '.repeat(MAX_SCENE_FILE_CHARS + 1));
    expect(big.ok).toBe(false);
    if (!big.ok) expect(big.errors[0]).toMatch(/too large/);
    for (const other of ['null', '42', '[]', '"text"', '{}', '{"format":"other"}']) {
      expect(parseSceneFile(other)).toEqual({
        ok: false,
        errors: ['This is not a StickPhysics configuration file.'],
      });
    }
  });

  it('rejects a missing, malformed or newer version', () => {
    for (const version of [undefined, 0, 1.5, '1', -1]) {
      expect(errorsFor({ ...doc(), version })).toEqual([
        'The configuration has no valid version number.',
      ]);
    }
    expect(errorsFor({ ...doc(), version: SCENE_FILE_VERSION + 1 })[0]).toMatch(
      /newer version of StickPhysics/,
    );
  });

  it('rejects an unknown scene preset, surface or out-of-range gravity', () => {
    expect(errorsFor({ ...doc(), preset: 'moon' })).toEqual([
      'Scene must be one of drop, three-point-bend, basket-weave, arrowhead, x-wing, four-stick, builder, block-tower (got "moon").',
    ]);
    expect(errorsFor({ ...doc(), settings: { surface: 'ice', gravity: 9.81 } })).toEqual([
      'Surface must be one of table, wood-floor, carpet (got "ice").',
    ]);
    for (const gravity of [-1, 101, '9.81', null]) {
      expect(errorsFor({ ...doc(), settings: { surface: 'table', gravity } })[0]).toMatch(
        /^Gravity must be between 0 and 100 m\/s²/,
      );
    }
    expect(errorsFor({ ...doc(), settings: undefined })).toEqual(['Settings are missing.']);
  });

  it('applies the #41 limits to the Stick panel stick', () => {
    const d = doc();
    d.stick.lengthMm = 1000;
    expect(errorsFor(d)).toEqual([
      'Stick panel stick: lengthMm must be between 40 and 300 mm (got 1000).',
    ]);
    d.stick = { ...doc().stick, thicknessMm: 5, widthMm: 30, youngsModulusGPa: 30, lengthMm: 40 };
    expect(errorsFor(d)[0]).toMatch(/^Stick panel stick: thicknessMm must be at most .* too stiff/);
    d.stick = { ...doc().stick, densityKgPerM3: 'heavy' };
    expect(errorsFor(d)).toEqual([
      'Stick panel stick: densityKgPerM3 must be a number (got "heavy").',
    ]);
    d.stick = { ...doc().stick, name: 'x'.repeat(41) };
    expect(errorsFor(d)[0]).toMatch(/name must be text of 1 to 40 characters/);
  });

  it('applies the #41 limits and the builder limits to every builder stick', () => {
    const d = doc();
    d.scene.sticks[1].definition.restitution = 1;
    expect(errorsFor(d)).toEqual(['Stick 2: restitution must be between 0 and 0.9 (got 1).']);
    const tooHigh = doc();
    tooHigh.scene.sticks[0].pose.height = 500;
    expect(errorsFor(tooHigh)).toEqual(['Stick 1: height must be at most 100 cm.']);
    const duplicate = doc();
    duplicate.scene.sticks[1].id = 'stick-1';
    expect(errorsFor(duplicate)).toEqual(['Duplicate stick id Stick 1.']);
    const badId = doc();
    badId.scene.sticks[0].id = '<img>';
    expect(errorsFor(badId)).toEqual(['Builder stick 1: id must look like stick-1 (got "<img>").']);
    const badHeld = doc();
    badHeld.scene.sticks[0].held = 'yes';
    expect(errorsFor(badHeld)).toEqual(['Stick 1: held must be true or false.']);
    const badPose = doc();
    badPose.scene.sticks[0].pose = { ...badPose.scene.sticks[0].pose, yaw: null };
    expect(errorsFor(badPose)).toEqual(['Stick 1: pose yaw must be a number (got null).']);
  });

  it('refuses more sticks than the builder holds before reading them', () => {
    const d = doc();
    d.scene.sticks = Array.from({ length: MAX_SCENE_STICKS + 1 }, () => 'not a stick');
    expect(errorsFor(d)).toEqual([
      `The builder scene may hold at most ${MAX_SCENE_STICKS} sticks (got ${MAX_SCENE_STICKS + 1}).`,
    ]);
    expect(errorsFor({ ...doc(), scene: { sticks: 'none' } })).toEqual([
      'The builder scene is missing its list of sticks.',
    ]);
  });

  it('reports every problem but lists at most a few', () => {
    const d = doc();
    d.preset = 'x';
    d.settings = { surface: 'x', gravity: -1 };
    d.stick.lengthMm = 1;
    d.scene.sticks[0].held = 1;
    d.scene.sticks[1].held = 1;
    const errors = errorsFor(d);
    expect(errors).toHaveLength(MAX_REPORTED_ERRORS + 1);
    expect(errors.at(-1)).toBe('…and 1 more problems.');
  });

  it('never throws, whatever the input', () => {
    // Every value of every field replaced by awkward values, one at a time.
    const awkward = [null, true, 0, -0, 1e308, '', 'x', [], {}, [1, 2], { a: 1 }];
    const paths: string[][] = [];
    const walk = (value: unknown, path: string[]) => {
      paths.push(path);
      if (value && typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) walk(v, [...path, k]);
      }
    };
    walk(doc(), []);
    for (const path of paths) {
      for (const replacement of awkward) {
        const d = doc();
        if (path.length === 0) {
          expect(() => parseSceneFile(JSON.stringify(replacement))).not.toThrow();
          continue;
        }
        let target = d;
        for (const key of path.slice(0, -1)) target = target[key];
        target[path.at(-1)!] = replacement;
        const result = parseSceneFile(JSON.stringify(d));
        expect(typeof result.ok).toBe('boolean');
      }
    }
    expect(parseSceneFile(undefined as unknown as string).ok).toBe(false);
  });
});

describe('version 4: press point layouts (#35)', () => {
  const layout = [
    { name: 'Left support', x: -4.5, side: 'below', depth: 0 },
    { name: 'Right support', x: 5, side: 'below', depth: 0 },
    { name: 'Press', x: 1.5, side: 'above', depth: 0.35 },
  ] as const;
  const bend: SceneConfiguration = {
    ...configuration,
    preset: 'three-point-bend',
    stick: standard,
    pressLayout: layout,
  };

  it('round-trips a layout, to 0.1 µm, frozen; null for the default', () => {
    const noisy = { ...bend, pressLayout: layout.map((p) => ({ ...p, x: p.x + 1e-9 })) };
    const text = serializeSceneFile(noisy);
    expect(JSON.parse(text).pressLayout).toEqual(layout);
    const result = parseSceneFile(text);
    expect(result).toEqual({ ok: true, configuration: bend });
    expect(result.ok && Object.isFrozen(result.configuration.pressLayout![0])).toBe(true);
    expect(JSON.parse(serializeSceneFile(configuration)).pressLayout).toBeNull();
  });

  it('round-trips an edited default layout for every preset and the stick limits’ extremes', () => {
    const L = STICK_LIMITS.lengthMm;
    const sticks = [
      ...Object.values(STICK_PRESETS),
      mergeStickDefinition({ lengthMm: L.max, thicknessMm: STICK_LIMITS.thicknessMm.min }),
      mergeStickDefinition({ lengthMm: L.min }),
      ...[100, 115, 120, 137].map((lengthMm) => mergeStickDefinition({ lengthMm })),
    ];
    for (const stick of sticks) {
      // The supports stay at the edge of their reach; the press moves 1 mm and a bit less deep.
      const [left, right, centre] = defaultPressLayout(stick);
      const edited = [
        left!,
        right!,
        { ...centre!, x: 0.1, depth: roundPressCm(centre!.depth * 0.9) },
      ];
      expect(pressLayoutErrors(edited, stick), stick.name).toEqual([]);
      const c: SceneConfiguration = { ...bend, stick, pressLayout: edited };
      expect(parseSceneFile(serializeSceneFile(c)), `${stick.lengthMm} mm`).toEqual({
        ok: true,
        configuration: c,
      });
    }
  });

  it('loads a version 3 file with the default layout', () => {
    const v3: Record<string, any> = { ...doc(), version: 3 };
    delete v3.pressLayout;
    const result = parseSceneFile(JSON.stringify(v3));
    expect(result.ok && result.configuration.pressLayout).toBeUndefined();
    expect(result).toEqual({ ok: true, configuration });
  });

  it('refuses a layout that cannot bend the file’s stick, or that is malformed', () => {
    const asV4 = (pressLayout: unknown, stick = JSON.parse(serializeSceneFile(bend)).stick) => ({
      ...doc(),
      stick,
      pressLayout,
    });
    expect(errorsFor(asV4(layout.slice(1)))).toEqual([
      'Press points: A layout needs 3 to 9 press points (it has 2).',
      'Press points: Press presses, so it needs a point below the stick on each side of it (or set its depth to 0).',
    ]);
    // Fits the standard stick, not a mini one (its supports reach only ±28.5 mm).
    const mini = JSON.parse(serializeSceneFile({ ...bend, stick: STICK_PRESETS.mini })).stick;
    expect(errorsFor(asV4(layout, mini))[0]).toMatch(
      /^Press points: Left support is too near the end/,
    );
    expect(errorsFor(asV4('lots'))).toEqual(['Press points must be a list or null (got "lots").']);
    expect(errorsFor(asV4([{ ...layout[0], side: 'left' }, layout[1], layout[2]]))[0]).toMatch(
      /^Press point 1 must have a name/,
    );
    expect(
      errorsFor(asV4([{ ...layout[0], name: 'x'.repeat(41) }, layout[1], layout[2]]))[0],
    ).toMatch(/^Press point 1 must have a name/);
    // A huge list is refused before reading it.
    expect(errorsFor(asV4(new Array(1000).fill(layout[0])))).toEqual([
      'A layout has at most 9 press points (got 1000).',
    ]);
  });
});
