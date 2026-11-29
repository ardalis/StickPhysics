import * as THREE from 'three';

export interface SceneHandle {
  dispose(): void;
}

/**
 * Placeholder Three.js scene: a ground plane, lights, and a camera that tracks the canvas size.
 * Issue #7 replaces this with the real scene, camera controls, and the physics loop.
 * Rendering reads simulation state; it never owns it (see `src/sim`).
 */
export function createScene(canvas: HTMLCanvasElement): SceneHandle {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xf2efe9);

  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
  camera.position.set(4, 3, 6);
  camera.lookAt(0, 0, 0);

  scene.add(new THREE.HemisphereLight(0xffffff, 0x8d7b68, 1.5));
  const sun = new THREE.DirectionalLight(0xffffff, 2);
  sun.position.set(5, 10, 4);
  scene.add(sun);

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(20, 20),
    new THREE.MeshStandardMaterial({ color: 0xd9d2c5 }),
  );
  ground.rotation.x = -Math.PI / 2;
  scene.add(ground);
  scene.add(new THREE.GridHelper(20, 20, 0x9a8f80, 0xbfb6a8));

  const render = () => renderer.render(scene, camera);

  const resize = () => {
    const { clientWidth: width, clientHeight: height } = canvas;
    if (width === 0 || height === 0) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    render();
  };

  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();

  return {
    dispose() {
      observer.disconnect();
      renderer.dispose();
    },
  };
}
