import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { Quat, Vec3 } from '../sim/math';
import type { StickSimParameters } from '../sim/stick-mapping';
import { lengthFromSim } from '../sim/units';
import {
  StickCurve,
  buildStickMeshTemplate,
  deformStickMesh,
  type PoseLike,
  type StickMeshTemplate,
} from './stick-curve';

/**
 * The Three.js scene: ground, lights with shadows, an orbit camera, and meshes that mirror
 * simulation bodies.
 *
 * Rendering reads simulation state; it never owns it. The scene is in **metres**, while the
 * simulation is in centimetres (ADR 001 §3), so every sim length goes through {@link simToRender}
 * here. Only `sim/units` and `sim/math` types are imported, which keeps the lazy-loaded Jolt
 * chunk out of the initial bundle.
 */

/** Anything with a sim-space pose (a `SimBody` fits). */
export interface PoseSource {
  position(): Vec3;
  rotation(): Quat;
}

/** Anything that reports its segments' sim-space poses (a `SegmentedStick` fits). */
export interface StickPoseSource {
  segmentPoses(): readonly PoseLike[];
}

/** The parts of the stick mapping (#8) a stick mesh needs. */
export type StickViewParameters = Pick<
  StickSimParameters,
  'length' | 'segmentLength' | 'segmentHalfExtents' | 'endRadius'
>;

export interface StickViewHandle {
  /** Removes the mesh from the scene and disposes it. Safe to call more than once. */
  remove(): void;
}

export interface SceneHandle {
  /** Adds a box mesh that follows `source` on every {@link render}. Sizes are sim units (cm). */
  addBoxView(source: PoseSource, halfExtentsSim: Vec3, color?: THREE.ColorRepresentation): void;
  /**
   * Adds a smooth, rounded-end stick mesh that bends with `source`'s segments on every
   * {@link render} (no segment seams). Sizes are sim units (cm), from `mapStickToSim`.
   * Returns a handle that removes the mesh and frees its GPU resources (e.g. when the stick is
   * rebuilt with a new definition, #24).
   */
  addStickView(
    source: StickPoseSource,
    params: StickViewParameters,
    color?: THREE.ColorRepresentation,
  ): StickViewHandle;
  /** Sets the ground's colour (e.g. per surface preset). */
  setGroundColor(color: THREE.ColorRepresentation): void;
  /** Returns the camera to its starting position and target. */
  resetView(): void;
  /** Current camera position and orbit target, render units (m). */
  cameraPose(): { position: Vec3; target: Vec3 };
  /** Copies body poses from the simulation, updates the camera controls, and draws. */
  render(): void;
  dispose(): void;
}

/** Sim length (cm) → render length (m). */
export const simToRender = (simLength: number): number => lengthFromSim(simLength);

/** Visible ground size, m. Matches the sim's 200 × 200 cm slab. */
const GROUND_SIZE = 2;
/** Initial camera position and target, m: looking down at a stick-sized work area. */
const CAMERA_START = new THREE.Vector3(0.22, 0.16, 0.28);
const CAMERA_TARGET = new THREE.Vector3(0, 0.01, 0);

/** Zoom factor per + / − key press. */
const KEY_ZOOM_STEP = 1.15;

export const STICK_COLOR = 0xd8b27c; // birch

export function createScene(canvas: HTMLCanvasElement): SceneHandle {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xf2efe9);

  const camera = new THREE.PerspectiveCamera(40, 1, 0.005, 20);
  camera.position.copy(CAMERA_START);

  const controls = new OrbitControls(camera, canvas);
  controls.target.copy(CAMERA_TARGET);
  controls.enableDamping = true;
  controls.dampingFactor = 0.1;
  controls.minDistance = 0.03;
  controls.maxDistance = 3;
  controls.maxPolarAngle = Math.PI / 2 - 0.02; // stay above the ground
  controls.keyPanSpeed = 20;
  controls.listenToKeyEvents(canvas); // arrows pan, Shift + arrows rotate, while focused
  const onZoomKey = (event: KeyboardEvent) => {
    // OrbitControls' dollyOut shrinks the orbit radius (moves closer) and dollyIn grows it.
    if (event.key === '+' || event.key === '=') controls.dollyOut(KEY_ZOOM_STEP);
    else if (event.key === '-' || event.key === '_') controls.dollyIn(KEY_ZOOM_STEP);
    else return;
    event.preventDefault();
  };
  canvas.addEventListener('keydown', onZoomKey);
  controls.update();
  controls.saveState();

  scene.add(new THREE.HemisphereLight(0xffffff, 0x8d7b68, 1.2));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(0.6, 1.2, 0.4);
  sun.castShadow = true;
  // Sticks are 2 mm thick: spend the shadow map on a tight area around the work area.
  sun.shadow.mapSize.set(2048, 2048);
  const shadowCamera = sun.shadow.camera;
  shadowCamera.left = -0.4;
  shadowCamera.right = 0.4;
  shadowCamera.top = 0.4;
  shadowCamera.bottom = -0.4;
  shadowCamera.near = 0.1;
  shadowCamera.far = 3;
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.002;
  scene.add(sun);

  const groundMaterial = new THREE.MeshStandardMaterial({ color: 0xd9d2c5, roughness: 0.9 });
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(GROUND_SIZE, GROUND_SIZE), groundMaterial);
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);
  // 5 cm grid squares; lifted 0.5 mm so it does not z-fight the ground.
  const grid = new THREE.GridHelper(
    GROUND_SIZE,
    Math.round(GROUND_SIZE / 0.05),
    0x8a7f70,
    0xa89e90,
  );
  grid.position.y = 0.0005;
  (grid.material as THREE.Material).transparent = true;
  (grid.material as THREE.Material).opacity = 0.5;
  scene.add(grid);

  const views: { source: PoseSource; mesh: THREE.Mesh }[] = [];
  const stickViews: {
    source: StickPoseSource;
    segmentLength: number;
    template: StickMeshTemplate;
    geometry: THREE.BufferGeometry;
  }[] = [];
  const disposables: { dispose(): void }[] = [
    groundMaterial,
    ground.geometry,
    grid.geometry,
    grid.material as THREE.Material,
  ];

  const syncViews = () => {
    for (const { source, mesh } of views) {
      const p = source.position();
      const q = source.rotation();
      mesh.position.set(simToRender(p.x), simToRender(p.y), simToRender(p.z));
      mesh.quaternion.set(q.x, q.y, q.z, q.w);
    }
    for (const { source, segmentLength, template, geometry } of stickViews) {
      const position = geometry.getAttribute('position') as THREE.BufferAttribute;
      const normal = geometry.getAttribute('normal') as THREE.BufferAttribute;
      const curve = new StickCurve(source.segmentPoses(), segmentLength);
      deformStickMesh(
        template,
        curve,
        simToRender(1),
        position.array as Float32Array,
        normal.array as Float32Array,
      );
      position.needsUpdate = true;
      normal.needsUpdate = true;
      geometry.computeBoundingSphere();
    }
  };

  const render = () => {
    syncViews();
    controls.update();
    renderer.render(scene, camera);
  };

  const resize = () => {
    const { clientWidth: width, clientHeight: height } = canvas;
    if (width === 0 || height === 0) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  };

  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();

  return {
    addBoxView(source, h, color = STICK_COLOR) {
      const geometry = new THREE.BoxGeometry(
        simToRender(2 * h.x),
        simToRender(2 * h.y),
        simToRender(2 * h.z),
      );
      const material = new THREE.MeshStandardMaterial({ color, roughness: 0.7 });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      scene.add(mesh);
      views.push({ source, mesh });
      disposables.push(geometry, material);
    },
    addStickView(source, params, color = STICK_COLOR) {
      const template = buildStickMeshTemplate({
        length: params.length,
        segmentLength: params.segmentLength,
        thickness: 2 * params.segmentHalfExtents.y,
        width: 2 * params.segmentHalfExtents.z,
        endRadius: params.endRadius,
      });
      const geometry = new THREE.BufferGeometry();
      const position = new THREE.BufferAttribute(new Float32Array(template.vertexCount * 3), 3);
      const normal = new THREE.BufferAttribute(new Float32Array(template.vertexCount * 3), 3);
      position.setUsage(THREE.DynamicDrawUsage);
      normal.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute('position', position);
      geometry.setAttribute('normal', normal);
      geometry.setIndex(new THREE.BufferAttribute(template.indices, 1));
      const material = new THREE.MeshStandardMaterial({ color, roughness: 0.7 });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      scene.add(mesh);
      const view = { source, segmentLength: params.segmentLength, template, geometry };
      stickViews.push(view);
      disposables.push(geometry, material);
      syncViews(); // valid geometry (and bounds) before the first frame
      return {
        remove() {
          const index = stickViews.indexOf(view);
          if (index < 0) return;
          stickViews.splice(index, 1);
          scene.remove(mesh);
          for (const d of [geometry, material]) {
            disposables.splice(disposables.indexOf(d), 1);
            d.dispose();
          }
        },
      };
    },
    setGroundColor(color) {
      groundMaterial.color.set(color);
    },
    resetView() {
      // With damping on, leftover rotate/pan momentum would keep moving the camera after the
      // reset. An update with damping off applies and clears it; then restore the saved view.
      controls.enableDamping = false;
      controls.update();
      controls.reset();
      controls.enableDamping = true;
    },
    cameraPose() {
      const { x, y, z } = camera.position;
      const t = controls.target;
      return { position: { x, y, z }, target: { x: t.x, y: t.y, z: t.z } };
    },
    render,
    dispose() {
      observer.disconnect();
      canvas.removeEventListener('keydown', onZoomKey);
      controls.dispose();
      for (const d of disposables) d.dispose();
      renderer.dispose();
    },
  };
}
