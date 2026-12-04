/**
 * The stick bomb builder (#12, story #3): owns the scene description and its undo history,
 * drives the Build panel, and runs Settle on the simulation `main.ts` builds from the
 * description.
 *
 * Every edit makes a new description and asks `main.ts` to rebuild the builder scene from it (a
 * fresh world, controller and views), so Reset always fits what was built. Settle releases the
 * built sticks in place (`SceneSettler`) until they come to rest (#67); then the settled state is
 * saved, so Reset returns to the settled structure. If they are still moving when Settle gives up,
 * the panel says so and nothing is saved.
 *
 * Overlaps (#49): sticks that start inside each other are listed, with a Raise button, and drawn
 * in a warning colour; Settle then warns once and needs a second press ("Settle anyway").
 *
 * Drag gizmos (#46): the selected stick, while held and building, gets handles in the 3D view
 * (`render/gizmo.ts`). A drag commits on every pointer move as one coalesced undo step, without
 * rebuilding; the release rebuilds once, and Escape takes the drag back. Snapping to the drag grid
 * (`gizmo-drag.ts`) is on unless the Build panel's "Snap drags" is off or Shift is held.
 *
 * Laps in a woven scene (#166): moving a woven stick past another's end crosses a narrow band
 * where the two lie on each other without crossing, which the weave planner refuses (#149). The
 * builder sees the band itself (`sceneLap`) rather than letting the worker take the whole edit
 * back: a drag released in it goes to the nearest clear spot (`clearDragRelease`), and a run of
 * field edits (typing, arrow-key nudges) is not rebuilt while in it; if the run ends there, only
 * the steps since its last clear one are taken back.
 *
 * Keyboard: Delete removes the selected stick; Ctrl/⌘ + Z undoes, Ctrl/⌘ + Shift + Z or
 * Ctrl + Y redoes. They are not single-character shortcuts (WCAG 2.1.4), and they are left to
 * text fields when one has focus.
 */
import type { GizmoDrag, GizmoPose, GizmoTarget } from '../render/gizmo-math';
import { stickHalfLength } from '../sim/bend-profile';
import type { RemoteBuild, RemoteController, RemoteScene } from '../app/sim-client';
import {
  EMPTY_SCENE,
  addStick,
  duplicateStick,
  isWoven,
  minimumHeight,
  removeStick,
  sceneDescriptionErrors,
  updateStick,
  type SceneDescription,
  type SceneStickDescription,
  type StickPatch,
} from '../sim/scene-description';
import {
  crossingChanges,
  crossingKey,
  findCrossing,
  flipCrossing,
  planDirection,
  sceneCrossingPairs,
  sceneLap,
  syncCrossings,
  unweaveScene,
  weaveScene,
  type StickLap,
} from '../sim/scene-crossings';
import { History } from '../sim/scene-history';
import { raiseClear, sceneOverlaps, type StickOverlap } from '../sim/scene-overlaps';
import type { StickDefinition } from '../sim/stick-definition';
import type { BuilderTestHook } from '../test-hook';
import { addBendPointPatch, bendPatch, posePatch, removeBendPointPatch } from './builder-format';
import { bindBuilderPanel, stickLabel, type CrossingView } from './builder-panel';
import { GIZMO_SNAP, clearDragRelease, gizmoDragMessage, gizmoPosePatch } from './gizmo-drag';
import { settleOutcomeMessage } from './settle-format';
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
  unsettled: 'Reset to a state saved after Settle gave up: the sticks were still moving.',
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
  /** Shows the drag gizmo (#46) on a stick in the 3D view, or hides it (no view: omit). */
  setGizmo?(target: GizmoTarget | undefined): void;
  /** Stick colours in the 3D view; `overlap` marks a stick inside another (#49). */
  readonly colors: { readonly stick: number; readonly selected: number; readonly overlap: number };
}

export interface BuilderAttachment {
  readonly scene: RemoteScene;
  readonly controller: RemoteController;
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
  /**
   * The last rebuild passed validation but the simulation could not build it (the old scene
   * keeps running): takes the edit back and says why, as a refused edit does.
   */
  rebuildFailed(error: string): void;
  /**
   * After the simulation stopped (#126): makes `description` (one that built before) the present
   * again, without rebuilding (the restarted simulation builds it). It becomes a new undo step if
   * it differs from the present, so nothing is lost: Undo returns to what was there. `message`
   * shows in the status line (why an edit was taken back).
   */
  restore(description: SceneDescription, message?: string): void;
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
  /** `settler` is the scene's Settle, run by the physics worker (ADR 006). */
  let attached: (BuilderAttachment & { settler: RemoteBuild }) | undefined;
  let shownPhase = attached?.settler.phase;
  /** A field edit waits for its rebuild (see {@link FIELD_REBUILD_INTERVAL}). */
  let rebuildPending = false;
  let lastRebuildAt = -Infinity;
  /** The description Settle last warned about overlaps in: a second press settles it (#49). */
  let settleWarnedFor: SceneDescription | undefined;
  /** Whether gizmo drags snap to the drag grid (the Build panel's "Snap drags", #46). */
  let snapDrags = true;
  /**
   * The gizmo drag under way (#46), from its first move: the description and stick before it,
   * whether a field edit's rebuild was already due, and whether it has changed the description.
   */
  let gizmoDrag:
    | {
        readonly id: string;
        readonly handle: GizmoDrag['handle'];
        readonly before: SceneDescription;
        readonly start: SceneStickDescription;
        readonly rebuildWasPending: boolean;
        pushed: boolean;
        /** Whether the last move snapped to the drag grid (Shift drags freely). */
        snapped: boolean;
      }
    | undefined;
  /** {@link sceneOverlaps} of each description asked about (descriptions are immutable). */
  const overlapMemo = new WeakMap<SceneDescription, readonly StickOverlap[]>();
  const overlapsOf = (scene: SceneDescription): readonly StickOverlap[] => {
    let overlaps = overlapMemo.get(scene);
    if (!overlaps) overlapMemo.set(scene, (overlaps = sceneOverlaps(scene)));
    return overlaps;
  };
  /** {@link sceneLap} of each description asked about (none: null). */
  const lapMemo = new WeakMap<SceneDescription, StickLap | null>();
  const lapOf = (scene: SceneDescription): StickLap | undefined => {
    let lap = lapMemo.get(scene);
    if (lap === undefined) lapMemo.set(scene, (lap = sceneLap(scene) ?? null));
    return lap ?? undefined;
  };

  const addDefinition = () => attached?.scene.stickDefinition ?? options.definition();

  const run = (action: () => void) => {
    try {
      action();
    } catch (error) {
      options.onError(error);
      // Show the description as it is again (a checkbox the user just toggled, say).
      render();
    }
  };

  /**
   * The run of field edits under way (one field, typed or nudged: one undo step) and the
   * description before it began. A woven scene's crossings are kept in step against that one,
   * so a value typed on the way (turning through parallel, moving past an end) neither loses a
   * flipped crossing nor un-weaves the scene for good. `clear` is the run's last description
   * with no sticks lying on each other ({@link lapOf}): the one it falls back to if it ends in
   * such a band (#166).
   */
  let fieldRun:
    { readonly key: string; readonly base: SceneDescription; clear: SceneDescription } | undefined;

  /** Replaces "stick-3" with "Stick 3" in a validation message. */
  const readable = (message: string) => message.replace(/(?<![\w-])stick-(\d+)/g, 'Stick $1');

  /**
   * Ends the run of field edits under way. If it ended with sticks lying on each other without
   * crossing (a woven stick moved into the band past another's end, #166), which the weave
   * planner refuses, it goes back to its last clear step instead, taking back only the steps
   * after it, and that is rebuilt. Returns what to tell the user then; otherwise ''.
   */
  const endFieldRun = (): string => {
    const run = fieldRun;
    fieldRun = undefined;
    history.breakCoalescing();
    const lap = run && run.clear !== history.present ? lapOf(history.present) : undefined;
    if (!run || !lap) return '';
    // The run is one undo step on top of its base: back to the base, then to the clear step.
    // Back at the base, nothing of the run was built (every step lay in the band), so the world
    // still has the base.
    history.discard();
    if (run.clear !== run.base) {
      history.push(run.clear);
      rebuildPending = true;
    }
    settleWarnedFor = undefined;
    const id = run.key.slice(0, run.key.indexOf(':'));
    const other = lap.a === id ? lap.b : lap.b === id ? lap.a : undefined;
    const pair = other
      ? `${stickLabel(id)} would lie on ${stickLabel(other)}`
      : `${stickLabel(lap.a)} and ${stickLabel(lap.b)} would lie on each other`;
    return `Not applied: ${pair} without crossing, which a weave cannot plan. Went back to the last step that weaves.`;
  };

  /**
   * Runs a discrete action (a button, a shortcut, a selection) after ending the field run under
   * way, so the action starts from a description that can be built; says so first if ending the
   * run took steps back.
   */
  const discrete = (action: () => void) =>
    run(() => {
      const note = endFieldRun();
      if (!note) {
        action();
        return;
      }
      status = note;
      action();
      if (status !== note) status = `${note} ${status}`;
      render();
    });

  /**
   * Rebuilds the world from the present description now. If that fails, the present is
   * discarded (`revert`), so the panel never shows sticks the world does not have.
   */
  /**
   * How to take back the last rebuild's description if the physics worker fails to build it
   * after it passed validation (ADR 006): see {@link BuilderHandle.rebuildFailed}.
   */
  let lastRevert: (() => void) | undefined;

  const rebuildNow = (revert: () => void): boolean => {
    rebuildPending = false;
    lastRebuildAt = performance.now() / 1000;
    const error = options.rebuild();
    if (error === undefined) {
      lastRevert = revert;
      return true;
    }
    notBuilt(revert, error);
    return false;
  };

  /** The description `revert` takes back could not be built: show the one before it again. */
  const notBuilt = (revert: () => void, error: string) => {
    lastRevert = undefined;
    revert();
    // A run's refused step is gone: its last clear step is no longer one to fall back to.
    if (fieldRun) fieldRun.clear = fieldRun.base;
    if (!history.present.sticks.some((s) => s.id === selectedId)) {
      selectedId = history.present.sticks.at(-1)?.id;
    }
    status = `Not applied: ${readable(error)}`;
    // The running world may be from part-way through a run of field edits: build the restored
    // description again (best effort; it was built before).
    options.rebuild();
    render();
  };

  /**
   * Validates and records `next`, then rebuilds: at once for a discrete action, or within
   * {@link FIELD_REBUILD_INTERVAL} for a field edit (one with a coalesce key). In a woven scene
   * the crossings are first brought in step with the sticks (#78): an edit that makes sticks
   * cross lists the new crossings, over and under alternating, and one that parts them drops
   * theirs.
   */
  const commit = (
    edited: SceneDescription,
    message: string,
    coalesceKey?: string,
    { announceCrossings = true } = {},
  ): void => {
    // Checked before the crossings are synced: that needs finite poses.
    const refuse = (errors: readonly string[]) => {
      if (errors.length === 0) return false;
      status = `Not applied: ${readable(errors[0]!)}.`;
      render();
      return true;
    };
    if (refuse(sceneDescriptionErrors(edited))) return;
    let next: SceneDescription;
    if (coalesceKey === undefined) {
      fieldRun = undefined;
      next = syncCrossings(edited);
    } else {
      if (fieldRun?.key !== coalesceKey) {
        const base = history.present;
        fieldRun = { key: coalesceKey, base, clear: base };
      }
      next = isWoven(fieldRun.base) ? syncCrossings(edited, fieldRun.base.crossings) : edited;
    }
    if (announceCrossings) message = withCrossingNews(edited, next, message);
    if (refuse(sceneDescriptionErrors(next))) return;
    message = withOverlapNews(history.present, next, message);
    history.push(next, coalesceKey);
    if (fieldRun && !lapOf(next)) fieldRun.clear = next;
    settleWarnedFor = undefined;
    status = message;
    if (coalesceKey === undefined) {
      if (!rebuildNow(() => history.discard())) return;
    } else {
      rebuildPending = true;
    }
    render();
  };

  /**
   * A field edit (`key`: the stick's id, a colon, the field): ends a run in another field first,
   * then commits `patch` of the stick as it is now as a step of this field's run. No status
   * message: the field shows the value, and typing would flood a screen reader.
   */
  const fieldEdit = (key: string, patch: (stick: SceneStickDescription) => StickPatch) => {
    const note = fieldRun && fieldRun.key !== key ? endFieldRun() : '';
    const id = key.slice(0, key.indexOf(':'));
    const stick = history.present.sticks.find((s) => s.id === id);
    if (!stick) return;
    commit(updateStick(history.present, id, patch(stick)), '', key);
    if (note) {
      status = status ? `${note} ${status}` : note;
      render();
    }
  };

  /** Shows an undone or redone description; `back` returns to where it was if building fails. */
  const restore = (value: SceneDescription | undefined, message: string, back: () => void) => {
    if (!value) return;
    fieldRun = undefined;
    settleWarnedFor = undefined;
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

  /**
   * `message`, plus what keeping the crossings in step did to `edited` (now `next`): whether
   * the scene stopped or started being woven, else how many crossings it added and dropped. A
   * field edit's (empty) message gets only the woven change, so typing does not flood a screen
   * reader.
   */
  const withCrossingNews = (
    edited: SceneDescription,
    next: SceneDescription,
    message: string,
  ): string => {
    const join = (news: string) => (message ? `${message} ${news}` : news);
    const was = isWoven(history.present);
    if (was && !isWoven(next)) return join('No sticks cross now, so the scene is no longer woven.');
    if (!was && isWoven(next)) return join('Sticks cross again: the scene is woven.');
    if (!message || next === edited) return message;
    const { added, dropped } = crossingChanges(edited, next);
    const news: string[] = [];
    if (added > 0)
      news.push(`${added} new crossing${added === 1 ? '' : 's'}, over and under alternating.`);
    if (dropped > 0) news.push(`${dropped} crossing${dropped === 1 ? '' : 's'} no longer cross.`);
    return news.length > 0 ? join(news.join(' ')) : message;
  };

  /**
   * `message`, plus a warning when an edit leaves more overlapping pairs than before (#49). A
   * field edit's (empty) message gets one only when the first overlap appears, so typing does
   * not flood a screen reader; the Overlapping sticks group shows the rest.
   */
  const withOverlapNews = (
    before: SceneDescription,
    next: SceneDescription,
    message: string,
  ): string => {
    const n = overlapsOf(next).length;
    const was = overlapsOf(before).length;
    if (!message) {
      return was === 0 && n > 0 ? 'Sticks start inside each other: see Overlapping sticks.' : '';
    }
    if (n <= was) return message;
    return `${message} ${n === 1 ? 'Two sticks start' : `${n} pairs of sticks start`} inside each other.`;
  };

  /** The crossings for the panel: each listed one, with where it is in plan view. */
  const crossingViews = (scene: SceneDescription): CrossingView[] => {
    if (!isWoven(scene)) return [];
    const sticks = new Map(scene.sticks.map((s) => [s.id, s]));
    const listedByKey = new Map(scene.crossings!.map((c) => [crossingKey(c.a, c.b), c]));
    return sceneCrossingPairs(scene).flatMap((pair) => {
      const listed = listedByKey.get(crossingKey(pair.a, pair.b));
      const a = sticks.get(pair.a)!;
      if (!listed) return [];
      const d = planDirection(a.pose.yaw);
      return [{ ...listed, x: a.pose.x + pair.sA * d.x, z: a.pose.z + pair.sA * d.z }];
    });
  };

  const panel = bindBuilderPanel({
    onAdd: () =>
      discrete(() => {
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
        fieldEdit(`${id}:${field}`, (s) => ({ pose: posePatch(s, field, display) }));
      }),
    onBendEdit: (id, index, field, display) =>
      run(() => {
        const stick = history.present.sticks.find((s) => s.id === id);
        if (!stick?.pose.bend?.[index] || refuseInWeave()) return;
        fieldEdit(`${id}:bend-${index}-${field}`, (s) => ({
          pose: bendPatch(s, index, field, display),
        }));
      }),
    onBendAdd: (id) =>
      discrete(() => {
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
      discrete(() => {
        const stick = history.present.sticks.find((s) => s.id === id);
        if (!stick?.pose.bend?.[index]) return;
        commit(
          updateStick(history.present, id, { pose: removeBendPointPatch(stick, index) }),
          `Removed bend point ${index + 1} from ${stickLabel(id)}.`,
        );
      }),
    onHeld: (id, held) =>
      discrete(() => {
        commit(
          updateStick(history.present, id, { held }),
          held ? `${stickLabel(id)} is held in place.` : `${stickLabel(id)} is released.`,
        );
      }),
    onDuplicate: (id) =>
      discrete(() => {
        const { scene, id: copy } = duplicateStick(history.present, id);
        selectedId = copy;
        commit(scene, `Duplicated ${stickLabel(id)} as ${stickLabel(copy)}.`);
      }),
    onDelete: (id) => discrete(() => deleteStick(id)),
    onFlip: (a, b) =>
      discrete(() => {
        const next = flipCrossing(history.present, a, b);
        const over = findCrossing(next, a, b)!.over;
        const under = over === a ? b : a;
        commit(next, `${stickLabel(over)} now goes over ${stickLabel(under)}.`);
      }),
    onWeave: (woven) =>
      discrete(() => {
        if (woven === isWoven(history.present)) return;
        if (!woven) {
          commit(
            unweaveScene(history.present),
            'Not woven: each stick’s lift and tilt place it again. Raise sticks that cross, ' +
              'or they start inside each other.',
            undefined,
            { announceCrossings: false },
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
        commit(
          next,
          `Woven: ${n} crossing${n === 1 ? '' : 's'}, over and under alternating.`,
          undefined,
          { announceCrossings: false },
        );
      }),
    onRaise: (id) =>
      discrete(() => {
        const height = raiseClear(history.present, id);
        if (height === undefined) {
          status = `${stickLabel(id)} cannot be raised clear: move it instead.`;
          render();
          return;
        }
        commit(
          updateStick(history.present, id, { pose: { height } }),
          `Raised ${stickLabel(id)} to rest on the sticks it overlapped.`,
        );
      }),
    onFieldDone: () => {
      const note = endFieldRun();
      if (note) {
        status = note;
        render();
      }
    },
    onSnapChange: (on) => {
      snapDrags = on;
      refreshGizmo();
      render();
    },
    onUndo: () => discrete(undo),
    onRedo: () => discrete(redo),
    onSettle: () => discrete(settle),
    onBackToBuilding: () =>
      discrete(() => {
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
    // Overlapping sticks get pushed apart hard: warn once, then a second press settles (#49).
    const overlaps = overlapsOf(history.present);
    if (overlaps.length > 0 && settleWarnedFor !== history.present) {
      settleWarnedFor = history.present;
      const pairs = overlaps.map((o) => `${stickLabel(o.a)} and ${stickLabel(o.b)}`);
      const shown = pairs.length > 3 ? [...pairs.slice(0, 3), 'more'] : pairs;
      status =
        `Not settled yet: ${shown.join(', ')} start inside each other, and Settle would push ` +
        'them apart hard. Raise or move one, or press Settle anyway.';
      render();
      return;
    }
    settleWarnedFor = undefined;
    // A field edit still waiting for its rebuild must be built before it settles.
    if (rebuildPending && !rebuildNow(() => history.discard())) return;
    // Settle plays the scene too.
    if (!attached || !attached.settler.startSettle()) return;
    // Settle parts any overlap: the warning colour is for building only.
    paintSelection();
    status = attached.scene.builderWeave
      ? 'Settling: the weave is loaded and every stick released under extra damping until it comes to rest.'
      : 'Settling: every stick is released under extra damping until it comes to rest.';
    options.playbackChanged();
    render();
  }

  function select(id: string): void {
    if (!history.present.sticks.some((s) => s.id === id) || id === selectedId) return;
    selectedId = id;
    const note = endFieldRun();
    if (note) status = note;
    paintSelection();
    render();
  }

  function paintSelection(): void {
    // Only while building: Settle pushes overlapping sticks apart.
    const building = (attached?.settler.phase ?? 'building') === 'building';
    const overlaps = building ? overlapsOf(history.present) : [];
    const overlapping = new Set(overlaps.flatMap((o) => [o.a, o.b]));
    for (const [id, view] of attached?.views ?? []) {
      view.setColor(
        id === selectedId
          ? options.colors.selected
          : overlapping.has(id)
            ? options.colors.overlap
            : options.colors.stick,
      );
    }
    refreshGizmo();
  }

  /** Where the gizmo sits on `stick`: a woven stick lies flat at its turn (the weave bends it). */
  function gizmoPoseOf(scene: SceneDescription, stick: SceneStickDescription): GizmoPose {
    const { x, z, yaw } = stick.pose;
    if (isWoven(scene)) return { x, y: minimumHeight(stick.definition, 0), z, yaw, tilt: 0 };
    return { x, y: stick.pose.height, z, yaw, tilt: stick.pose.tilt };
  }

  /** The gizmo for the selected stick, if it has one: held, and the builder building. */
  function gizmoTarget(): GizmoTarget | undefined {
    const a = attached;
    if (!a || !enabled || !active || a.settler.phase !== 'building' || !selectedId) return;
    const scene = history.present;
    const stick = scene.sticks.find((s) => s.id === selectedId);
    if (!stick?.held || !a.scene.sticks.some((s) => s.name === selectedId)) return;
    const id = stick.id;
    const view = a.views.get(id);
    let shown: GizmoPose | undefined;
    return {
      ...(view ? { view } : {}),
      pose: gizmoPoseOf(scene, stick),
      halfLength: stickHalfLength(stick.definition),
      // The weave sets a woven stick's height and tilt (#14).
      handles: isWoven(scene) ? ['move', 'turn'] : ['move', 'lift', 'turn', 'tilt'],
      ...(snapDrags ? { snapAngle: (GIZMO_SNAP.angleDeg * Math.PI) / 180 } : {}),
      begin: (handle) =>
        run(() => {
          // A field run ends here (the drag is its own undo step), maybe going back a few steps.
          const note = endFieldRun();
          if (note) {
            status = note;
            render();
          }
          // The present, not `stick`: a field edit may have changed it since the last rebuild.
          const start = history.present.sticks.find((s) => s.id === id);
          if (!start) return;
          gizmoDrag = {
            id,
            handle,
            before: history.present,
            start,
            rebuildWasPending: rebuildPending,
            pushed: false,
            snapped: snapDrags,
          };
        }),
      drag: (drag, free) => {
        shown = undefined;
        run(() => (shown = gizmoDragTo(id, drag, free)));
        return shown;
      },
      end: (commit) => run(() => endGizmoDrag(commit)),
    };
  }

  function refreshGizmo(): void {
    if (!gizmoDrag) options.setGizmo?.(gizmoTarget());
  }

  /** A gizmo drag moved: commits the stick's new pose (one undo step), rebuilt on release. */
  function gizmoDragTo(id: string, drag: GizmoDrag, free: boolean): GizmoPose | undefined {
    // The gizmo is replaced on every rebuild, so its target always fits the present.
    if (gizmoDrag?.id !== id) return undefined;
    gizmoDrag.snapped = snapDrags && !free;
    const patch = gizmoPosePatch(gizmoDrag.start, drag, gizmoDrag.snapped);
    const was = history.present;
    // No message while dragging: the fields show the values, and the release announces them.
    // The release announces a change in weaving too.
    commit(updateStick(was, id, { pose: patch }), '', `${id}:gizmo`, { announceCrossings: false });
    if (history.present === was) return undefined; // refused
    gizmoDrag.pushed = true;
    const stick = history.present.sticks.find((s) => s.id === id);
    return stick && gizmoPoseOf(history.present, stick);
  }

  /** The gizmo drag is over: rebuild once for it, or (cancelled) take it back. */
  function endGizmoDrag(commitDrag: boolean): void {
    const drag = gizmoDrag;
    gizmoDrag = undefined;
    if (!drag?.pushed) {
      refreshGizmo();
      return;
    }
    if (!commitDrag) {
      // Nothing was rebuilt during the drag, so the world still has the stick where it was.
      history.discard();
      fieldRun = undefined;
      rebuildPending = drag.rebuildWasPending;
      status = 'Drag cancelled.';
      paintSelection();
      render();
      return;
    }
    // Released lying on another stick without crossing it (#166): go to the nearest clear spot.
    const lap = lapOf(history.present);
    const clear =
      lap && clearDragRelease(history.present, drag.id, drag.start, drag.handle, drag.snapped);
    if (clear) {
      commit(updateStick(history.present, drag.id, { pose: clear }), '', `${drag.id}:gizmo`, {
        announceCrossings: false,
      });
    }
    // With no clear spot within reach, the drag goes back to the last clear spot it passed.
    const note = endFieldRun();
    const present = history.present;
    const stick = present.sticks.find((s) => s.id === drag.id);
    let message = stick ? gizmoDragMessage(stickLabel(drag.id), drag.handle, stick) : '';
    if (clear && !lapOf(present)) {
      const other = lap.a === drag.id ? lap.b : lap.a;
      message += ` That is the nearest spot where it does not lie on ${stickLabel(other)} without crossing it.`;
    }
    if (note) message = `${note} ${message}`;
    if (present === drag.before) {
      // Every step of the drag lay in the band: back where it began, which the world still has.
      rebuildPending = drag.rebuildWasPending;
      status = message;
      paintSelection();
      render();
      return;
    }
    if (isWoven(drag.before) && !isWoven(present)) {
      message += ' No sticks cross now, so the scene is no longer woven.';
    } else if (!isWoven(drag.before) && isWoven(present)) {
      message += ' Sticks cross again: the scene is woven.';
    }
    status = withOverlapNews(drag.before, present, message);
    // Rebuilding re-attaches the scene, which puts the gizmo on the rebuilt stick.
    if (rebuildNow(() => history.discard())) render();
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
      overlaps: overlapsOf(history.present),
      settleConfirm: settleWarnedFor !== undefined && settleWarnedFor === history.present,
      snapDrags,
    });
  }

  document.addEventListener('keydown', (event) => {
    if (!active || !enabled || !attached || !options.shortcutsEnabled()) return;
    if (event.defaultPrevented || event.altKey || event.repeat || gizmoDrag) return;
    if (!acceptsShortcut(event.target, event.key)) return;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (mod && key === 'z') {
      event.preventDefault();
      discrete(event.shiftKey ? redo : undo);
    } else if (mod && key === 'y' && !event.metaKey) {
      event.preventDefault();
      discrete(redo);
    } else if (!mod && !event.shiftKey && event.key === 'Delete' && selectedId) {
      event.preventDefault();
      const id = selectedId;
      discrete(() => deleteStick(id));
    }
  });

  const handle: BuilderHandle = {
    get description() {
      return history.present;
    },
    setActive(value) {
      active = value;
      panel.show(value);
      // `attach` follows, and shows or hides the gizmo for the scene attached.
      render();
    },
    attach(next) {
      attached = undefined;
      // A rebuild during a drag hides its gizmo without ending it (`SceneHandle.setGizmo`); the
      // moves so far stay committed, as one undo step, unless they end in the band (#166).
      if (gizmoDrag) {
        gizmoDrag = undefined;
        const note = endFieldRun();
        if (note) status = note;
      }
      // A woven scene (#14) is loaded by Settle, and settles for longer (all in the worker).
      const settler = next?.scene.build;
      if (next && settler) {
        attached = { ...next, settler };
        enabled = true;
      }
      paintSelection();
      render();
    },
    select: (id) => select(id),
    rebuildFailed(error) {
      const revert = lastRevert;
      if (revert) run(() => notBuilt(revert, error));
    },
    restore(description, message) {
      endFieldRun();
      gizmoDrag = undefined;
      rebuildPending = false;
      // The scene the next build makes is not any edit's: nothing for `rebuildFailed` to undo.
      lastRevert = undefined;
      if (JSON.stringify(description) !== JSON.stringify(history.present)) {
        history.push(description);
      }
      if (!description.sticks.some((s) => s.id === selectedId)) {
        selectedId = description.sticks.at(-1)?.id;
      }
      status = message ?? '';
      render();
    },
    load(description) {
      endFieldRun();
      gizmoDrag = undefined;
      // The rebuild that follows is the load's, not an edit's: a refusal takes the load back
      // (`main.ts`), never an earlier edit (#128).
      const before = { selectedId, status, rebuildPending, lastRevert };
      lastRevert = undefined;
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
        ({ selectedId, status, rebuildPending, lastRevert } = before);
        render();
      };
    },
    update() {
      // A gizmo drag rebuilds once, on release. A field run waits while it has sticks lying on
      // each other (#166): the weave planner would refuse that, taking back the whole run.
      const due = performance.now() / 1000 - lastRebuildAt >= FIELD_REBUILD_INTERVAL;
      const lapping = fieldRun !== undefined && lapOf(history.present) !== undefined;
      if (rebuildPending && !gizmoDrag && due && !lapping) {
        run(() => {
          if (rebuildNow(() => history.discard())) render();
        });
      }
      if (!attached) return;
      const { settler } = attached;
      try {
        const done = settler.takeOutcome();
        if (done) {
          // The worker saved a structure at rest (only that is worth returning to).
          const { outcome } = done;
          const fastest = outcome.fastestStick;
          const id = fastest === undefined ? undefined : attached.scene.sticks[fastest]?.name;
          // A woven scene says when it settled relaxed, holding no tension (#78).
          status = settleOutcomeMessage(outcome, id && stickLabel(id), done.weaveElasticEnergy);
          options.playbackChanged();
          render();
        }
      } catch (error) {
        options.onError(error);
        return;
      }
      if (settler.phase === 'settling') panel.showProgress(settler.elapsed);
      // Otherwise only a Reset changes the phase (it restores the saved or the initial state).
      if (settler.phase !== shownPhase) {
        paintSelection();
        status = RESET_MESSAGES[settler.phase];
        render();
      }
    },
    disable() {
      enabled = false;
      gizmoDrag = undefined;
      refreshGizmo();
      render();
    },
    hook: {
      get phase() {
        return attached?.settler.phase ?? 'building';
      },
      get settleSeconds() {
        return attached?.settler.elapsed ?? 0;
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
      get snapDrags() {
        return snapDrags;
      },
      get overlaps() {
        return overlapsOf(history.present).map(({ a, b, depth, raise }) => ({
          a,
          b,
          depth,
          raise,
        }));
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
