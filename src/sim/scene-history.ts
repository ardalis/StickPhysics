/**
 * Undo/redo for immutable values such as a `SceneDescription` (#12). Headless and generic.
 *
 * Each {@link History.push} records a new present. Pushes that share a coalesce key with the
 * push right before them (typing digits into one field, or nudging one field repeatedly) replace
 * the present instead of adding an undo step, so one undo reverts the whole run of edits.
 */

/** Undo steps kept by default; older ones are dropped. */
export const DEFAULT_HISTORY_DEPTH = 100;

export class History<T> {
  private past: T[] = [];
  private future: T[] = [];
  private current: T;
  private lastKey: string | undefined;

  constructor(
    initial: T,
    private readonly depth = DEFAULT_HISTORY_DEPTH,
  ) {
    if (!Number.isInteger(depth) || depth < 1) {
      throw new RangeError(`History depth must be a positive integer, got ${depth}`);
    }
    this.current = initial;
  }

  get present(): T {
    return this.current;
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  /**
   * Makes `value` the present and clears the redo list. With the same `coalesceKey` as the
   * previous push, it replaces the present instead of adding an undo step.
   */
  push(value: T, coalesceKey?: string): void {
    if (coalesceKey === undefined || coalesceKey !== this.lastKey) {
      this.past.push(this.current);
      if (this.past.length > this.depth) this.past.shift();
    }
    this.current = value;
    this.future = [];
    this.lastKey = coalesceKey;
  }

  /** Steps back; returns the new present, or undefined if there was nothing to undo. */
  undo(): T | undefined {
    const previous = this.past.pop();
    if (previous === undefined) return undefined;
    this.future.push(this.current);
    this.current = previous;
    this.lastKey = undefined;
    return previous;
  }

  /** Steps forward again; returns the new present, or undefined if there was nothing to redo. */
  redo(): T | undefined {
    const next = this.future.pop();
    if (next === undefined) return undefined;
    this.past.push(this.current);
    this.current = next;
    this.lastKey = undefined;
    return next;
  }

  /**
   * Throws the present away (e.g. an edit that could not be applied), going back to the
   * previous value with no redo step. Returns the new present, or undefined if there was none.
   */
  discard(): T | undefined {
    const previous = this.past.pop();
    if (previous === undefined) return undefined;
    this.current = previous;
    this.lastKey = undefined;
    return previous;
  }

  /** Ends the current coalescing run, so the next push adds an undo step even with the same key. */
  breakCoalescing(): void {
    this.lastKey = undefined;
  }

  /** Forgets every undo and redo step, keeping `value` (default: the present) as the present. */
  clear(value: T = this.current): void {
    this.past = [];
    this.future = [];
    this.current = value;
    this.lastKey = undefined;
  }
}
