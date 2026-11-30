import { DEFAULT_SURFACE, SURFACES, isSurfaceId, type SurfaceId } from '../sim/ground';
import { STANDARD_GRAVITY_SI } from '../sim/units';

/**
 * The scene settings panel in `index.html`: ground surface, gravity (m/s², the UI's unit), and
 * a camera reset. Physics settings stay disabled until the engine has loaded.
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
  readonly surface: SurfaceId;
  readonly gravitySI: number;
}

export const GROUND_COLORS: Readonly<Record<SurfaceId, number>> = Object.freeze({
  table: 0xe4ddd0,
  'wood-floor': 0xb98a5a,
  carpet: 0x7d8a99,
});

export function bindControls(callbacks: ControlsCallbacks): ControlsHandle {
  const surfaceSelect = requireElement('#surface', HTMLSelectElement);
  const gravityInput = requireElement('#gravity', HTMLInputElement);
  const resetViewButton = requireElement('#reset-view', HTMLButtonElement);

  surfaceSelect.replaceChildren(
    ...Object.values(SURFACES).map(
      (s) => new Option(s.label, s.id, false, s.id === DEFAULT_SURFACE),
    ),
  );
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
    if (!valid) return;
    gravitySI = value;
    callbacks.onGravityChange(value);
  });

  resetViewButton.addEventListener('click', () => callbacks.onResetView());

  return {
    enablePhysics() {
      surfaceSelect.disabled = false;
      gravityInput.disabled = false;
    },
    get surface() {
      return surface;
    },
    get gravitySI() {
      return gravitySI;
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
