// Vitest setup file (see `test.setupFiles` in vite.config.ts): instantiates the Jolt WASM module
// before any test in the file runs, so tests can call `getJolt()` / `new PhysicsWorld()`
// synchronously. Vitest isolates modules per test file, so this runs once per file, not per test.
import { loadJolt } from '../jolt';

await loadJolt();
