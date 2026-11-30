import { describe, expect, it } from 'vitest';
import { History } from './scene-history';

describe('History', () => {
  it('undoes and redoes pushes in order', () => {
    const h = new History('a');
    h.push('b');
    h.push('c');
    expect(h.present).toBe('c');
    expect(h.undo()).toBe('b');
    expect(h.undo()).toBe('a');
    expect(h.undo()).toBeUndefined();
    expect(h.present).toBe('a');
    expect(h.canUndo).toBe(false);
    expect(h.redo()).toBe('b');
    expect(h.redo()).toBe('c');
    expect(h.redo()).toBeUndefined();
    expect(h.canRedo).toBe(false);
  });

  it('a new push clears the redo steps', () => {
    const h = new History(0);
    h.push(1);
    h.push(2);
    h.undo();
    h.push(3);
    expect(h.canRedo).toBe(false);
    expect(h.undo()).toBe(1);
  });

  it('coalesces consecutive pushes with the same key into one undo step', () => {
    const h = new History('');
    h.push('1', 'height');
    h.push('12', 'height');
    h.push('120', 'height');
    h.push('120/5', 'yaw');
    expect(h.undo()).toBe('120');
    expect(h.undo()).toBe('');
    expect(h.canUndo).toBe(false);
  });

  it('does not coalesce across an undo or breakCoalescing()', () => {
    const h = new History(0);
    h.push(1, 'k');
    h.breakCoalescing();
    h.push(2, 'k');
    expect(h.undo()).toBe(1);
    h.push(5, 'k');
    h.push(6, 'k');
    expect(h.undo()).toBe(1);
  });

  it('keeps at most `depth` undo steps', () => {
    const h = new History(0, 3);
    for (let i = 1; i <= 5; i++) h.push(i);
    expect([h.undo(), h.undo(), h.undo(), h.undo()]).toEqual([4, 3, 2, undefined]);
  });

  it('discard() drops the present with no redo step, including a coalesced run', () => {
    const h = new History('a');
    h.push('b');
    h.push('b1', 'k');
    h.push('b12', 'k');
    expect(h.discard()).toBe('b');
    expect(h.canRedo).toBe(false);
    expect(h.discard()).toBe('a');
    expect(h.discard()).toBeUndefined();
    expect(h.present).toBe('a');
  });

  it('clear() forgets every step', () => {
    const h = new History(0);
    h.push(1);
    h.undo();
    h.clear(9);
    expect(h.present).toBe(9);
    expect(h.canUndo || h.canRedo).toBe(false);
  });

  it('rejects a non-positive depth', () => {
    expect(() => new History(0, 0)).toThrow(RangeError);
  });
});
