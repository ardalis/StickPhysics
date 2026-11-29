import { describe, expect, it } from 'vitest';

describe('sim module', () => {
  it('loads in a headless environment with no DOM', async () => {
    expect('document' in globalThis).toBe(false);
    expect('window' in globalThis).toBe(false);

    await expect(import('./index')).resolves.toBeDefined();
  });
});
