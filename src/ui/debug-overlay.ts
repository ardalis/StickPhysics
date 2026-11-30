import type { SimStats, StabilityReport } from '../sim/sim-controller';
import { energyFromSim } from '../sim/units';

/**
 * The debug overlay (#11): FPS (frames drawn per second, or "idle"; the scene renders on demand,
 * #44), sim time and speed, body and contact counts, total kinetic and elastic energy, and
 * stability (#13): whether the structure has settled, and how close its contacts are to slipping
 * (the highest |F_t| / (μ·F_n), and how many are at 0.9 or more). Elastic energy shows "n/a" when no
 * `ElasticEnergySource` is set on the `SimController`; the app sums its sticks' bending energy.
 *
 * Not a live region: values change several times a second and would flood a screen reader.
 * Screen-reader users can read it on demand. Updates are throttled to {@link UPDATE_SECONDS}.
 */

export const UPDATE_SECONDS = 0.25;

export interface OverlayRow {
  readonly id: string;
  readonly label: string;
  readonly value: string;
}

/** Formats the overlay rows. Pure, for unit tests. Energies are shown in mJ. */
export function formatOverlayRows(
  stats: SimStats | undefined,
  fps: number | undefined,
): OverlayRow[] {
  const dash = '—';
  return [
    // The render rate (#44): frames drawn per second; "idle" when nothing needed drawing.
    { id: 'fps', label: 'FPS', value: formatRenderRate(fps) },
    { id: 'time', label: 'Sim time', value: stats ? `${stats.time.toFixed(3)} s` : dash },
    {
      id: 'speed',
      label: 'Sim speed',
      value: stats
        ? stats.playing
          ? `${stats.simSpeed.toFixed(2)}×${stats.isBehind ? ' (behind)' : ''}`
          : 'paused'
        : dash,
    },
    { id: 'bodies', label: 'Bodies', value: stats ? String(stats.bodyCount) : dash },
    {
      id: 'contacts',
      label: 'Contacts',
      value: stats?.contactCount === undefined ? dash : String(stats.contactCount),
    },
    {
      id: 'kinetic',
      label: 'Kinetic energy',
      value: stats ? formatMillijoules(stats.kineticEnergy) : dash,
    },
    {
      id: 'elastic',
      label: 'Elastic energy',
      value: stats
        ? stats.elasticEnergy === undefined
          ? 'n/a'
          : formatMillijoules(stats.elasticEnergy)
        : dash,
    },
    { id: 'settled', label: 'Settled', value: formatSettled(stats?.stability) },
    { id: 'friction', label: 'Friction use', value: formatFriction(stats?.stability) },
    { id: 'holding', label: 'Holds down to', value: formatHolding(stats?.stability) },
  ];
}

/** Frames drawn per second as a whole number; "idle" when it rounds to 0 (#44). */
function formatRenderRate(fps: number | undefined): string {
  if (fps === undefined) return '—';
  const rounded = Math.round(fps);
  return rounded > 0 ? String(rounded) : 'idle';
}

/**
 * "yes (2.3 s)" once settled; "settling" while everything is slow but not yet for the settle
 * time (or before the first tracked step); "no (1.2 mm/s)" with the fastest body's speed.
 */
export function formatSettled(stability: StabilityReport | undefined): string {
  if (!stability) return '—';
  if (stability.settled) return `yes (${stability.restingFor.toFixed(1)} s)`;
  if (stability.maxSpeed <= stability.restSpeed) return 'settling';
  return `no (${formatSpeed(stability.maxSpeed)})`;
}

/** "max 0.35", plus "· 2 near slip" when any loaded contact is at 0.9 of its limit or more. */
export function formatFriction(stability: StabilityReport | undefined): string {
  if (!stability) return '—';
  const f = stability.friction;
  if (f.loadedContacts === 0) return 'no contacts';
  const near = f.nearSlipping > 0 ? ` · ${f.nearSlipping} near slip` : '';
  return `max ${f.maxUtilization.toFixed(2)}${near}`;
}

/**
 * The predicted holding threshold (#15): "μ 0.15", the lowest stick friction at which every
 * loaded contact would still hold; "—" when nothing needs friction.
 */
export function formatHolding(stability: StabilityReport | undefined): string {
  const h = stability?.friction.holdingFriction;
  if (h === undefined || !(h > 0)) return '—';
  return Number.isFinite(h) ? `μ ${h.toFixed(2)}` : 'no friction holds it';
}

/** Sim speed (cm/s) → "1.2 mm/s" (two significant figures) or "0.310 m/s" (three). */
export function formatSpeed(cmPerSecond: number): string {
  const mm = cmPerSecond * 10;
  return mm >= 100 ? `${(mm / 1000).toPrecision(3)} m/s` : `${mm.toPrecision(2)} mm/s`;
}

/** Smallest energy shown as a number, mJ; below it (e.g. resting jitter) shows "< 0.001 mJ". */
const MIN_SHOWN_MILLIJOULES = 0.001;

/** Sim energy → "1.23 mJ" (three significant figures, never exponent notation). */
export function formatMillijoules(simEnergy: number): string {
  const mJ = energyFromSim(simEnergy) * 1000;
  if (mJ === 0) return '0 mJ';
  if (Math.abs(mJ) < MIN_SHOWN_MILLIJOULES) return `< ${MIN_SHOWN_MILLIJOULES} mJ`;
  return `${Number(mJ.toPrecision(3))} mJ`;
}

export interface DebugOverlayHandle {
  readonly visible: boolean;
  setVisible(visible: boolean): void;
  /**
   * Called once per display frame with its duration; redraws at most every
   * {@link UPDATE_SECONDS}, and only while visible.
   */
  update(
    dtSeconds: number,
    read: () => { stats: SimStats | undefined; fps: number | undefined },
  ): void;
}

/**
 * Builds the overlay in `root`. `onVisibilityChange` lets the app turn off costly measurements
 * (contact counting) while nobody is looking. With `onClose`, the overlay gets a Close button
 * (#117), shown on phones only (mobile.css), where the overlay's toggle is in the closed drawer;
 * `onClose` turns the overlay off the way its toggle does.
 */
export function createDebugOverlay(
  root: HTMLElement,
  onVisibilityChange?: (visible: boolean) => void,
  onClose?: () => void,
): DebugOverlayHandle {
  const list = document.createElement('dl');
  // Close after the readout: its place on screen (the overlay's top-right corner) and in the
  // reading and focus order.
  const children: HTMLElement[] = [list];
  if (onClose) {
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'debug-overlay-close';
    close.setAttribute('aria-label', 'Close debug overlay');
    const mark = document.createElement('span');
    mark.setAttribute('aria-hidden', 'true');
    mark.textContent = '✕';
    close.append(mark);
    close.addEventListener('click', onClose);
    children.push(close);
  }
  const cells = new Map<string, HTMLElement>();
  for (const row of formatOverlayRows(undefined, undefined)) {
    const term = document.createElement('dt');
    term.textContent = row.label;
    const value = document.createElement('dd');
    value.dataset.stat = row.id;
    value.textContent = row.value;
    cells.set(row.id, value);
    list.append(term, value);
  }
  root.replaceChildren(...children);

  let sinceUpdate = Infinity;
  const handle: DebugOverlayHandle = {
    get visible() {
      return !root.hidden;
    },
    setVisible(visible) {
      root.hidden = !visible;
      sinceUpdate = Infinity; // redraw on the next frame, not up to 0.25 s later
      onVisibilityChange?.(visible);
    },
    update(dtSeconds, read) {
      if (root.hidden) return;
      sinceUpdate += Number.isFinite(dtSeconds) && dtSeconds > 0 ? dtSeconds : 0;
      if (sinceUpdate < UPDATE_SECONDS) return;
      sinceUpdate = 0;
      const { stats, fps } = read();
      for (const row of formatOverlayRows(stats, fps)) {
        const cell = cells.get(row.id);
        if (cell && cell.textContent !== row.value) cell.textContent = row.value;
      }
    },
  };
  return handle;
}
