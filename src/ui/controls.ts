import { DEFAULT_SURFACE, SURFACES, isSurfaceId, type SurfaceId } from '../sim/ground';
import { STANDARD_GRAVITY_SI } from '../sim/units';
import { GRAVITY_PRESETS, gravityForPreset, gravityPresetFor } from './gravity-presets';

/**
 * The scene settings panel in `index.html`: ground surface, gravity (m/s², the UI's unit; Earth
 * and Moon presets, #190), and a camera reset. Physics settings stay disabled until the engine has loaded.
 * (The full simulation controls, play/pause/time scale, are #11.)
 */
export interface ControlsCallbacks {
  onSurfaceChange(surface: SurfaceId): void;
  /** Gravity magnitude, m/s² (validated: finite and in the input's range). */
  onGravityChange(metresPerSecondSq: number): void;
  onResetView(): void;
}

export interface ControlsHandle {
  /** Enables the physics settings once a scene exists to apply them to. */
  enablePhysics(): void;
  /** Shows a message in the status line, leaving the settings as they are. */
  showNotice(message: string): void;
  /**
   * Disables the physics settings and clears the status line, while the simulation is stopped
   * (#126: the recovery panel says why, once).
   */
  disablePhysics(): void;
  readonly surface: SurfaceId;
  readonly gravitySI: number;
  /**
   * Shows these settings without calling back (a loaded configuration, #16: the caller rebuilds
   * the scene with them). The values must be valid.
   */
  setSettings(surface: SurfaceId, gravitySI: number): void;
}

export const GROUND_COLORS: Readonly<Record<SurfaceId, number>> = Object.freeze({
  table: 0xe4ddd0,
  'wood-floor': 0xb98a5a,
  carpet: 0x7d8a99,
});

export function bindControls(callbacks: ControlsCallbacks): ControlsHandle {
  const surfaceSelect = requireElement('#surface', HTMLSelectElement);
  const gravityPreset = requireElement('#gravity-preset', HTMLSelectElement);
  const gravityInput = requireElement('#gravity', HTMLInputElement);
  const gravityError = requireElement('#gravity-error', HTMLParagraphElement);
  const resetViewButton = requireElement('#reset-view', HTMLButtonElement);
  const status = requireElement('#status', HTMLParagraphElement);

  surfaceSelect.replaceChildren(
    ...Object.values(SURFACES).map(
      (s) => new Option(s.label, s.id, false, s.id === DEFAULT_SURFACE),
    ),
  );
  gravityPreset.replaceChildren(...GRAVITY_PRESETS.map((p) => new Option(p.label, p.id)));
  gravityPreset.value = gravityPresetFor(STANDARD_GRAVITY_SI);
  gravityInput.value = String(STANDARD_GRAVITY_SI);

  let surface: SurfaceId = DEFAULT_SURFACE;
  let gravitySI = STANDARD_GRAVITY_SI;

  surfaceSelect.addEventListener('change', () => {
    if (!isSurfaceId(surfaceSelect.value)) return;
    surface = surfaceSelect.value;
    callbacks.onSurfaceChange(surface);
  });

  gravityInput.addEventListener('change', () => {
    const value = gravityInput.valueAsNumber;
    const min = Number(gravityInput.min);
    const max = Number(gravityInput.max);
    const valid = Number.isFinite(value) && value >= min && value <= max;
    gravityInput.setAttribute('aria-invalid', String(!valid));
    gravityError.hidden = valid;
    // An invalid entry shows Custom, so Earth or Moon can be picked again to recover.
    gravityPreset.value = valid ? gravityPresetFor(value) : 'custom';
    if (!valid) return;
    gravitySI = value;
    callbacks.onGravityChange(value);
  });

  gravityPreset.addEventListener('change', () => {
    const value = gravityForPreset(gravityPreset.value);
    // Custom names a typed value; picking it leaves the gravity as it is.
    if (value === undefined) return;
    gravityInput.value = String(value);
    gravityInput.setAttribute('aria-invalid', 'false');
    gravityError.hidden = true;
    if (value === gravitySI) return;
    gravitySI = value;
    callbacks.onGravityChange(value);
  });

  resetViewButton.addEventListener('click', () => callbacks.onResetView());

  return {
    enablePhysics() {
      surfaceSelect.disabled = false;
      gravityPreset.disabled = false;
      gravityInput.disabled = false;
      status.textContent = '';
      status.hidden = true;
    },
    showNotice(message) {
      status.hidden = false;
      status.textContent = message;
    },
    disablePhysics() {
      surfaceSelect.disabled = true;
      gravityPreset.disabled = true;
      gravityInput.disabled = true;
      status.textContent = '';
      status.hidden = true;
    },
    get surface() {
      return surface;
    },
    get gravitySI() {
      return gravitySI;
    },
    setSettings(newSurface, newGravity) {
      surface = newSurface;
      gravitySI = newGravity;
      surfaceSelect.value = newSurface;
      gravityInput.value = String(newGravity);
      gravityPreset.value = gravityPresetFor(newGravity);
      gravityInput.setAttribute('aria-invalid', 'false');
      gravityError.hidden = true;
    },
  };
}

function requireElement<T extends Element>(selector: string, type: new () => T): T {
  const element = document.querySelector(selector);
  if (!(element instanceof type)) {
    throw new Error(`StickPhysics: ${selector} not found`);
  }
  return element;
}
