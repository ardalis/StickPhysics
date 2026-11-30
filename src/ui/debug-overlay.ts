import type { SimStats } from '../sim/sim-controller';
import { energyFromSim } from '../sim/units';

/**
 * The debug overlay (#11): FPS (frames drawn per second, or "idle"; the scene renders on demand,
 * #44), sim time and speed, body and contact counts, and total kinetic
 * and elastic energy. Elastic energy shows "n/a" when no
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
  ];
}

/** Frames drawn per second as a whole number; "idle" when it rounds to 0 (#44). */
function formatRenderRate(fps: number | undefined): string {
  if (fps === undefined) return '—';
  const rounded = Math.round(fps);
  return rounded > 0 ? String(rounded) : 'idle';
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
 * (contact counting) while nobody is looking.
 */
export function createDebugOverlay(
  root: HTMLElement,
  onVisibilityChange?: (visible: boolean) => void,
): DebugOverlayHandle {
  const list = document.createElement('dl');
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
  root.replaceChildren(list);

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
