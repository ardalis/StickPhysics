import { describe, expect, it } from 'vitest';
import { DEFAULT_STICK } from '../sim/stick-definition';
import type { SceneLoadOptions } from '../sim/scene-load';
import { EMPTY_SCENE, addStick } from '../sim/scene-description';
import { RecoveryPlanner, TRIAL_SECONDS } from './recovery';

const options = (preset: NonNullable<SceneLoadOptions['preset']>, sticks = 0): SceneLoadOptions => {
  let description = EMPTY_SCENE;
  for (let i = 0; i < sticks; i++) description = addStick(description, DEFAULT_STICK).scene;
  return {
    preset,
    stick: DEFAULT_STICK,
    surface: 'table',
    gravitySI: 9.81,
    description,
    pressLayout: undefined,
  };
};

/** Just built, and long after. */
const FRESH = 0.5;
const LATER = TRIAL_SECONDS + 60;

describe('RecoveryPlanner', () => {
  it('with nothing built yet, restarts with the default scene', () => {
    const planner = new RecoveryPlanner();
    planner.failed(undefined, undefined, 0);
    expect(planner.restart()).toEqual({ kind: 'default' });
  });

  it('rebuilds the last scene that built, as it was built', () => {
    const planner = new RecoveryPlanner();
    const bend = options('three-point-bend');
    planner.sceneBuilt(1, bend, false);
    planner.failed(1, undefined, FRESH);
    expect(planner.restart()).toEqual({ kind: 'rebuild', options: bend });
  });

  it('takes back a builder edit whose scene failed while it settled', () => {
    const planner = new RecoveryPlanner();
    const one = options('builder', 1);
    planner.sceneBuilt(1, one, true);
    planner.sceneBuilt(2, options('builder', 2), true);
    planner.failed(2, 'settling', LATER);
    expect(planner.restart()).toEqual({ kind: 'takeBackEdit', options: one });
  });

  it('takes back a builder edit whose unsettled scene failed just after it built', () => {
    const planner = new RecoveryPlanner();
    const one = options('builder', 1);
    planner.sceneBuilt(1, one, true);
    planner.sceneBuilt(2, options('builder', 2), true);
    planner.failed(2, 'building', FRESH);
    expect(planner.restart()).toEqual({ kind: 'takeBackEdit', options: one });
  });

  it('keeps an unsettled builder edit that ran for a while: the failure came later', () => {
    const planner = new RecoveryPlanner();
    const two = options('builder', 2);
    planner.sceneBuilt(1, options('builder', 1), true);
    planner.sceneBuilt(2, two, true);
    planner.failed(2, 'building', LATER);
    expect(planner.restart()).toEqual({ kind: 'rebuild', options: two });
  });

  it('keeps a builder edit that had settled', () => {
    const planner = new RecoveryPlanner();
    const built = options('builder', 1);
    planner.sceneBuilt(2, built, true);
    planner.failed(2, 'settled', FRESH);
    expect(planner.restart()).toEqual({ kind: 'rebuild', options: built });
  });

  it('keeps a builder scene that was not built from an edit (a preset choice, a file)', () => {
    const planner = new RecoveryPlanner();
    const built = options('builder', 3);
    planner.sceneBuilt(3, built, false);
    planner.failed(3, 'settling', FRESH);
    expect(planner.restart()).toEqual({ kind: 'rebuild', options: built });
  });

  it('takes the first builder edit back to an empty builder when no builder scene came before', () => {
    const planner = new RecoveryPlanner();
    planner.sceneBuilt(1, options('drop'), false);
    planner.sceneBuilt(2, options('builder', 1), true);
    planner.failed(2, 'building', FRESH);
    const plan = planner.restart();
    expect(plan.kind).toBe('takeBackEdit');
    expect(plan.kind !== 'default' && plan.options.description).toEqual(EMPTY_SCENE);
  });

  it('rebuilds the scene that built when an edit was still on its way (it never built)', () => {
    const planner = new RecoveryPlanner();
    const one = options('builder', 1);
    planner.sceneBuilt(1, one, true);
    // An edit's load is in flight (not built) when the worker fails: the built scene is rebuilt.
    planner.failed(undefined, 'settled', LATER);
    expect(planner.restart()).toEqual({ kind: 'rebuild', options: one });
  });

  it('falls back to the default scene when the restart fails again soon after', () => {
    const planner = new RecoveryPlanner();
    planner.sceneBuilt(1, options('basket-weave'), false);
    planner.failed(1, undefined, LATER);
    expect(planner.restart().kind).toBe('rebuild');
    planner.sceneBuilt(1, options('basket-weave'), false); // a new worker: ids start again
    planner.failed(1, undefined, FRESH);
    expect(planner.restart()).toEqual({ kind: 'default' });
  });

  it('rebuilds a restarted scene that failed long after it ran again', () => {
    const planner = new RecoveryPlanner();
    const weave = options('basket-weave');
    planner.sceneBuilt(1, weave, false);
    planner.failed(1, undefined, LATER);
    planner.restart();
    planner.sceneBuilt(1, weave, false);
    planner.failed(1, undefined, LATER);
    expect(planner.restart()).toEqual({ kind: 'rebuild', options: weave });
  });

  it('falls back to the default scene when the restart fails before its scene built', () => {
    const planner = new RecoveryPlanner();
    planner.sceneBuilt(1, options('drop'), false);
    planner.failed(1, undefined, LATER);
    planner.restart();
    planner.failed(undefined, undefined, 0);
    expect(planner.restart()).toEqual({ kind: 'default' });
  });

  it('does not take the same edit back twice: a restart is not an edit on trial', () => {
    const planner = new RecoveryPlanner();
    planner.sceneBuilt(1, options('builder', 1), true);
    planner.sceneBuilt(2, options('builder', 2), true);
    planner.failed(2, 'building', FRESH);
    expect(planner.restart().kind).toBe('takeBackEdit');
    // The restart's own scene fails too: the default scene, not another take-back.
    planner.sceneBuilt(1, options('builder', 1), false);
    planner.failed(1, 'building', FRESH);
    expect(planner.restart()).toEqual({ kind: 'default' });
  });

  it('forgets the restart once another scene built', () => {
    const planner = new RecoveryPlanner();
    planner.sceneBuilt(1, options('drop'), false);
    planner.failed(1, undefined, LATER);
    planner.restart();
    planner.sceneBuilt(1, options('drop'), false); // the restart's scene
    const weave = options('basket-weave');
    planner.sceneBuilt(2, weave, false); // the user chose another scene
    planner.failed(2, undefined, FRESH);
    expect(planner.restart()).toEqual({ kind: 'rebuild', options: weave });
  });
});
