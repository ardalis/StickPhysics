/**
 * Keyboard play for the block tower (#178): the "Pull a block" controls under Explosion
 * triggers. Pick a block by level and position, then poke it along its long axis, away from the
 * starting view or toward it (`app/tower-poke.ts`). Shown only while the block tower runs.
 *
 * A press pokes the block's centre with the Poke impulse slider's value through the trigger
 * panel (so `#trigger-status` says what was poked), striking with the poke rod when it can be
 * drawn, as "Poke selected stick" does. The game's own status line announces blocks pulled.
 */
import type { RemoteScene, RemoteStick } from '../app/sim-client';
import { towerBlockName, towerPushDirection, type TowerPushWay } from '../app/tower-poke';
import type { Vec3 } from '../sim/math';
import { BLOCKS_PER_LEVEL, TOWER_LEVELS } from '../sim/tower-status';

export interface TowerKeysOptions {
  /** Pokes `stick` at `point` along `direction` with the set impulse (the trigger panel's). */
  poke(stick: RemoteStick, point: Vec3, direction: Vec3): boolean;
  /** Shows the poke rod striking, calling `poke` as it lands; false if it cannot (poke at once). */
  strike?(stick: RemoteStick, point: Vec3, direction: Vec3, poke: () => void): boolean;
}

export interface TowerKeysHandle {
  /** The scene just built: the controls show for the block tower and hide for anything else. */
  attach(scene: RemoteScene): void;
  /** The simulation stopped: hide and disable the controls. */
  disable(): void;
}

const BLOCK_PLACES = ['back', 'middle', 'front'] as const;

export function bindTowerKeys(options: TowerKeysOptions): TowerKeysHandle {
  const fieldset = requireElement('#tower-keys', HTMLFieldSetElement);
  const levelSelect = requireElement('#tower-level', HTMLSelectElement);
  const blockSelect = requireElement('#tower-block', HTMLSelectElement);
  const awayButton = requireElement('#tower-push-away', HTMLButtonElement);
  const towardButton = requireElement('#tower-push-toward', HTMLButtonElement);
  const controls = [levelSelect, blockSelect, awayButton, towardButton];

  // Top level first: that is where a game starts.
  for (let level = TOWER_LEVELS; level >= 1; level--) {
    const suffix = level === TOWER_LEVELS ? ' (top)' : level === 1 ? ' (bottom)' : '';
    levelSelect.add(new Option(`${level}${suffix}`, String(level)));
  }
  for (let block = 1; block <= BLOCKS_PER_LEVEL; block++) {
    const place = BLOCK_PLACES[block - 1];
    blockSelect.add(new Option(place ? `${block} (${place})` : String(block), String(block)));
  }
  levelSelect.value = String(TOWER_LEVELS);
  blockSelect.value = String(Math.ceil(BLOCKS_PER_LEVEL / 2));

  let attached: RemoteScene | undefined;

  const show = (on: boolean) => {
    fieldset.hidden = !on;
    for (const c of controls) c.disabled = !on;
  };

  const push = (way: TowerPushWay) => {
    const scene = attached;
    if (!scene) return;
    const level = Number(levelSelect.value);
    const name = towerBlockName(level, Number(blockSelect.value));
    const stick = scene.sticks.find((s) => s.name === name)?.stick;
    const pose = stick?.segmentPoses()[0];
    if (!stick || !pose || stick.isRemoved) return;
    const direction = towerPushDirection(pose.rotation, way, level);
    const poke = () => {
      // Where the block is as the rod lands: it may have moved meanwhile.
      options.poke(stick, stick.segmentPosition(0) ?? pose.position, direction);
    };
    if (!options.strike?.(stick, pose.position, direction, poke)) poke();
  };
  awayButton.addEventListener('click', () => push('away'));
  towardButton.addEventListener('click', () => push('toward'));

  return {
    attach(scene) {
      attached = scene.preset === 'block-tower' ? scene : undefined;
      show(attached !== undefined);
    },
    disable() {
      attached = undefined;
      show(false);
    },
  };
}

function requireElement<T extends Element>(selector: string, type: new () => T): T {
  const element = document.querySelector(selector);
  if (!(element instanceof type)) {
    throw new Error(`StickPhysics: ${selector} is missing from index.html`);
  }
  return element;
}
