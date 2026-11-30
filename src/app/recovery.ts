/**
 * What "Restart simulation" rebuilds after the physics stopped with an error (#126). Pure
 * bookkeeping (no worker, no DOM), so Vitest covers every rule; `main.ts` tells it what happened
 * and asks it on Restart.
 *
 * - A builder scene built from a builder edit that fails before its Settle finished: the edit is
 *   what failed. It is taken back (the builder's undo history keeps everything else) and the
 *   description before it is rebuilt.
 * - Otherwise the last scene that built is rebuilt as it was built. A scene that ran for a while
 *   and then failed (a poke that went non-finite, say) is not the scene's fault, and is the
 *   user's work.
 * - A restart whose scene fails again (or never builds) before anything else built: the default
 *   scene, so the page cannot loop on a scene that always fails.
 */
import type { BuildPhase } from '../sim/scene-settler';
import type { SceneLoadOptions } from '../sim/scene-load';

export type RestartPlan =
  /** Rebuild the last scene that built, with these options. */
  | { readonly kind: 'rebuild'; readonly options: SceneLoadOptions }
  /** Take back the builder's last edit, then rebuild the builder scene from what is left. */
  | { readonly kind: 'takeBackEdit'; readonly options: SceneLoadOptions }
  /** Load the default scene. */
  | { readonly kind: 'default' };

/** Build phases in which a builder scene has not finished settling (the edit is still on trial). */
const ON_TRIAL: ReadonlySet<BuildPhase> = new Set(['building', 'settling']);

export class RecoveryPlanner {
  private lastBuilt:
    | { readonly id: number; readonly options: SceneLoadOptions; readonly fromEdit: boolean }
    | undefined;
  /** A restart was asked for: the scene it builds is `restarted` (or 'pending' until it does). */
  private restarted: number | 'pending' | undefined;
  private plan: RestartPlan | undefined;

  /**
   * Scene `id` built from `options`; `fromEdit` when a builder edit (not a preset choice, a file
   * or a restart) asked for it.
   */
  sceneBuilt(id: number, options: SceneLoadOptions, fromEdit: boolean): void {
    if (this.restarted === 'pending') this.restarted = id;
    else this.restarted = undefined; // something else built: the restart's scene is behind us
    this.lastBuilt = { id, options, fromEdit };
  }

  /**
   * The simulation stopped while scene `sceneId` ran (undefined: none, or unknown), in build
   * phase `phase` (builder scenes; undefined otherwise). Decides what Restart rebuilds.
   */
  failed(sceneId: number | undefined, phase: BuildPhase | undefined): void {
    const last = this.lastBuilt;
    const restartFailed =
      this.restarted === 'pending' ||
      (this.restarted !== undefined && (sceneId === undefined || sceneId === this.restarted));
    if (restartFailed || !last) {
      this.plan = { kind: 'default' };
      return;
    }
    const isLast = sceneId === undefined || sceneId === last.id;
    if (
      isLast &&
      last.fromEdit &&
      last.options.preset === 'builder' &&
      phase &&
      ON_TRIAL.has(phase)
    ) {
      this.plan = { kind: 'takeBackEdit', options: last.options };
      return;
    }
    this.plan = { kind: 'rebuild', options: last.options };
  }

  /** What Restart should build now; the scene it builds is then watched (see `failed`). */
  restart(): RestartPlan {
    const plan =
      this.plan ??
      (this.lastBuilt
        ? { kind: 'rebuild', options: this.lastBuilt.options }
        : ({ kind: 'default' } as const));
    this.plan = undefined;
    this.restarted = 'pending';
    // Whatever builds next is the restart's, not an edit on trial.
    if (this.lastBuilt) this.lastBuilt = { ...this.lastBuilt, fromEdit: false };
    return plan;
  }
}
