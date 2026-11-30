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
  removeStick,
  sceneDescriptionErrors,
  updateStick,
  type SceneDescription,
} from '../sim/scene-description';
import { History } from '../sim/scene-history';
import { SceneSettler } from '../sim/scene-settler';
import type { SimController } from '../sim/sim-controller';
import type { StickDefinition } from '../sim/stick-definition';
import type { BuilderTestHook } from '../test-hook';
import { posePatch } from './builder-format';
import { bindBuilderPanel, stickLabel } from './builder-panel';
import { acceptsShortcut } from './sim-controls';

/** What the builder needs from a stick view (`render/scene.ts`'s `StickViewHandle`). */
export interface BuilderStickView {
  setColor(color: number): void;
}

export interface BuilderOptions {
  /** Rebuild the builder scene from {@link BuilderHandle.description} (and re-attach it). */
  rebuild(): void;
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

  const addDefinition = () => attached?.scene.stickDefinition ?? options.definition();

  const run = (action: () => void) => {
    try {
      action();
    } catch (error) {
      options.onError(error);
    }
  };

  /** Validates, records and rebuilds. Returns whether the edit was applied. */
  const commit = (next: SceneDescription, message: string, coalesceKey?: string): boolean => {
    const errors = sceneDescriptionErrors(next);
    if (errors.length > 0) {
      status = `Not applied: ${errors[0]}.`;
      render();
      return false;
    }
    history.push(next, coalesceKey);
    status = message;
    options.rebuild();
    render();
    return true;
  };

  const restore = (value: SceneDescription | undefined, message: string) => {
    if (!value) return;
    if (!value.sticks.some((s) => s.id === selectedId)) selectedId = value.sticks.at(-1)?.id;
    status = message;
    options.rebuild();
    render();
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
        const next = updateStick(history.present, id, { pose: posePatch(stick, field, display) });
        // No status message: the field shows the value, and typing would flood a screen reader.
        commit(next, '', `${id}:${field}`);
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
    onUndo: () => run(() => restore(history.undo(), 'Undone.')),
    onRedo: () => run(() => restore(history.redo(), 'Redone.')),
    onSettle: () => run(settle),
    onBackToBuilding: () =>
      run(() => {
        status = 'Back to building: sticks are where you placed them.';
        options.rebuild();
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
    if (!attached || !attached.settler.startSettle()) return;
    if (!attached.controller.playing) attached.controller.play();
    status = 'Settling: every stick is released under extra damping.';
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
    });
  }

  document.addEventListener('keydown', (event) => {
    if (!active || !enabled || !attached || event.defaultPrevented || event.altKey) return;
    if (!acceptsShortcut(event.target, event.key)) return;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (mod && key === 'z') {
      event.preventDefault();
      if (event.shiftKey) run(() => restore(history.redo(), 'Redone.'));
      else run(() => restore(history.undo(), 'Undone.'));
    } else if (mod && key === 'y' && !event.metaKey) {
      event.preventDefault();
      run(() => restore(history.redo(), 'Redone.'));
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
        const settler = new SceneSettler(
          next.scene.world,
          next.scene.sticks.map((s) => s.stick),
        );
        const unbind = settler.bind(next.controller);
        attached = { ...next, settler, unbind };
        enabled = true;
      }
      paintSelection();
      render();
    },
    select: (id) => select(id),
    update() {
      if (!attached) return;
      const { settler, controller } = attached;
      try {
        if (settler.update()) {
          controller.saveState();
          status = 'Settled. Reset simulation returns to this settled state.';
          options.playbackChanged();
        }
      } catch (error) {
        options.onError(error);
        return;
      }
      if (settler.phase === 'settling') panel.showProgress(settler.progress);
      // A reset can also change the phase (it restores the saved or the initial state).
      if (settler.phase !== shownPhase) render();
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
