/**
 * The block tower game's bookkeeping on the main thread (#176): which blocks the player has
 * poked, and the {@link TowerStatus} of the mirrored state after every state message. No DOM.
 */
import { isOutOfPlace, towerStatus, type TowerStatus } from '../sim/tower-status';
import type { ResetTarget } from '../sim/sim-controller';
import type { Vec3 } from '../sim/math';

/** What the game reads from a scene (a `RemoteScene` fits). */
export interface TowerGameScene {
  /** Every segment; a block has one, named `<block>/segment-0`. */
  bodies(): readonly { name: string; position: Vec3; spawnPosition: Vec3 }[];
  onPoked(listener: (poke: { stick: string }) => void): () => void;
  onState(listener: () => void): () => void;
  readonly controller: { onReset(listener: (target: ResetTarget) => void): () => void };
}

const blockName = (bodyName: string) => bodyName.replace(/\/segment-\d+$/, '');

/**
 * Follows the game in `scene`, calling `onStatus` with the status now and whenever it changes.
 * A Reset starts over from the restored state: blocks already out of place there (a saved state
 * taken mid-game) count as pulled. Returns a function that stops following.
 */
export function followTowerGame(
  scene: TowerGameScene,
  onStatus: (status: TowerStatus) => void,
): () => void {
  const touched = new Set<string>();
  let last: TowerStatus | undefined;
  const update = () => {
    const status = towerStatus(
      scene.bodies().map((b) => ({
        spawnPosition: b.spawnPosition,
        position: b.position,
        touched: touched.has(blockName(b.name)),
      })),
    );
    if (last && last.pulled === status.pulled && last.fallen === status.fallen) return;
    last = status;
    onStatus(status);
  };
  const offPoked = scene.onPoked(({ stick }) => touched.add(stick));
  const offState = scene.onState(update);
  const offReset = scene.controller.onReset(() => {
    touched.clear();
    for (const b of scene.bodies()) if (isOutOfPlace(b)) touched.add(blockName(b.name));
    update();
  });
  update();
  return () => {
    offPoked();
    offState();
    offReset();
  };
}
