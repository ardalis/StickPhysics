/**
 * The block tower game's bookkeeping on the main thread (#176): which blocks the player has
 * poked, and the {@link TowerStatus} of the mirrored state after every state message. No DOM.
 */
import { isOutsideFootprint, towerStatus, type TowerStatus } from '../sim/tower-status';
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
 *
 * Once the tower falls the game is over: the status stays fallen, with the count of blocks pulled
 * while it still stood, and later pokes and rubble change nothing until a Reset. A Reset starts
 * over from the restored state: blocks outside the footprint there (a saved state taken mid-game)
 * count as pulled, while rubble inside it still counts as fallen. Returns a function that stops
 * following.
 */
export function followTowerGame(
  scene: TowerGameScene,
  onStatus: (status: TowerStatus) => void,
): () => void {
  const touched = new Set<string>();
  let last: TowerStatus | undefined;
  const report = (status: TowerStatus) => {
    if (last && last.pulled === status.pulled && last.fallen === status.fallen) return;
    last = status;
    onStatus(status);
  };
  const update = () => {
    if (last?.fallen) return; // game over until a Reset
    const status = towerStatus(
      scene.bodies().map((b) => ({
        spawnPosition: b.spawnPosition,
        position: b.position,
        touched: touched.has(blockName(b.name)),
      })),
    );
    // The fall's own rubble may include poked blocks: keep the count from before it.
    report(status.fallen && last ? { pulled: last.pulled, fallen: true } : status);
  };
  const offPoked = scene.onPoked(({ stick }) => {
    if (!last?.fallen) touched.add(stick);
  });
  const offState = scene.onState(update);
  const offReset = scene.controller.onReset(() => {
    touched.clear();
    for (const b of scene.bodies()) {
      if (isOutsideFootprint(b.position)) touched.add(blockName(b.name));
    }
    last = undefined;
    update();
  });
  update();
  return () => {
    offPoked();
    offState();
    offReset();
  };
}
