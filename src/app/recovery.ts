/**
 * What "Restart simulation" rebuilds after the physics stopped with an error (#126). Pure
 * bookkeeping (no worker, no DOM), so Vitest covers every rule; `main.ts` tells it what happened
 * and asks it on Restart.
 *
 * - A builder scene built from a builder edit that fails while that edit is still on trial (its
 *   Settle is running, or it has not been Settled and built only {@link TRIAL_SECONDS} ago): the
 *   edit is what failed. The builder scene built before it is rebuilt (the builder keeps the
 *   failed edit in its undo history).
 * - Otherwise the last scene that built is rebuilt exactly as it was built (its builder
 *   description and press layout too, not edits made since that never built). A scene that ran
 *   for a while and then failed (a poke that went non-finite, say) is not the scene's fault, and is
 *   the user's work.
 * - A restart whose scene fails again within {@link TRIAL_SECONDS} of building (or before it
 *   built): the default scene, so the page cannot loop on a scene that always fails.
 */
import { EMPTY_SCENE } from '../sim/scene-description';
import type { BuildPhase } from '../sim/scene-settler';
import type { SceneLoadOptions } from '../sim/scene-load';

export type RestartPlan =
  /** Rebuild the last scene that built, with these options. */
  | { readonly kind: 'rebuild'; readonly options: SceneLoadOptions }
  /** The last builder edit failed: rebuild the builder scene before it, with these options. */
  | { readonly kind: 'takeBackEdit'; readonly options: SceneLoadOptions }
  /** Load the default scene. */
  | { readonly kind: 'default' };

/**
 * Wall seconds after building in which a failure is blamed on the scene that just built (an
 * unsettled builder edit, or a restart's scene). Later, it ran: the failure came from what the
 * user did with it.
 */
export const TRIAL_SECONDS = 5;

interface Built {
  readonly id: number;
  readonly options: SceneLoadOptions;
  readonly fromEdit: boolean;
}

export class RecoveryPlanner {
  private lastBuilt: Built | undefined;
  /** The builder scene built before the last one (what taking an edit back returns to). */
  private priorBuilder: Built | undefined;
  private lastBuilder: Built | undefined;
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
    const built = { id, options, fromEdit };
    this.lastBuilt = built;
    if (options.preset === 'builder') {
      this.priorBuilder = this.lastBuilder;
      this.lastBuilder = built;
    }
  }

  /**
   * The simulation stopped while scene `sceneId` ran (undefined: none, or unknown), in build
   * phase `phase` (builder scenes; undefined otherwise), `secondsSinceBuilt` wall seconds after
   * it was built. Decides what Restart rebuilds.
   */
  failed(
    sceneId: number | undefined,
    phase: BuildPhase | undefined,
    secondsSinceBuilt: number,
  ): void {
    const last = this.lastBuilt;
    const isLast = last !== undefined && (sceneId === undefined || sceneId === last.id);
    const fresh = secondsSinceBuilt < TRIAL_SECONDS;
    const restartFailed =
      this.restarted === 'pending' || (this.restarted !== undefined && isLast && fresh);
    if (restartFailed || !last) {
      this.plan = { kind: 'default' };
      return;
    }
    const onTrial = phase === 'settling' || (phase === 'building' && fresh);
    if (isLast && last.fromEdit && last.options.preset === 'builder' && onTrial) {
      const before = this.priorBuilder?.options ?? { ...last.options, description: EMPTY_SCENE };
      this.plan = { kind: 'takeBackEdit', options: before };
      return;
    }
    this.plan = { kind: 'rebuild', options: last.options };
  }

  /** What Restart should build now; the scene it builds is then watched (see `failed`). */
  restart(): RestartPlan {
    const plan: RestartPlan =
      this.plan ??
      (this.lastBuilt ? { kind: 'rebuild', options: this.lastBuilt.options } : { kind: 'default' });
    this.plan = undefined;
    this.restarted = 'pending';
    return plan;
  }
}
