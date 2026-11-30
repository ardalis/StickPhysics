/**
 * Calls `onFrame(dtSeconds)` once per display frame via `requestAnimationFrame`. This is the only
 * place that touches the frame clock; the physics loop (`sim/loop.ts`) only sees elapsed time.
 * Returns a function that stops the loop.
 */
export function startFrameDriver(onFrame: (dtSeconds: number) => void): () => void {
  let handle = 0;
  let last: number | undefined;
  const frame = (timestampMs: number) => {
    handle = requestAnimationFrame(frame);
    const dt = last === undefined ? 0 : (timestampMs - last) / 1000;
    last = timestampMs;
    onFrame(dt);
  };
  handle = requestAnimationFrame(frame);
  return () => cancelAnimationFrame(handle);
}

/** Monotonic wall clock in seconds, for the physics loop's per-frame budget. */
export const nowSeconds = (): number => performance.now() / 1000;
