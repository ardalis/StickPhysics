/**
 * Touch picking (#117): a fingertip covers far more than a mouse pointer's hot spot, so small
 * targets in the 3D view (press points, the builder's gizmo handles) are hard to hit by touch.
 * A touch press also tries rays a little way off the touch point, nearest first, so anything within
 * {@link TOUCH_PICK_RADIUS_PX} of the finger counts, at any zoom. A mouse or pen keeps the one
 * exact ray. Pure, for unit tests: the scene aims the rays and reads the hits.
 */

/** Half the 44 px minimum touch target (WCAG 2.5.5): a target within this of the finger is hit. */
export const TOUCH_PICK_RADIUS_PX = 22;
/**
 * Most CSS px between neighbouring rays on a ring: a target 5 px across (a 3 mm press point seen
 * from afar) cannot fall between two. Each touch press casts about 50 rays, so callers cast them
 * only at small targets (a few meshes), never at every stick.
 */
const RAY_SPACING_PX = 5;
/** Rings at these fractions of the radius, so the nearest target wins over a farther one. */
const RING_FRACTIONS = [1 / 3, 2 / 3, 1];

export interface PickOffset {
  readonly dx: number;
  readonly dy: number;
}

/**
 * Offsets from the pointer to try, in CSS px, nearest first: the pointer itself, then for touch
 * rings out to {@link TOUCH_PICK_RADIUS_PX}. Each ring is turned by half a step from the last, so
 * the rays spread evenly.
 */
export function pickOffsets(pointerType: string): readonly PickOffset[] {
  return pointerType === 'touch' ? TOUCH_OFFSETS : EXACT;
}

const EXACT: readonly PickOffset[] = [{ dx: 0, dy: 0 }];

const TOUCH_OFFSETS: readonly PickOffset[] = (() => {
  const offsets: PickOffset[] = [{ dx: 0, dy: 0 }];
  RING_FRACTIONS.forEach((fraction, ring) => {
    const r = fraction * TOUCH_PICK_RADIUS_PX;
    const rays = Math.ceil((2 * Math.PI * r) / RAY_SPACING_PX);
    for (let i = 0; i < rays; i++) {
      const angle = ((i + (ring % 2) / 2) / rays) * 2 * Math.PI;
      offsets.push({ dx: r * Math.cos(angle), dy: r * Math.sin(angle) });
    }
  });
  return offsets;
})();

/**
 * The first hit of `pick` over {@link pickOffsets} around (`x`, `y`): `pick` aims at a point (CSS
 * px) and returns what is there, if anything.
 */
export function pickNear<T>(
  x: number,
  y: number,
  pointerType: string,
  pick: (x: number, y: number) => T | undefined,
): T | undefined {
  for (const { dx, dy } of pickOffsets(pointerType)) {
    const hit = pick(x + dx, y + dy);
    if (hit !== undefined) return hit;
  }
  return undefined;
}
