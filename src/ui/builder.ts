/**
 * The stick bomb builder (#12, story #3): owns the scene description and its undo history,
 * drives the Build panel, and runs Settle on the simulation `main.ts` builds from the
 * description.
 *
 * Every edit makes a new description and asks `main.ts` to rebuild the builder scene from it (a
 * fresh world, controller and views), so Reset always fits what was built. Settle releases the
 * built sticks in place (`SceneSettler`); when it ends, the settled state is saved, so Reset
 * returns to the settled structure.
 *
 * Keyboard: Delete removes the selected stick; Ctrl/⌘ + Z undoes, Ctrl/⌘ + Shift + Z or
 * Ctrl + Y redoes. They are not single-character shortcuts (WCAG 2.1.4), and they are left to
 * text fields when one has focus.
 */
import type { DemoScene } from '../sim/demo-scene';
import {
  EMPTY_SCENE,
  addStick,
  duplicateStick,
  isWoven,
  removeStick,
  sceneDescriptionErrors,
  updateStick,
  type SceneDescription,
} from '../sim/scene-description';
import {
  findCrossing,
  flipCrossing,
  planDirection,
  sceneCrossingPairs,
  syncCrossings,
  unweaveScene,
  weaveScene,
} from '../sim/scene-crossings';
import { History } from '../sim/scene-history';
import { SceneSettler } from '../sim/scene-settler';
import type { SimController } from '../sim/sim-controller';
import type { StickDefinition } from '../sim/stick-definition';
import type { BuilderTestHook } from '../test-hook';
import { addBendPointPatch, bendPatch, posePatch, removeBendPointPatch } from './builder-format';
import { bindBuilderPanel, stickLabel, type CrossingView } from './builder-panel';
import { acceptsShortcut } from './sim-controls';

/** What the builder needs from a stick view (`render/scene.ts`'s `StickViewHandle`). */
export interface BuilderStickView {
  setColor(color: number): void;
}

/**
 * Field edits (typing, held arrow keys) rebuild the world at most this often, s: each rebuild
 * makes a new Jolt world and new meshes for every stick.
 */
const FIELD_REBUILD_INTERVAL = 0.1;

const RESET_MESSAGES = Object.freeze({
  building: 'Reset to the start: the sticks are held where you placed them.',
  settling: 'Reset to a state saved while settling.',
  settled: 'Reset to the settled state.',
});

export interface BuilderOptions {
  /**
   * Rebuild the builder scene from {@link BuilderHandle.description} (and re-attach it).
   * Returns an error message if it could not be built (the old scene keeps running).
   */
  rebuild(): string | undefined;
  /** Whether the user has keyboard shortcuts on (#11's toggle); the builder's follow it. */
  shortcutsEnabled(): boolean;
  /** The play state or saved state changed (Settle plays, and saves when done). */
  playbackChanged(): void;
  onError(error: unknown): void;
  /**
   * The Stick panel's applied stick (#24), which "Add stick" uses. The attached scene's stick
   * (`DemoScene.stickDefinition`) takes precedence: it is the one just applied, even while the
   * panel is still applying it.
   */
  definition(): StickDefinition;
  readonly colors: { readonly stick: number; readonly selected: number };
}

export interface BuilderAttachment {
  readonly scene: DemoScene;
  readonly controller: SimController;
  /** Stick views by stick name (= description id). */
  readonly views: ReadonlyMap<string, BuilderStickView>;
}

export interface BuilderHandle {
  readonly description: SceneDescription;
  /** Shows the panel (builder scene) or hides it (other scenes). */
  setActive(active: boolean): void;
  /** Hands over the builder scene just built from {@link description}, or none. */
  attach(attachment: BuilderAttachment | undefined): void;
  /** Selects a stick, e.g. one clicked in the 3D view. */
  select(id: string): void;
  /**
   * Makes `description` (already validated) the present, as one undo step unless it is the
   * present already, without rebuilding: a loaded configuration (#16) rebuilds once for
   * everything it loads. Returns a function that takes the load back again, for when that
   * rebuild fails (the redo steps the load cleared stay cleared).
   */
  load(description: SceneDescription): () => void;
  /** Call once per frame after stepping: advances Settle. */
  update(): void;
  disable(): void;
  readonly hook: BuilderTestHook;
}

export function createBuilder(options: BuilderOptions): BuilderHandle {
  const history = new History<SceneDescription>(EMPTY_SCENE);
  let selectedId: string | undefined;
  let active = false;
  let enabled = false;
  let status = '';
  let attached: (BuilderAttachment & { settler: SceneSettler; unbind: () => void }) | undefined;
  let shownPhase = attached?.settler.phase;
  /** A field edit waits for its rebuild (see {@link FIELD_REBUILD_INTERVAL}). */
  let rebuildPending = false;
  let lastRebuildAt = -Infinity;

  const addDefinition = () => attached?.scene.stickDefinition ?? options.definition();

  const run = (action: () => void) => {
    try {
      action();
    } catch (error) {
      options.onError(error);
    }
  };

  /** Replaces "stick-3" with "Stick 3" in a validation message. */
  const readable = (message: string) => message.replace(/(?<![\w-])stick-(\d+)/g, 'Stick $1');

  /**
   * Rebuilds the world from the present description now. If that fails, the present is
   * discarded (`revert`), so the panel never shows sticks the world does not have.
   */
  const rebuildNow = (revert: () => void): boolean => {
    rebuildPending = false;
    lastRebuildAt = performance.now() / 1000;
    const error = options.rebuild();
    if (error === undefined) return true;
    revert();
    if (!history.present.sticks.some((s) => s.id === selectedId)) {
      selectedId = history.present.sticks.at(-1)?.id;
    }
    // The running world may be from part-way through a run of field edits: build the restored
    // description again (best effort; it was built before).
    options.rebuild();
    status = `Not applied: ${readable(error)}`;
    render();
    return false;
  };

  /**
   * Validates and records `next`, then rebuilds: at once for a discrete action, or within
   * {@link FIELD_REBUILD_INTERVAL} for a field edit (one with a coalesce key). In a woven scene
   * the crossings are first brought in step with the sticks (#78): an edit that makes sticks
   * cross lists the new crossings, over and under alternating, and one that parts them drops
   * theirs.
   */
  const commit = (edited: SceneDescription, message: string, coalesceKey?: string): void => {
    const next = syncCrossings(edited);
    if (coalesceKey === undefined) message = withCrossingNews(edited, next, message);
    const errors = sceneDescriptionErrors(next);
    if (errors.length > 0) {
      status = `Not applied: ${readable(errors[0]!)}.`;
      render();
      return;
    }
    history.push(next, coalesceKey);
    status = message;
    if (coalesceKey === undefined) {
      if (!rebuildNow(() => history.discard())) return;
    } else {
      rebuildPending = true;
    }
    render();
  };

  /** Shows an undone or redone description; `back` returns to where it was if building fails. */
  const restore = (value: SceneDescription | undefined, message: string, back: () => void) => {
    if (!value) return;
    if (!value.sticks.some((s) => s.id === selectedId)) selectedId = value.sticks.at(-1)?.id;
    status = message;
    if (!rebuildNow(back)) return;
    render();
  };
  const undo = () => restore(history.undo(), 'Undone.', () => history.redo());
  const redo = () => restore(history.redo(), 'Redone.', () => history.undo());

  /**
   * In a woven scene (#14) the weave sets each stick's height, tilt and bend: says so and returns
   * true (the edit is not applied). False in a plain scene.
   */
  const refuseInWeave = (): boolean => {
    if (!isWoven(history.present)) return false;
    status = 'In a woven bomb the weave sets each stick’s height, tilt and bend.';
    render();
    return true;
  };

  /** `message`, plus what syncing the crossings did, if anything. */
  const withCrossingNews = (
    edited: SceneDescription,
    next: SceneDescription,
    message: string,
  ): string => {
    if (next === edited) return message;
    const before = history.present.crossings?.length ?? 0;
    const after = next.crossings?.length ?? 0;
    if (after === 0) return `${message} No sticks cross now, so the scene is no longer woven.`;
    if (after > before) {
      const n = after - before;
      return `${message} ${n} new crossing${n === 1 ? '' : 's'}, over and under alternating.`;
    }
    return message;
  };

  /** The crossings for the panel: each listed one, with where it is in plan view. */
  const crossingViews = (scene: SceneDescription): CrossingView[] => {
    if (!isWoven(scene)) return [];
    const sticks = new Map(scene.sticks.map((s) => [s.id, s]));
    return sceneCrossingPairs(scene).flatMap((pair) => {
      const listed = findCrossing(scene, pair.a, pair.b);
      const a = sticks.get(pair.a)!;
      if (!listed) return [];
      const d = planDirection(a.pose.yaw);
      return [{ ...listed, x: a.pose.x + pair.sA * d.x, z: a.pose.z + pair.sA * d.z }];
    });
  };

  const panel = bindBuilderPanel({
    onAdd: () =>
      run(() => {
        const { scene, id } = addStick(history.present, addDefinition());
        selectedId = id;
        commit(scene, `Added ${stickLabel(id)}.`);
      }),
    onSelect: (id) => select(id),
    onEdit: (id, field, display) =>
      run(() => {
        const stick = history.present.sticks.find((s) => s.id === id);
        if (!stick) return;
        if ((field === 'lift' || field === 'tilt') && refuseInWeave()) return;
        const next = updateStick(history.present, id, { pose: posePatch(stick, field, display) });
        // No status message: the field shows the value, and typing would flood a screen reader.
        commit(next, '', `${id}:${field}`);
      }),
    onBendEdit: (id, index, field, display) =>
      run(() => {
        const stick = history.present.sticks.find((s) => s.id === id);
        if (!stick?.pose.bend?.[index] || refuseInWeave()) return;
        const next = updateStick(history.present, id, {
          pose: bendPatch(stick, index, field, display),
        });
        commit(next, '', `${id}:bend-${index}-${field}`);
      }),
    onBendAdd: (id) =>
      run(() => {
        if (refuseInWeave()) return;
        const stick = history.present.sticks.find((s) => s.id === id);
        const patch = stick && addBendPointPatch(stick);
        if (!patch) return;
        const count = patch.bend?.length ?? 0;
        commit(
          updateStick(history.present, id, { pose: patch }),
          `Added bend point ${count} to ${stickLabel(id)}.`,
        );
      }),
    onBendRemove: (id, index) =>
      run(() => {
        const stick = history.present.sticks.find((s) => s.id === id);
        if (!stick?.pose.bend?.[index]) return;
        commit(
          updateStick(history.present, id, { pose: removeBendPointPatch(stick, index) }),
          `Removed bend point ${index + 1} from ${stickLabel(id)}.`,
        );
      }),
    onHeld: (id, held) =>
      run(() => {
        commit(
          updateStick(history.present, id, { held }),
          held ? `${stickLabel(id)} is held in place.` : `${stickLabel(id)} is released.`,
        );
      }),
    onDuplicate: (id) =>
      run(() => {
        const { scene, id: copy } = duplicateStick(history.present, id);
        selectedId = copy;
        commit(scene, `Duplicated ${stickLabel(id)} as ${stickLabel(copy)}.`);
      }),
    onDelete: (id) => run(() => deleteStick(id)),
    onFlip: (a, b) =>
      run(() => {
        const next = flipCrossing(history.present, a, b);
        const over = findCrossing(next, a, b)!.over;
        const under = over === a ? b : a;
        commit(next, `${stickLabel(over)} now goes over ${stickLabel(under)}.`);
      }),
    onWeave: (woven) =>
      run(() => {
        if (woven === isWoven(history.present)) return;
        if (!woven) {
          commit(
            unweaveScene(history.present),
            'Not woven: each stick’s lift and tilt place it again.',
          );
          return;
        }
        const next = weaveScene(history.present);
        if (!isWoven(next)) {
          status = 'No sticks cross yet: turn one across another to weave them.';
          render();
          return;
        }
        const n = next.crossings!.length;
        commit(next, `Woven: ${n} crossing${n === 1 ? '' : 's'}, over and under alternating.`);
      }),
    onFieldDone: () => history.breakCoalescing(),
    onUndo: () => run(undo),
    onRedo: () => run(redo),
    onSettle: () => run(settle),
    onBackToBuilding: () =>
      run(() => {
        status = 'Back to building: sticks are where you placed them.';
        rebuildNow(() => undefined);
        render();
      }),
  });

  function deleteStick(id: string): void {
    const sticks = history.present.sticks;
    const index = sticks.findIndex((s) => s.id === id);
    if (index < 0) return;
    const next = removeStick(history.present, id);
    selectedId = next.sticks[Math.min(index, next.sticks.length - 1)]?.id;
    commit(next, `Deleted ${stickLabel(id)}.`);
  }

  function settle(): void {
    // A field edit still waiting for its rebuild must be built before it settles.
    if (rebuildPending && !rebuildNow(() => history.discard())) return;
    if (!attached || !attached.settler.startSettle()) return;
    if (!attached.controller.playing) attached.controller.play();
    status = attached.scene.builderWeave
      ? 'Settling: the weave is loaded and every stick released under extra damping.'
      : 'Settling: every stick is released under extra damping.';
    options.playbackChanged();
    render();
  }

  function select(id: string): void {
    if (!history.present.sticks.some((s) => s.id === id) || id === selectedId) return;
    selectedId = id;
    history.breakCoalescing();
    paintSelection();
    render();
  }

  function paintSelection(): void {
    for (const [id, view] of attached?.views ?? []) {
      view.setColor(id === selectedId ? options.colors.selected : options.colors.stick);
    }
  }

  function render(): void {
    shownPhase = attached?.settler.phase;
    panel.render({
      sticks: history.present.sticks,
      selectedId,
      phase: attached?.settler.phase ?? 'building',
      canUndo: history.canUndo,
      canRedo: history.canRedo,
      status,
      enabled: enabled && active,
      addName: addDefinition().name,
      woven: isWoven(history.present),
      crossings: crossingViews(history.present),
    });
  }

  document.addEventListener('keydown', (event) => {
    if (!active || !enabled || !attached || !options.shortcutsEnabled()) return;
    if (event.defaultPrevented || event.altKey || event.repeat) return;
    if (!acceptsShortcut(event.target, event.key)) return;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (mod && key === 'z') {
      event.preventDefault();
      run(event.shiftKey ? redo : undo);
    } else if (mod && key === 'y' && !event.metaKey) {
      event.preventDefault();
      run(redo);
    } else if (!mod && !event.shiftKey && event.key === 'Delete' && selectedId) {
      event.preventDefault();
      const id = selectedId;
      run(() => deleteStick(id));
    }
  });

  const handle: BuilderHandle = {
    get description() {
      return history.present;
    },
    setActive(value) {
      active = value;
      panel.show(value);
      render();
    },
    attach(next) {
      attached?.unbind();
      attached = undefined;
      if (next) {
        // A woven scene (#14) is loaded by Settle, and settles for longer.
        const settler = new SceneSettler(
          next.scene.world,
          next.scene.sticks.map((s) => s.stick),
          undefined,
          next.scene.builderWeave,
        );
        const unbind = settler.bind(next.controller);
        attached = { ...next, settler, unbind };
        enabled = true;
      }
      paintSelection();
      render();
    },
    select: (id) => select(id),
    load(description) {
      const before = { selectedId, status, rebuildPending };
      // The rebuild that follows builds the loaded description, so a pending edit's is not due.
      rebuildPending = false;
      const changed = JSON.stringify(description) !== JSON.stringify(history.present);
      if (changed) history.push(description);
      if (!description.sticks.some((s) => s.id === selectedId)) {
        selectedId = description.sticks.at(-1)?.id;
      }
      // The Save and share section reports the load; one status message is enough.
      status = '';
      render();
      return () => {
        if (changed) history.discard();
        ({ selectedId, status, rebuildPending } = before);
        render();
      };
    },
    update() {
      if (rebuildPending && performance.now() / 1000 - lastRebuildAt >= FIELD_REBUILD_INTERVAL) {
        run(() => {
          if (rebuildNow(() => history.discard())) render();
        });
      }
      if (!attached) return;
      const { settler, controller } = attached;
      try {
        if (settler.update()) {
          controller.saveState();
          status = 'Settled. Reset simulation returns to this settled state.';
          options.playbackChanged();
          render();
        }
      } catch (error) {
        options.onError(error);
        return;
      }
      if (settler.phase === 'settling') panel.showProgress(settler.progress);
      // Otherwise only a Reset changes the phase (it restores the saved or the initial state).
      if (settler.phase !== shownPhase) {
        status = RESET_MESSAGES[settler.phase];
        render();
      }
    },
    disable() {
      enabled = false;
      render();
    },
    hook: {
      get phase() {
        return attached?.settler.phase ?? 'building';
      },
      get settleProgress() {
        return attached?.settler.progress ?? 0;
      },
      get selectedId() {
        return selectedId;
      },
      get canUndo() {
        return history.canUndo;
      },
      get canRedo() {
        return history.canRedo;
      },
      get woven() {
        return isWoven(history.present);
      },
      get crossings() {
        return (history.present.crossings ?? []).map(({ a, b, over }) => ({ a, b, over }));
      },
      get sticks() {
        return history.present.sticks.map((s) => ({
          id: s.id,
          size: s.definition.name,
          held: s.held,
          pose: s.pose,
        }));
      },
    },
  };
  return handle;
}
