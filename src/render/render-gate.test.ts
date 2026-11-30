import { describe, expect, it } from 'vitest';
import { RenderGate } from './render-gate';

describe('RenderGate', () => {
  it('draws the first frame, then nothing until something changes', () => {
    const gate = new RenderGate();
    expect(gate.consume()).toBe(true);
    expect(gate.consume()).toBe(false);
    expect(gate.consume()).toBe(false);
    expect(gate.drawnFrames).toBe(1);
  });

  it('draws once for any number of requests before a frame', () => {
    const gate = new RenderGate();
    gate.consume();
    gate.request();
    gate.request();
    expect(gate.pending).toBe(true);
    expect(gate.consume()).toBe(true);
    expect(gate.consume()).toBe(false);
    expect(gate.drawnFrames).toBe(2);
  });

  it('draws when the noted state key changes, not when it repeats', () => {
    const gate = new RenderGate();
    gate.noteState('0:0');
    expect(gate.consume()).toBe(true);
    gate.noteState('0:0');
    expect(gate.consume()).toBe(false);
    gate.noteState('1:0'); // the sim stepped
    expect(gate.consume()).toBe(true);
    gate.noteState('1:1'); // a press point was removed while paused
    expect(gate.consume()).toBe(true);
    gate.noteState('1:1');
    expect(gate.consume()).toBe(false);
  });

  it('keeps a request made with an unchanged key', () => {
    const gate = new RenderGate();
    gate.noteState('5:0');
    gate.consume();
    gate.request(); // e.g. a reset back to the frame already drawn
    gate.noteState('5:0');
    expect(gate.consume()).toBe(true);
  });
});
