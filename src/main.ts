import { loadPhysics } from './physics-loader';
import { createScene } from './render/scene';

const canvas = document.querySelector<HTMLCanvasElement>('#scene');
if (!canvas) {
  throw new Error('StickPhysics: #scene canvas not found');
}

try {
  createScene(canvas);
} catch (error) {
  // Most likely WebGL is unavailable or disabled. Show a readable message instead of a blank page.
  console.error(error);
  const message = document.createElement('p');
  message.className = 'fallback';
  message.setAttribute('role', 'alert');
  message.textContent =
    'StickPhysics could not start 3D rendering. Your browser or device may not support WebGL.';
  canvas.replaceWith(message);
}

// The physics engine is not used yet (the physics loop is #7); loading it here proves the
// WASM resolves under the deployed base path. Failures are logged, not fatal.
loadPhysics().catch((error: unknown) => {
  console.error('StickPhysics: failed to load the physics engine', error);
});
