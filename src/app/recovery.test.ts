import { describe, expect, it } from 'vitest';
import { DEFAULT_STICK } from '../sim/stick-definition';
import type { SceneLoadOptions } from '../sim/scene-load';
import { EMPTY_SCENE } from '../sim/scene-description';
import { RecoveryPlanner } from './recovery';

const options = (preset: NonNullable<SceneLoadOptions['preset']>, tag = ''): SceneLoadOptions => ({
  preset,
  stick: { ...DEFAULT_STICK, name: `Standard${tag}` },
  surface: 'table',
  gravitySI: 9.81,
  description: EMPTY_SCENE,
  pressLayout: undefined,
});

describe('RecoveryPlanner', () => {
  it('with nothing built yet, restarts with the default scene', () => {
    const planner = new RecoveryPlanner();
    planner.failed(undefined, undefined);
    expect(planner.restart()).toEqual({ kind: 'default' });
  });

  it('rebuilds the last scene that built after it failed while running', () => {
    const planner = new RecoveryPlanner();
    const drop = options('drop');
    planner.sceneBuilt(1, drop, false);
    planner.failed(1, undefined);
    expect(planner.restart()).toEqual({ kind: 'rebuild', options: drop });
  });

  it('takes back a builder edit whose scene failed before it settled', () => {
    const planner = new RecoveryPlanner();
    const built = options('builder', ' edit');
    planner.sceneBuilt(1, options('builder'), false);
    planner.sceneBuilt(2, built, true);
    planner.failed(2, 'settling');
    expect(planner.restart()).toEqual({ kind: 'takeBackEdit', options: built });
  });

  it('keeps a builder edit that had settled: a later failure is not its fault', () => {
    const planner = new RecoveryPlanner();
    const built = options('builder');
    planner.sceneBuilt(2, built, true);
    planner.failed(2, 'settled');
    expect(planner.restart()).toEqual({ kind: 'rebuild', options: built });
  });

  it('keeps a builder scene that was not built from an edit (a preset choice, a file)', () => {
    const planner = new RecoveryPlanner();
    const built = options('builder');
    planner.sceneBuilt(3, built, false);
    planner.failed(3, 'settling');
    expect(planner.restart()).toEqual({ kind: 'rebuild', options: built });
  });

  it('falls back to the default scene when the restart fails again', () => {
    const planner = new RecoveryPlanner();
    planner.sceneBuilt(1, options('basket-weave'), false);
    planner.failed(1, undefined);
    expect(planner.restart().kind).toBe('rebuild');
    planner.sceneBuilt(2, options('basket-weave'), false);
    planner.failed(2, undefined);
    expect(planner.restart()).toEqual({ kind: 'default' });
  });

  it('falls back to the default scene when the restart fails before its scene built', () => {
    const planner = new RecoveryPlanner();
    planner.sceneBuilt(1, options('drop'), false);
    planner.failed(1, undefined);
    planner.restart();
    planner.failed(undefined, undefined);
    expect(planner.restart()).toEqual({ kind: 'default' });
  });

  it('does not take the same edit back twice: a restart is not an edit on trial', () => {
    const planner = new RecoveryPlanner();
    const edited = options('builder', ' edit');
    planner.sceneBuilt(2, edited, true);
    planner.failed(2, 'settling');
    expect(planner.restart().kind).toBe('takeBackEdit');
    // The restart's own scene fails too: default, not another take-back.
    planner.sceneBuilt(3, options('builder'), false);
    planner.failed(3, 'settling');
    expect(planner.restart()).toEqual({ kind: 'default' });
  });

  it('forgets the restart once another scene built', () => {
    const planner = new RecoveryPlanner();
    planner.sceneBuilt(1, options('drop'), false);
    planner.failed(1, undefined);
    planner.restart();
    planner.sceneBuilt(2, options('drop'), false); // the restart's scene
    const weave = options('basket-weave');
    planner.sceneBuilt(3, weave, false); // the user chose another scene
    planner.failed(3, undefined);
    expect(planner.restart()).toEqual({ kind: 'rebuild', options: weave });
  });
});
