/**
 * The "Explosion triggers" section of the settings panel (#15, story #4): stick friction (all
 * sticks or one, live), the poke tool and its impulse, and slow motion when an explosion is
 * detected.
 *
 * The friction settings belong to the user, not to a scene: when `main.ts` rebuilds the scene, the
 * new one gets the same global value, and the overrides of sticks it also has. The panel reads
 * the predicted holding threshold (`summarizeFriction`) a few times a second, so the user can see
 * how far friction can drop before the bomb starts to slip.
 *
 * Everything here is UI: the simulation side is `DemoScene.friction`, `pokeStick` and
 * `ExplosionDetector` (all headless and tested in `src/sim/`). Since #106 the scene runs in the
 * physics worker (ADR 006): the panel sends the user's friction settings and pokes there, and the
 * worker applies the settings to each scene it builds (a woven bomb still loading keeps its own
 * μ until it arms). The explosion detector runs there too: it samples every frame the worker
 * steps, the state a Reset restores and the state a poke pushes (#108), and switches to slow
 * motion itself; the panel shows it.
 */
import type { RemoteController, RemoteScene, RemoteStick } from '../app/sim-client';
import { EXPLOSION_TIME_SCALE, type Snapshot } from '../worker/protocol';
import { DEFAULT_EXPLOSION_OPTIONS } from '../sim/explosion';
import { MAX_STICK_FRICTION } from '../sim/friction-control';
import type { Vec3 } from '../sim/math';
import type { TriggersTestHook } from '../test-hook';
import {
  WOVEN_BOMB_ARMED,
  WOVEN_BOMB_PREPARING,
  WOVEN_BOMB_RELOADING,
  wovenBombOutcomeMessage,
} from './settle-format';

export { EXPLOSION_TIME_SCALE };
/** How often the predicted holding threshold is re-read, s (one contact-cache read each). */
const HOLDING_REFRESH_SECONDS = 0.5;

export interface TriggerPanelOptions {
  /** The poke tool was turned on (true) or off: the 3D view should start or stop poking. */
  onPokeToolChange(on: boolean): void;
  /** The time scale changed (slow motion on explosion): the playback panel should show it. */
  playbackChanged(): void;
  onError(error: unknown): void;
  /** Sends the user's friction settings to the simulation (every scene gets them). */
  setFriction(global: number | undefined, overrides: ReadonlyMap<string, number>): void;
  /** "Slow motion on explosion" was turned on or off (and its state at start). */
  setAutoSlowMotion(on: boolean): void;
  /** Reads the predicted holding threshold from the simulation's contacts. */
  holdingFriction(): Promise<number | undefined>;
  /**
   * Shows the poke rod (#125) striking `stick` at `point` along `direction`, calling `poke` as it
   * lands. Returns false (calling nothing) if it cannot: the panel then pokes at once.
   */
  strike?(stick: RemoteStick, point: Vec3, direction: Vec3, poke: () => void): boolean;
}

export interface TriggerPanelHandle {
  /** Hands over the scene just built (and its controller), or none. Applies the friction settings. */
  attach(scene: RemoteScene, controller: RemoteController): void;
  /** Call once per display frame, with the elapsed wall time, s. */
  update(dtSeconds: number): void;
  /**
   * Pokes `stick` at `point` (cm) along `direction` with the set impulse: what a click in the 3D
   * view does. Returns whether it poked (false if the stick is not in the scene or is held, or
   * during a replay).
   */
  poke(stick: RemoteStick, point: Vec3, direction: Vec3): boolean;
  readonly pokeToolOn: boolean;
  /** Turns the poke tool on or off as its checkbox would (a restart puts it back, #126). */
  setPokeTool(on: boolean): void;
  /** Shows (and announces) `text` on the panel's status line: another poke control's message. */
  say(text: string): void;
  /** The set impulse as a share of the slider's range, 0–1 (the rod's follow-through, #125). */
  readonly pokeStrength: number;
  /** "Slow motion on explosion" (a restarted physics worker is told it again, #126). */
  readonly autoSlowMotion: boolean;
  disable(): void;
  readonly hook: TriggersTestHook;
}

export function bindTriggerPanel(options: TriggerPanelOptions): TriggerPanelHandle {
  const targetSelect = requireElement('#friction-target', HTMLSelectElement);
  const frictionInput = requireElement('#friction', HTMLInputElement);
  const frictionOutput = requireElement('#friction-value', HTMLOutputElement);
  const restoreButton = requireElement('#friction-restore', HTMLButtonElement);
  const holding = requireElement('#friction-holding', HTMLSpanElement);
  const pokeToggle = requireElement('#poke-tool', HTMLInputElement);
  const pokeInput = requireElement('#poke-impulse', HTMLInputElement);
  const pokeOutput = requireElement('#poke-value', HTMLOutputElement);
  const slowToggle = requireElement('#auto-slow-motion', HTMLInputElement);
  const status = requireElement('#trigger-status', HTMLParagraphElement);
  const pokeSelectedButton = requireElement('#poke-selected', HTMLButtonElement);
  frictionInput.max = String(MAX_STICK_FRICTION);

  /** The user's friction settings, kept across scene rebuilds. */
  let globalFriction: number | undefined;
  const overrides = new Map<string, number>();
  let attached:
    { scene: RemoteScene; controller: RemoteController; offReset: () => void } | undefined;
  /** Explosions seen, from the latest state (the detector runs in the physics worker). */
  let explosions = 0;
  let predicted: number | undefined;
  let sinceHolding = HOLDING_REFRESH_SECONDS;
  let holdingFrame = -1;
  let lastPoke: { stick: string; segment: number } | undefined;
  /** The last frame the detector and the readout sampled: an idle page samples nothing. */
  let sampledFrame = -1;
  /** The time scale before slow motion switched on; Reset brings it back. */
  let scaleBeforeSlow: number | undefined;
  let shownNames: string | undefined;

  /**
   * A woven bomb still loading tensions at its own μ; the user's settings apply once loading has
   * ended (armed, given up as unsettled, #84, or relaxed, #143).
   */
  const loading = (scene: RemoteScene) => scene.weave?.phase === 'loading';
  /** The simulation applies them (holding them back while a woven bomb loads). */
  const applySettings = () => options.setFriction(globalFriction, overrides);
  /** A stick's coefficient as the simulation has it: its override, the global value, its own. */
  const effective = (scene: RemoteScene, name: string) =>
    loading(scene)
      ? scene.friction.base(name)
      : (overrides.get(name) ?? globalFriction ?? scene.friction.base(name));

  const run = (action: () => void) => {
    try {
      action();
    } catch (error) {
      options.onError(error);
    }
  };

  const selected = () => targetSelect.value || undefined; // '' = all sticks
  const pokeMilliNewtonSeconds = () => pokeInput.valueAsNumber;

  const showFriction = () => {
    const scene = attached?.scene;
    const name = selected();
    const global = scene && loading(scene) ? undefined : globalFriction;
    const first = scene?.friction.names[0];
    const value = !scene
      ? (globalFriction ?? Number(frictionInput.value))
      : name
        ? effective(scene, name)
        : (global ??
          (first !== undefined ? scene.friction.base(first) : Number(frictionInput.value)));
    frictionInput.value = String(value);
    const text = value.toFixed(3).replace(/0$/, '');
    frictionOutput.textContent = text;
    frictionInput.setAttribute('aria-valuetext', `μ ${text}`);
    const custom = name ? overrides.has(name) : globalFriction !== undefined;
    restoreButton.disabled = !attached || !custom;
    restoreButton.setAttribute(
      'aria-label',
      name ? `Restore ${name}'s friction` : "Restore every stick's own friction",
    );
  };

  const showPoke = () => {
    const text = `${pokeMilliNewtonSeconds()} mN·s`;
    pokeOutput.textContent = text;
    pokeInput.setAttribute('aria-valuetext', text);
  };

  const showHolding = () => {
    holding.textContent =
      predicted !== undefined && predicted > 0 && Number.isFinite(predicted)
        ? `Starts to slip below about μ ${predicted.toFixed(2)}; a woven bomb lets go fully near half that.`
        : '';
  };

  const fillTargets = (names: readonly string[]) => {
    const key = names.join('\n');
    if (key === shownNames) return; // a rebuild with the same sticks: leave the select alone
    shownNames = key;
    const keep = selected();
    targetSelect.replaceChildren(
      new Option('All sticks', ''),
      ...names.map((n) => new Option(n, n, false, n === keep)),
    );
    if (keep && !names.includes(keep)) targetSelect.value = '';
  };

  const showPokeSelected = () => {
    // A replay (#29) draws recorded poses: a poke would hit the live scene unseen (#181).
    pokeSelectedButton.disabled =
      !attached || attached.scene.replay.active || selected() === undefined;
  };
  targetSelect.addEventListener('change', () => {
    showFriction();
    showPokeSelected();
  });

  frictionInput.addEventListener('input', () =>
    run(() => {
      if (!attached) return;
      const value = frictionInput.valueAsNumber;
      if (!(value >= 0 && value <= MAX_STICK_FRICTION)) {
        throw new RangeError(`friction must be between 0 and ${MAX_STICK_FRICTION}, got ${value}`);
      }
      const name = selected();
      if (name) overrides.set(name, value);
      else globalFriction = value;
      if (loading(attached.scene)) {
        status.textContent =
          'The bomb is still loading; the new friction applies once it is armed.';
      }
      applySettings();
      showFriction();
    }),
  );

  restoreButton.addEventListener('click', () =>
    run(() => {
      const name = selected();
      if (name) overrides.delete(name);
      else globalFriction = undefined;
      if (attached) applySettings();
      showFriction();
      status.textContent = name
        ? `${name} has its own friction again.`
        : 'Every stick has its own friction again.';
    }),
  );

  pokeToggle.addEventListener('change', () => options.onPokeToolChange(pokeToggle.checked));
  pokeInput.addEventListener('input', showPoke);
  slowToggle.addEventListener('change', () => options.setAutoSlowMotion(slowToggle.checked));
  options.setAutoSlowMotion(slowToggle.checked);
  // The keyboard route to a poke: the selected stick, at its middle segment, straight down.
  pokeSelectedButton.addEventListener('click', () => {
    const entry = attached?.scene.sticks.find((s) => s.name === selected());
    const middle = entry?.stick.segmentPosition(Math.floor(entry.stick.segmentCount / 2));
    if (!entry || !middle) return;
    const down = { x: 0, y: -1, z: 0 };
    const poke = () => {
      // Where the middle is as the rod lands: the stick may have moved meanwhile.
      const at = entry.stick.segmentPosition(Math.floor(entry.stick.segmentCount / 2)) ?? middle;
      handle.poke(entry.stick, at, down);
    };
    if (!options.strike?.(entry.stick, middle, down, poke)) poke();
  });
  showPoke();

  const controls = [targetSelect, frictionInput, pokeToggle, pokeInput];
  const forget = () => {
    predicted = undefined;
    holdingFrame = -1;
    sampledFrame = -1;
    sinceHolding = HOLDING_REFRESH_SECONDS;
  };

  /**
   * One state message of the attached scene: a quiet scene re-reads the holding threshold now
   * and then.
   */
  const sample = (scene: RemoteScene, state: Snapshot) => {
    explosions = state.explosions;
    const frame = state.frameCount;
    // Only a new simulated frame is worth sampling: an idle, paused page does nothing here.
    if (frame === sampledFrame || scene.sticks.length === 0) return;
    sampledFrame = frame;
    // Of the bodies still in the world: a stick that fell off the ground (#83) keeps speeding
    // up, and would keep the scene from counting as quiet again.
    const ke = state.stats.kineticEnergy;
    // The threshold means something only while the structure is at rest.
    const quiet = ke <= DEFAULT_EXPLOSION_OPTIONS.quietEnergy;
    if (!quiet && predicted !== undefined) {
      predicted = undefined;
      showHolding();
    }
    if (quiet && sinceHolding >= HOLDING_REFRESH_SECONDS && frame !== holdingFrame && frame > 0) {
      sinceHolding = 0;
      holdingFrame = frame;
      void options.holdingFriction().then((value) => {
        // Not for a scene that has gone, nor once it moved again (the next sample clears it).
        const s = scene.state;
        if (attached?.scene !== scene || !s) return;
        if (s.stats.kineticEnergy > DEFAULT_EXPLOSION_OPTIONS.quietEnergy) return;
        predicted = value;
        showHolding();
      });
    }
  };

  const handle: TriggerPanelHandle = {
    attach(scene, controller) {
      attached?.offReset();
      // Whether the status line says the bomb did not come to rest (#84), until a Reset reloads it.
      let unsettledShown = false;
      const offResetListener = controller.onReset(() => {
        forget();
        // The simulation re-applied the friction settings for the restored phase.
        showFriction();
        if (unsettledShown && loading(scene)) status.textContent = WOVEN_BOMB_RELOADING;
        unsettledShown = false;
        if (scaleBeforeSlow !== undefined) {
          controller.timeScale = scaleBeforeSlow;
          scaleBeforeSlow = undefined;
          options.playbackChanged();
          status.textContent = 'Reset: back to normal speed.';
        }
      });
      const offArmed = scene.weave?.onFinish((outcome) => {
        // The simulation applied the friction settings as loading ended.
        showFriction();
        if (!outcome.settled) {
          const fastest =
            outcome.fastestStick === undefined ? undefined : scene.sticks[outcome.fastestStick];
          status.textContent = wovenBombOutcomeMessage(outcome, fastest?.name);
          unsettledShown = true;
        }
      });
      const offPoked = scene.onPoked((poke) => (lastPoke = poke));
      const offReplay = scene.replay.onChange(showPokeSelected);
      const offState = scene.onState((state) =>
        run(() => {
          showPreparing(state);
          sample(scene, state);
        }),
      );
      // The bomb settling out of sight (#131): say so while it does, and clear it after.
      const showPreparing = (state: Snapshot) => {
        if (!scene.weave) return;
        const shown = status.textContent;
        // "Loading the bomb again…" after a Reset already says it: one announcement, not two.
        const saysLoading = shown === WOVEN_BOMB_PREPARING || shown === WOVEN_BOMB_RELOADING;
        if (state.preparing) {
          if (!saysLoading) status.textContent = WOVEN_BOMB_PREPARING;
        } else if (saysLoading && state.weavePhase === 'armed') {
          // Say it is ready, rather than going silent (an unsettled outcome says its own).
          status.textContent = WOVEN_BOMB_ARMED;
        }
      };
      // The worker switched to slow motion; Reset brings the time scale before it back.
      const offExplosion = scene.onExplosion((scaleBefore) => {
        scaleBeforeSlow = scaleBefore;
        options.playbackChanged();
        status.textContent = `Explosion! Slow motion ${EXPLOSION_TIME_SCALE.toFixed(2)}× (Reset returns to normal speed).`;
      });
      const offReset = () => {
        offResetListener();
        offArmed?.();
        offPoked();
        offReplay();
        offState();
        offExplosion();
      };
      attached = { scene, controller, offReset };
      forget();
      scaleBeforeSlow = undefined;
      fillTargets(scene.friction.names);
      // The user's settings carry over to the new scene (overrides of sticks it has).
      for (const name of [...overrides.keys()]) {
        if (!scene.friction.names.includes(name)) overrides.delete(name);
      }
      applySettings();
      for (const c of controls) c.disabled = false;
      showFriction();
      showPokeSelected();
      showHolding();
    },
    update(dt) {
      // Sampling happens per state message (`sample`); this only times the threshold's refresh.
      if (attached) sinceHolding += dt;
    },
    poke(stick, point, direction) {
      const a = attached;
      // A replay shows recorded poses: a poke now would push the live scene out of sight (#181).
      if (!a || a.scene.replay.active) return false;
      const entry = a.scene.sticks.find((s) => s.stick === stick);
      if (!entry) return false;
      // `pokeStick` refuses these; refused here, the worker never sees them.
      const values = [point.x, point.y, point.z, direction.x, direction.y, direction.z];
      if (!values.every(Number.isFinite)) return false;
      // The worker applies it; `lastPoke` fills in when it says which segment took it.
      if (!a.scene.poke(stick, point, direction, pokeMilliNewtonSeconds())) return false;
      status.textContent = `Poked ${entry.name} with ${pokeMilliNewtonSeconds()} mN·s.`;
      return true;
    },
    get pokeToolOn() {
      return pokeToggle.checked;
    },
    setPokeTool(on) {
      if (pokeToggle.checked === on || pokeToggle.disabled) return;
      pokeToggle.checked = on;
      pokeToggle.dispatchEvent(new Event('change', { bubbles: true }));
    },
    say(text) {
      status.textContent = text;
    },
    get autoSlowMotion() {
      return slowToggle.checked;
    },
    get pokeStrength() {
      const min = Number(pokeInput.min);
      const max = Number(pokeInput.max);
      return max > min ? (pokeMilliNewtonSeconds() - min) / (max - min) : 0;
    },
    disable() {
      for (const c of controls) c.disabled = true;
      restoreButton.disabled = true;
      pokeSelectedButton.disabled = true;
      if (pokeToggle.checked) {
        pokeToggle.checked = false;
        options.onPokeToolChange(false);
      }
      attached?.offReset();
      attached = undefined;
    },
    hook: {
      get globalFriction() {
        return globalFriction;
      },
      get sticks() {
        const scene = attached?.scene;
        return scene
          ? scene.friction.names.map((name) => ({ name, friction: effective(scene, name) }))
          : [];
      },
      get holdingFriction() {
        return predicted;
      },
      get explosions() {
        return explosions;
      },
      get pokeToolOn() {
        return pokeToggle.checked;
      },
      get pokeImpulseMilliNewtonSeconds() {
        return pokeMilliNewtonSeconds();
      },
      get lastPoke() {
        return lastPoke;
      },
      poke(stickName, segmentIndex, direction = { x: 0, y: -1, z: 0 }) {
        const entry = attached?.scene.sticks.find((s) => s.name === stickName);
        const segment = entry?.stick.segmentPosition(segmentIndex);
        if (!entry || !segment) return false;
        return handle.poke(entry.stick, segment, direction);
      },
      segmentPosition(stickName, segmentIndex) {
        const entry = attached?.scene.sticks.find((s) => s.name === stickName);
        return entry?.stick.segmentPosition(segmentIndex);
      },
    },
  };
  return handle;
}

function requireElement<T extends Element>(selector: string, type: new () => T): T {
  const element = document.querySelector(selector);
  if (!(element instanceof type)) {
    throw new Error(`StickPhysics: ${selector} is missing from index.html`);
  }
  return element;
}
