/**
 * Keyboard play for the block tower (#178): the "Pull a block" controls under Explosion
 * triggers. Pick a block by level and position, then poke it along its long axis, away from the
 * starting view or toward it (`app/tower-poke.ts`). Shown only while the block tower runs.
 *
 * A press pokes the block's centre with the Poke impulse slider's value through the trigger
 * panel (so `#trigger-status` says what was poked), striking with the poke rod when it can be
 * drawn, as "Poke selected stick" does. The game's own status line announces blocks pulled.
 * During a replay (#29) the view shows recorded poses, so the push buttons are disabled.
 */
import type { RemoteScene, RemoteStick } from '../app/sim-client';
import {
  towerBlockName,
  towerKeyLabels,
  towerPushDirection,
  type TowerPushWay,
} from '../app/tower-poke';
import type { Vec3 } from '../sim/math';
import { BLOCKS_PER_LEVEL, TOWER_LEVELS } from '../sim/tower-status';

export interface TowerKeysOptions {
  /** Pokes `stick` at `point` along `direction` with the set impulse (the trigger panel's). */
  poke(stick: RemoteStick, point: Vec3, direction: Vec3): boolean;
  /** Shows the poke rod striking, calling `poke` as it lands; false if it cannot (poke at once). */
  strike?(stick: RemoteStick, point: Vec3, direction: Vec3, poke: () => void): boolean;
  /** Says why a push did nothing (the trigger panel's status line). */
  say(text: string): void;
  /** Where focus goes when the controls hide under it (another scene was chosen). */
  focusFallback(): void;
}

export interface TowerKeysHandle {
  /** The scene just built: the controls show for the block tower and hide for anything else. */
  attach(scene: RemoteScene): void;
  /** The simulation stopped: hide and disable the controls. */
  disable(): void;
}

export function bindTowerKeys(options: TowerKeysOptions): TowerKeysHandle {
  const fieldset = requireElement('#tower-keys', HTMLFieldSetElement);
  const levelSelect = requireElement('#tower-level', HTMLSelectElement);
  const blockSelect = requireElement('#tower-block', HTMLSelectElement);
  const awayButton = requireElement('#tower-push-away', HTMLButtonElement);
  const towardButton = requireElement('#tower-push-toward', HTMLButtonElement);

  // Top level first: that is where a game starts.
  for (let level = TOWER_LEVELS; level >= 1; level--) {
    const suffix = level === TOWER_LEVELS ? ' (top)' : level === 1 ? ' (bottom)' : '';
    levelSelect.add(new Option(`${level}${suffix}`, String(level)));
  }
  for (let block = 1; block <= BLOCKS_PER_LEVEL; block++) {
    blockSelect.add(new Option(String(block), String(block)));
  }
  levelSelect.value = String(TOWER_LEVELS);
  blockSelect.value = String(Math.ceil(BLOCKS_PER_LEVEL / 2));

  /** Levels alternate direction, so where "back" and "toward you" are depends on the level. */
  const showLabels = () => {
    const labels = towerKeyLabels(Number(levelSelect.value));
    labels.blocks.forEach((place, i) => {
      const option = blockSelect.options[i];
      if (option) option.text = `${i + 1} (${place})`;
    });
    awayButton.textContent = `Push ${labels.away}`;
    towardButton.textContent = `Push ${labels.toward}`;
  };
  levelSelect.addEventListener('change', showLabels);
  showLabels();

  let attached: { scene: RemoteScene; offReplay: () => void } | undefined;

  const show = (on: boolean) => {
    if (!on && fieldset.contains(document.activeElement)) options.focusFallback();
    fieldset.hidden = !on;
    levelSelect.disabled = !on;
    blockSelect.disabled = !on;
    showButtons();
  };
  const showButtons = () => {
    const off = !attached || attached.scene.replay.active;
    awayButton.disabled = off;
    towardButton.disabled = off;
  };

  const push = (way: TowerPushWay) => {
    const scene = attached?.scene;
    if (!scene || scene.replay.active) return;
    const level = Number(levelSelect.value);
    const name = towerBlockName(level, Number(blockSelect.value));
    const stick = scene.sticks.find((s) => s.name === name)?.stick;
    const pose = stick?.segmentPoses()[0];
    if (!stick || !pose || stick.isRemoved || stick.held) {
      options.say(`${name} cannot be poked now.`);
      return;
    }
    const direction = towerPushDirection(pose.rotation, way, level);
    const poke = () => {
      // Where the block is as the rod lands: it may have moved meanwhile.
      if (!options.poke(stick, stick.segmentPosition(0) ?? pose.position, direction)) {
        options.say(`${name} cannot be poked now.`);
      }
    };
    if (!options.strike?.(stick, pose.position, direction, poke)) poke();
  };
  awayButton.addEventListener('click', () => push('away'));
  towardButton.addEventListener('click', () => push('toward'));

  const detach = () => {
    attached?.offReplay();
    attached = undefined;
  };

  return {
    attach(scene) {
      detach();
      if (scene.preset === 'block-tower') {
        attached = { scene, offReplay: scene.replay.onChange(showButtons) };
      }
      show(attached !== undefined);
    },
    disable() {
      detach();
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
