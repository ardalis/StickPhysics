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
 * `ExplosionDetector` (all headless and tested in `src/sim/`).
 */
import { readContacts, summarizeFriction } from '../sim/contact-forces';
import type { DemoScene } from '../sim/demo-scene';
import { totalKineticEnergy } from '../sim/energy';
import { isInWorld } from '../sim/ground';
import { DEFAULT_EXPLOSION_OPTIONS, ExplosionDetector } from '../sim/explosion';
import { MAX_STICK_FRICTION } from '../sim/friction-control';
import { normalizeVec3, scaleVec3, type Vec3 } from '../sim/math';
import { pokeStick } from '../sim/poke';
import type { SimController } from '../sim/sim-controller';
import type { SegmentedStick } from '../sim/stick-body';
import { impulseToSim } from '../sim/units';
import type { TriggersTestHook } from '../test-hook';
import { WOVEN_BOMB_RELOADING, wovenBombOutcomeMessage } from './settle-format';

/** The time scale slow motion switches to when an explosion is detected. */
export const EXPLOSION_TIME_SCALE = 0.1;
/** How often the predicted holding threshold is re-read, s (one contact-cache read each). */
const HOLDING_REFRESH_SECONDS = 0.5;

export interface TriggerPanelOptions {
  /** The poke tool was turned on (true) or off: the 3D view should start or stop poking. */
  onPokeToolChange(on: boolean): void;
  /** The time scale changed (slow motion on explosion): the playback panel should show it. */
  playbackChanged(): void;
  onError(error: unknown): void;
}

export interface TriggerPanelHandle {
  /** Hands over the scene just built (and its controller), or none. Applies the friction settings. */
  attach(scene: DemoScene, controller: SimController): void;
  /** Call once per display frame after stepping, with the elapsed wall time, s. */
  update(dtSeconds: number): void;
  /**
   * Pokes `stick` at `point` (cm) along `direction` with the set impulse: what a click in the 3D
   * view does. Returns whether it poked (false if the stick is not in the scene or is held).
   */
  poke(stick: SegmentedStick, point: Vec3, direction: Vec3): boolean;
  readonly pokeToolOn: boolean;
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
  let attached: { scene: DemoScene; controller: SimController; offReset: () => void } | undefined;
  const detector = new ExplosionDetector();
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
   * ended (armed, or given up as unsettled, #84).
   */
  const loading = (scene: DemoScene) => scene.weave?.phase === 'loading';
  const applySettings = (scene: DemoScene) => {
    const hold = loading(scene);
    scene.friction.copyFrom({
      global: hold ? undefined : globalFriction,
      overrideEntries: () => (hold ? [] : [...overrides.entries()]),
    });
  };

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
    const f = attached?.scene.friction;
    const name = selected();
    const value = !f
      ? (globalFriction ?? Number(frictionInput.value))
      : name
        ? f.effective(name)
        : (f.global ??
          (f.names[0] !== undefined ? f.base(f.names[0]) : Number(frictionInput.value)));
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
    pokeSelectedButton.disabled = !attached || selected() === undefined;
  };
  targetSelect.addEventListener('change', () => {
    showFriction();
    showPokeSelected();
  });

  frictionInput.addEventListener('input', () =>
    run(() => {
      const f = attached?.scene.friction;
      if (!f) return;
      const value = frictionInput.valueAsNumber;
      const name = selected();
      if (name) overrides.set(name, value);
      else globalFriction = value;
      if (attached && loading(attached.scene)) {
        status.textContent =
          'The bomb is still loading; the new friction applies once it is armed.';
      } else if (name) {
        f.setOverride(name, value);
      } else {
        f.setGlobal(value);
      }
      showFriction();
    }),
  );

  restoreButton.addEventListener('click', () =>
    run(() => {
      const name = selected();
      if (name) overrides.delete(name);
      else globalFriction = undefined;
      if (attached) applySettings(attached.scene);
      showFriction();
      status.textContent = name
        ? `${name} has its own friction again.`
        : 'Every stick has its own friction again.';
    }),
  );

  pokeToggle.addEventListener('change', () => options.onPokeToolChange(pokeToggle.checked));
  pokeInput.addEventListener('input', showPoke);
  slowToggle.addEventListener('change', () => {
    detector.reset();
    // Sample the current frame again (see `sample`): while the toggle was off it was sampled
    // without the detector, which would otherwise wait for the next frame to arm.
    sampledFrame = -1;
  });
  // The keyboard route to a poke: the selected stick, at its middle segment, straight down.
  pokeSelectedButton.addEventListener('click', () => {
    const entry = attached?.scene.sticks.find((s) => s.name === selected());
    if (!entry) return;
    const middle = entry.stick.segments[Math.floor(entry.stick.segments.length / 2)]!;
    handle.poke(entry.stick, middle.position(), { x: 0, y: -1, z: 0 });
  });
  showPoke();

  const controls = [targetSelect, frictionInput, pokeToggle, pokeInput];
  const forget = () => {
    detector.reset();
    predicted = undefined;
    holdingFrame = -1;
    sampledFrame = -1;
    sinceHolding = HOLDING_REFRESH_SECONDS;
  };

  /**
   * Samples the current simulated frame once: the explosion detector, and the holding friction
   * readout while the scene is at rest. Runs every display frame (see `update`); an idle, paused
   * page samples nothing new. A poke samples first too (#108), so the detector sees the state it
   * pokes. Otherwise a poke made before the next display frame (right after a Reset, or at a low
   * frame rate) would leave the detector unarmed, and the bomb would go off unnoticed.
   */
  const sample = () => {
    const a = attached;
    if (!a) return;
    const { scene, controller } = a;
    const frame = scene.world.frameCount;
    if (frame === sampledFrame || scene.sticks.length === 0) return;
    sampledFrame = frame;
    // A stick that fell off the ground (#83) keeps speeding up: leave it out, or the scene
    // would never count as quiet again.
    const ke = totalKineticEnergy(scene.bodies.map((b) => b.body).filter(isInWorld));
    if (slowToggle.checked) {
      const elastic = scene.sticks.reduce((sum, s) => sum + s.stick.elasticEnergy(), 0);
      if (detector.update(ke, elastic) && controller.timeScale > EXPLOSION_TIME_SCALE) {
        scaleBeforeSlow = controller.timeScale;
        controller.timeScale = EXPLOSION_TIME_SCALE;
        options.playbackChanged();
        status.textContent = `Explosion! Slow motion ${EXPLOSION_TIME_SCALE.toFixed(2)}× (Reset returns to normal speed).`;
      }
    }
    // The threshold means something only while the structure is at rest.
    const quiet = ke <= DEFAULT_EXPLOSION_OPTIONS.quietEnergy;
    if (!quiet && predicted !== undefined) {
      predicted = undefined;
      showHolding();
    }
    if (quiet && sinceHolding >= HOLDING_REFRESH_SECONDS && frame !== holdingFrame && frame > 0) {
      sinceHolding = 0;
      holdingFrame = frame;
      predicted = summarizeFriction(readContacts(scene.world)).holdingFriction;
      showHolding();
    }
  };

  const handle: TriggerPanelHandle = {
    attach(scene, controller) {
      attached?.offReset();
      // Whether the status line says the bomb did not come to rest (#84), until a Reset reloads it.
      let unsettledShown = false;
      const offResetListener = controller.onReset(() => {
        forget();
        // The weave loader (bound before this) has re-applied its phase: loading means own μ.
        applySettings(scene);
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
        applySettings(scene);
        if (!outcome.settled) {
          const fastest =
            outcome.fastestStick === undefined ? undefined : scene.sticks[outcome.fastestStick];
          status.textContent = wovenBombOutcomeMessage(outcome, fastest?.name);
          unsettledShown = true;
        }
      });
      const offReset = () => {
        offResetListener();
        offArmed?.();
      };
      attached = { scene, controller, offReset };
      forget();
      scaleBeforeSlow = undefined;
      fillTargets(scene.friction.names);
      // The user's settings carry over to the new scene (overrides of sticks it has).
      for (const name of [...overrides.keys()]) {
        if (!scene.friction.names.includes(name)) overrides.delete(name);
      }
      applySettings(scene);
      for (const c of controls) c.disabled = false;
      showFriction();
      showPokeSelected();
      showHolding();
    },
    update(dt) {
      if (!attached) return;
      sinceHolding += dt;
      sample();
    },
    poke(stick, point, direction) {
      const a = attached;
      if (!a) return false;
      const entry = a.scene.sticks.find((s) => s.stick === stick);
      if (!entry || stick.isRemoved || stick.held) return false;
      const impulse = scaleVec3(
        normalizeVec3(direction, { x: 0, y: -1, z: 0 }),
        impulseToSim(pokeMilliNewtonSeconds() / 1000),
      );
      let result: ReturnType<typeof pokeStick> | undefined;
      run(() => {
        // The state before the push, if no display frame has sampled it yet (see `sample`).
        sample();
        result = pokeStick(stick, point, impulse);
      });
      if (!result) return false;
      lastPoke = { stick: entry.name, segment: result.segmentIndex };
      status.textContent = `Poked ${entry.name} with ${pokeMilliNewtonSeconds()} mN·s.`;
      return true;
    },
    get pokeToolOn() {
      return pokeToggle.checked;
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
        const f = attached?.scene.friction;
        return f ? f.names.map((name) => ({ name, friction: f.effective(name) })) : [];
      },
      get holdingFriction() {
        return predicted;
      },
      get explosions() {
        return detector.explosions;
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
        const segment = entry?.stick.segments[segmentIndex];
        if (!entry || !segment) return false;
        return handle.poke(entry.stick, segment.position(), direction);
      },
      segmentPosition(stickName, segmentIndex) {
        const entry = attached?.scene.sticks.find((s) => s.name === stickName);
        return entry?.stick.segments[segmentIndex]?.position();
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
