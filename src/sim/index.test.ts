import { describe, expect, it } from 'vitest';

describe('sim module', () => {
  it('loads in a headless environment with no DOM', async () => {
    expect(typeof globalThis.document).toBe('undefined');
    expect(typeof globalThis.window).toBe('undefined');

    await expect(import('./index')).resolves.toBeDefined();
  });
});
