import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { Quat, Vec3 } from '../sim/math';
import type { StickSimParameters } from '../sim/stick-mapping';
import { GROUND_HALF_SIZE } from '../sim/ground';
import { lengthFromSim, lengthToSim } from '../sim/units';
import { stressRatioPerRadian } from '../sim/tension';
import { TOWER_HOME_CAMERA } from '../sim/tower-status';
import { cameraZoomAllowed, holdCamera, releaseCamera } from './camera-hold';
import { captureFrame, type CaptureFramePoint } from './capture-frame';
import { createGizmo } from './gizmo';
import { canvasToBlob, releaseCanvas, scaleImage } from './image-canvas';
import { createPokeRod } from './poke-rod';
import { PokeStrike, type StrikePhase } from './poke-strike';
import type { GizmoTarget } from './gizmo-math';
import { SegmentPoseInterpolator } from './pose-interpolation';
import { RenderGate } from './render-gate';
import {
  QUALITY_SETTINGS,
  classifyRenderer,
  probeRenderer,
  type QualityTier,
} from './render-quality';
import {
  SEGMENT_POSE_STRIDE,
  StickMeshDeformer,
  buildStickMeshTemplate,
  type PoseLike,
} from './stick-curve';
import { TensionColorizer, type Rgb } from './tension-colors';
import { pickNear } from './touch-pick';

/**
 * The Three.js scene: ground, lights with shadows, an orbit camera, and meshes that mirror
 * simulation bodies.
 *
 * Rendering reads simulation state; it never owns it. The scene is in **metres**, while the
 * simulation is in centimetres (ADR 001 §3), so every sim length goes through {@link simToRender}
 * here. Only `sim/units`, `sim/ground`'s size and `sim/math` types are imported, none of which
 * load Jolt, which keeps the lazy-loaded Jolt chunk out of the initial bundle.
 */

/** Anything with a sim-space pose (a `SimBody` fits). */
export interface PoseSource {
  position(): Vec3;
  rotation(): Quat;
}

/** Anything that reports its segments' sim-space poses (a `SegmentedStick` fits). */
export interface StickPoseSource {
  /** Number of segments; fixed for the life of the view. */
  readonly segmentCount: number;
  /**
   * Writes every segment's pose into `out` (`SEGMENT_POSE_STRIDE` numbers each: position,
   * then rotation x, y, z, w) and returns the segment count. Called every frame, so it must not
   * allocate (#36).
   */
  readSegmentPoses(out: Float64Array): number;
  /** The same poses as objects, for occasional reads (the poke tool's pointer events). */
  segmentPoses(): readonly PoseLike[];
}

/** What a press point view reads every frame (a `PressPointState` fits). Sim units. */
export interface PressPointViewState {
  /** Capsule centre, cm. */
  readonly position: Vec3;
  /** Capsule orientation (its axis is local y). */
  readonly rotation: Quat;
  /** Unit direction of the force on the stick. */
  readonly direction: Vec3;
  readonly forceN: number;
  readonly touching: boolean;
  readonly removed: boolean;
}

/** Size of a press point view, sim units (cm). */
export interface PressPointViewShape {
  readonly radius: number;
  /** Half length of the capsule's straight part. */
  readonly halfLength: number;
}

/** The parts of the stick mapping (#8) a stick mesh needs (stiffness and SI data for #13's colours). */
export type StickViewParameters = Pick<
  StickSimParameters,
  'length' | 'segmentLength' | 'segmentHalfExtents' | 'endRadius' | 'jointStiffness' | 'si'
>;

export interface StickViewOptions {
  /**
   * Read on every {@link SceneHandle.render}: true highlights the stick (a cyan glow) as slipping
   * or unstable (#13). A change redraws by itself (#44); keep it cheap, it runs every frame.
   */
  readonly highlight?: () => boolean;
  /** Flat, square-cut ends instead of rounded ones (a tower block, #176). Default false. */
  readonly squareEnds?: boolean;
}

/**
 * A poke (#15): where the user clicked or dragged on a stick. Sim units; the direction is a unit
 * vector in the world frame (render and sim axes agree).
 */
export interface PokeHit {
  /** The view's source, as passed to {@link SceneHandle.addStickView}. */
  readonly source: StickPoseSource;
  /** The point on the stick's surface that was hit, cm. */
  readonly point: Vec3;
  /**
   * A click: along the view ray, into the stick as seen. A drag that started on the stick: from
   * the hit point towards where the pointer was released, in the plane facing the camera.
   */
  readonly direction: Vec3;
}

/** The poke tool (#15) as the view drives it, with its rod (#125). */
export interface PokeTool {
  /**
   * Pokes. With the rod shown, called when its tip reaches the stick (so the impulse and the
   * strike are in sync), from where the hit point is on the stick at that moment; otherwise on
   * release, as before #125.
   */
  poke(hit: PokeHit): void;
  /**
   * Whether a poke would do anything now. The rod shows only then: not during a replay, nor while
   * a bomb settles out of sight (the worker drops pokes then, ADR 007).
   */
  canPoke(): boolean;
  /** The set impulse as a share of its range, 0–1: how far the rod follows through. */
  strength(): number;
  /**
   * The way a poke on `source` at `point` (sim cm) pushes, given the way the click (the view ray)
   * or drag asks for: the block tower turns it along the block (#191). The rod aims the same way.
   * Without it the poke pushes the way asked.
   */
  aim?(source: StickPoseSource, direction: Vec3, point: Vec3): Vec3;
}

/** The poke rod's state, for the e2e hook (#125). */
export interface PokeRodState {
  readonly phase: StrikePhase;
  /** The rod's tip, sim cm, while it is drawn. */
  readonly tip: Vec3 | undefined;
  /** Strikes started, and strikes that reached their stick (each sent its poke then). */
  readonly strikes: number;
  readonly contacts: number;
  /**
   * The last strike's wall time from release to contact (when its poke was sent), ms: at least
   * the thrust's length, or 0 with reduced motion. Undefined until one lands.
   */
  readonly lastThrustMs: number | undefined;
}

/** Changes a stick view after it was added (#12: the builder highlights the selected stick). */
export interface StickViewHandle {
  /**
   * The stick's unstressed colour (the tension map blends from it, #13; the builder's selection
   * uses it, #12). Redraws on the next frame by itself, and only if the colour changed, so
   * calling it every frame with an unchanged colour keeps an idle page idle (#44).
   */
  setColor(color: THREE.ColorRepresentation): void;
}

/**
 * The scene renders on demand (#44): a frame draws only when something visible changed. Every
 * method here that changes what is visible (adding or clearing views, `setColor`,
 * `setGroundColor`, `resetView`) and every camera move, resize or WebGL context restore asks for
 * the redraw itself, and so does a change in a stick's highlight. Tension colours follow the
 * segment poses, which change only with the simulation state. Simulation state is not owned here, so the caller passes a key for it to
 * {@link SceneHandle.render}. **Any other change that should show (a new kind of view, a
 * material tweak outside these methods) must call {@link SceneHandle.requestRender}**, or it
 * stays invisible until something else redraws.
 */
export interface SceneHandle {
  /** Adds a box mesh that follows `source` on every {@link render}. Sizes are sim units (cm). */
  addBoxView(source: PoseSource, halfExtentsSim: Vec3, color?: THREE.ColorRepresentation): void;
  /**
   * Adds a smooth, rounded-end stick mesh that bends with `source`'s segments on every
   * {@link render} (no segment seams). Sizes are sim units (cm), from `mapStickToSim`. The mesh is
   * coloured by bending stress (#13): `color` where it is straight, through orange to red at
   * birch's modulus of rupture. `onPick` runs when the user clicks the stick (press points take
   * precedence).
   */
  addStickView(
    source: StickPoseSource,
    params: StickViewParameters,
    color?: THREE.ColorRepresentation,
    onPick?: () => void,
    options?: StickViewOptions,
  ): StickViewHandle;
  /**
   * Adds a press point (#10): a capsule and an arrow showing the force's direction, with a
   * length proportional to its size. `read()` is called on every {@link render}; once it says
   * `removed`, the view hides. `onPick` runs when the user clicks the press point (a click,
   * not the end of a camera drag).
   */
  addPressPointView(
    read: () => PressPointViewState,
    shape: PressPointViewShape,
    onPick: () => void,
  ): void;
  /** Removes every body, stick and press point view (e.g. before rebuilding the scene). */
  clearViews(): void;
  /**
   * Turns the poke tool on or off (#15). While on, a click on any stick, or a drag that starts on
   * one, pokes it instead of picking, and such a drag does not move the camera. Press points still
   * take a click first. The rod (#125) follows the mouse over the sticks, appears on a press (a
   * finger has no hover), aims along a drag, and strikes on release; the poke goes when it lands.
   */
  setPokeTool(tool: PokeTool | undefined): void;
  /**
   * Strikes `source` at `point` (sim cm) along `direction` with the rod, whether or not the poke
   * tool is on (the "Poke selected stick" button), and calls `onContact` when it lands. Returns
   * false, calling nothing, if the stick has no view or a strike is still landing.
   */
  strike(
    source: StickPoseSource,
    point: Vec3,
    direction: Vec3,
    strength: number,
    onContact: () => void,
  ): boolean;
  /** The poke rod's state (#125), for the e2e hook. */
  readonly pokeRod: PokeRodState;
  /**
   * Shows the builder's drag gizmo (#46) on a stick, or hides it. A drag on its handles (or on
   * the stick itself) does not move the camera; the poke tool, while on, takes presses first.
   * Clearing the views hides it.
   */
  setGizmo(target: GizmoTarget | undefined): void;
  /** Where a sim point (cm) shows on the page, CSS px (client coordinates); for the e2e hook. */
  project(point: Vec3): { x: number; y: number };
  /** Sets the ground's colour (e.g. per surface preset). */
  setGroundColor(color: THREE.ColorRepresentation): void;
  /** Returns the camera to its starting position and target. */
  resetView(): void;
  /**
   * Which starting view {@link resetView} returns to: the stick-sized work area (the default) or
   * the full height of the block tower (#176). Changing it moves the camera there; setting the
   * one already in use leaves the camera where the user put it.
   */
  setHomeView(home: HomeView): void;
  /** Current camera position and orbit target, render units (m). */
  cameraPose(): { position: Vec3; target: Vec3 };
  /**
   * Asks for a redraw on the next {@link render}. Cheap: many requests in one frame cost one draw.
   * Call it after any visible change the scene cannot see by itself (see {@link SceneHandle}).
   */
  requestRender(): void;
  /**
   * Called once per display frame. Updates the camera controls (damping keeps moving the camera
   * for a while after the pointer is released), then, only if something visible changed, copies
   * the views' poses from the simulation and draws. `simStateKey` identifies the simulation state
   * the views read (e.g. `SimController.poseVersion`, #58): a key different from the last one
   * draws.
   *
   * Stick views draw between physics frames (#30): `frame` is the simulated frame number and
   * `alpha` the loop's fraction into the next frame (`SimController.interpolationAlpha`). A
   * changed `alpha` draws. Leave `alpha` undefined while paused, or while nothing moves
   * (`SimController.posesMoving`): the views then show exactly the latest frame, and nothing
   * redraws. Returns whether this frame drew.
   */
  render(simStateKey?: string, frame?: number, alpha?: number): boolean;
  /**
   * Makes the stick views' next draw show the simulation's current poses exactly instead of
   * interpolating towards them (#30), and asks for that draw. Call after any jump in simulation
   * state that is not a step: a Reset or snapshot restore. (New views snap by themselves.)
   */
  snapPoses(): void;
  /**
   * A clean image of the sticks (#169): the stick and box views as drawn now, from the current
   * camera, on a transparent background (no ground, grid, press points, poke rod or gizmo),
   * cropped to the sticks and rendered so its long edge is `longEdge` px (or the GPU's limit).
   * Undefined when there is nothing to capture. Does not change the view or its next frame.
   */
  capture(longEdge: number, thumbnailLongEdge: number): Promise<SceneCapture | undefined>;
  /** Frames drawn so far (for the debug overlay's render rate and the e2e test hook). */
  readonly renderedFrames: number;
  /**
   * The quality tier chosen at startup (#57) and what it applied. Chosen once: a context restored
   * on a different renderer keeps it.
   */
  readonly quality: SceneQuality;
  dispose(): void;
}

/** A clean capture (#169): a transparent PNG and a small PNG thumbnail of it. */
export interface SceneCapture {
  readonly image: Blob;
  readonly width: number;
  readonly height: number;
  readonly thumbnail: Blob;
}

/** Rendering quality (#57): the probed renderer, the tier, and the settings in effect. */
export interface SceneQuality {
  /** `software` (no MSAA, smaller shadow map) on a software WebGL renderer, else `gpu`. */
  readonly tier: QualityTier;
  /** The probed WebGL renderer string, if the browser gave one. */
  readonly rendererName: string | undefined;
  /** The browser refused a context with `failIfMajorPerformanceCaveat`. */
  readonly majorPerformanceCaveat: boolean;
  /** Whether the canvas's context really has MSAA (from its context attributes). */
  readonly antialias: boolean;
  /** The sun's shadow map size in effect, texels. */
  readonly shadowMapSize: number;
}

/** Sim length (cm) → render length (m). */
export const simToRender = (simLength: number): number => lengthFromSim(simLength);

/** Visible ground size, m: the sim's whole ground slab (#83), so sticks never stand on nothing. */
const GROUND_SIZE = 2 * lengthFromSim(GROUND_HALF_SIZE);
/** The 5 cm grid covers the 2 × 2 m work area around the origin, not the whole ground. */
const GRID_SIZE = 2;
/** Initial camera position and target, m: looking down at a stick-sized work area. */
const CAMERA_START = new THREE.Vector3(0.22, 0.16, 0.28);
const CAMERA_TARGET = new THREE.Vector3(0, 0.01, 0);

/** A starting view: {@link SceneHandle.setHomeView}. */
export type HomeView = 'work-area' | 'tower';
/** Camera position and target per starting view, m. The tower is 27 cm tall. */
const HOME_VIEWS: Readonly<Record<HomeView, { position: THREE.Vector3; target: THREE.Vector3 }>> = {
  'work-area': { position: CAMERA_START, target: CAMERA_TARGET },
  tower: {
    position: new THREE.Vector3(TOWER_HOME_CAMERA.x, TOWER_HOME_CAMERA.y, TOWER_HOME_CAMERA.z),
    target: new THREE.Vector3(0, 0.13, 0),
  },
};

/** Zoom factor per + / − key press. */
const KEY_ZOOM_STEP = 1.15;

export const STICK_COLOR = 0xd8b27c; // birch
/**
 * Shades of birch for the tower's blocks (#176), so touching blocks read as separate pieces of
 * wood: see {@link towerBlockColor}.
 */
export const TOWER_BLOCK_COLORS = Object.freeze([STICK_COLOR, 0xc9a06a, 0xe4c592]);

/**
 * The colour of block `index` of a tower laid out level by level, three blocks a level: no two
 * side by side in a level share a shade, and the pattern shifts by one each level.
 */
export function towerBlockColor(index: number): number {
  const level = Math.floor(index / 3);
  const n = TOWER_BLOCK_COLORS.length;
  return TOWER_BLOCK_COLORS[((((index % 3) + level) % n) + n) % n]!;
}
/** Tension colour map stops (#13): half and full modulus of rupture. */
const TENSION_HALF_COLOR = 0xe67e22;
const TENSION_FULL_COLOR = 0xc0392b;
/** Glow of a stick flagged as unstable (#13): cyan, so it never reads as the tension map's red. */
const SLIP_GLOW_COLOR = 0x00b7ff;
const SLIP_GLOW_INTENSITY = 0.6;
/** The builder's selected stick (#12): a clear blue against birch and the ground. */
export const SELECTED_STICK_COLOR = 0x6f9fe0;
/** A builder stick that starts inside another (#49): magenta, apart from tension red and slip cyan. */
export const OVERLAP_STICK_COLOR = 0xc64fd0;
const PRESS_POINT_COLOR = 0x3f6fb5;
/** Arrow colour while the press point touches the stick, and while it does not. */
const ARROW_COLOR_LOADED = 0xc0392b;
const ARROW_COLOR_IDLE = 0x8a8a8a;
/** Arrow length per newton, m (about 4 cm for the three-point bend's 19 N press). */
const ARROW_METRES_PER_NEWTON = 0.002;
/** Shortest arrow, m, so an unloaded press point still shows its direction. */
const ARROW_MIN_LENGTH = 0.008;
const ARROW_MAX_LENGTH = 0.12;
/** Press points are small (3 mm radius); clicks within this radius of the axis hit them, cm. */
const PRESS_POINT_PICK_RADIUS = 1;
/** A pointer that moved more than this between down and up was a camera drag, px. */
const CLICK_SLOP_PX = 5;

export function createScene(canvas: HTMLCanvasElement): SceneHandle {
  // `antialias` is fixed when the context is created, so probe the renderer first (#57).
  const rendererInfo = probeRenderer(() => document.createElement('canvas'));
  const tier = classifyRenderer(rendererInfo);
  const settings = QUALITY_SETTINGS[tier];
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: settings.antialias });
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
  // Render on demand (#44). Camera moves (pointer, wheel, keys, the +/− zoom below, damping) are
  // found by comparing the camera with its pose at the last draw, not by OrbitControls' 'change'
  // event, which is wrong both ways at stick scale: it ignores moves under about 1 mm (visible
  // when the camera is 3 cm away), and at the closest zoom it fires every frame without moving.
  const gate = new RenderGate();
  const requestRender = () => gate.request();
  const drawnPosition = new THREE.Vector3();
  const drawnQuaternion = new THREE.Quaternion();
  const drawnTarget = new THREE.Vector3();
  /** Whether the camera moved visibly since the last draw (well under a pixel counts as not). */
  const cameraMovedSinceDraw = (): boolean => {
    // 1e-5 of the orbit distance, and 1e-5 rad: about 0.01 px on a 720 px tall view.
    const tolerance = 1e-5 * camera.position.distanceTo(controls.target);
    return (
      camera.position.distanceToSquared(drawnPosition) > tolerance * tolerance ||
      controls.target.distanceToSquared(drawnTarget) > tolerance * tolerance ||
      8 * (1 - Math.abs(camera.quaternion.dot(drawnQuaternion))) > 1e-10
    );
  };
  const onZoomKey = (event: KeyboardEvent) => {
    // Not while a poke or gizmo drag holds the camera (#150), just as OrbitControls' own keys.
    if (!cameraZoomAllowed(controls)) return;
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
  // Sticks are 2 mm thick: spend the shadow map on a tight area around the work area. Smaller on
  // software WebGL (#57; see QUALITY_SETTINGS for why thin shadows still read).
  sun.shadow.mapSize.set(settings.shadowMapSize, settings.shadowMapSize);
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
  const grid = new THREE.GridHelper(GRID_SIZE, Math.round(GRID_SIZE / 0.05), 0x8a7f70, 0xa89e90);
  grid.position.y = 0.0005;
  (grid.material as THREE.Material).transparent = true;
  (grid.material as THREE.Material).opacity = 0.5;
  scene.add(grid);

  const views: { source: PoseSource; mesh: THREE.Mesh }[] = [];
  const stickViews: {
    source: StickPoseSource;
    /**
     * The source's poses, read into reused buffers (#36) and drawn between the previous and the
     * latest physics frame (#30).
     */
    interpolator: SegmentPoseInterpolator;
    deformer: StickMeshDeformer;
    colorizer: TensionColorizer;
    /**
     * The colour the view was added with (linear RGB) and the unstressed colour it shows now
     * (`setColor`: the builder's selection or overlap colour). A clean capture draws the base
     * (#171).
     */
    baseColor: Rgb;
    shownColor: Rgb;
    geometry: THREE.BufferGeometry;
    material: THREE.MeshStandardMaterial;
    highlight: (() => boolean) | undefined;
    /** The highlight as last read; `render()` reads it every frame and redraws on a change. */
    glowing: boolean;
    mesh: THREE.Mesh;
    onPick: (() => void) | undefined;
  }[] = [];
  const pressViews: {
    read: () => PressPointViewState;
    radius: number;
    group: THREE.Group;
    arrow: THREE.ArrowHelper;
    hit: THREE.Mesh;
    onPick: () => void;
  }[] = [];
  const disposables: { dispose(): void }[] = [
    groundMaterial,
    ground.geometry,
    grid.geometry,
    grid.material as THREE.Material,
  ];
  /** Per-view meshes and GPU resources, freed by `clearViews()`. */
  let viewObjects: THREE.Object3D[] = [];
  let viewDisposables: { dispose(): void }[] = [];
  const pressMaterial = new THREE.MeshStandardMaterial({
    color: PRESS_POINT_COLOR,
    roughness: 0.5,
  });
  // Invisible but still raycast: a larger pick target around each small press point.
  const hitMaterial = new THREE.MeshBasicMaterial({ visible: false });
  disposables.push(pressMaterial, hitMaterial);
  /** The simulated frame and loop α the next draw shows (#30); see {@link SceneHandle.render}. */
  let drawFrame = Number.NaN;
  let drawAlpha: number | undefined;
  const arrowDirection = new THREE.Vector3();
  const scratchColor = new THREE.Color();

  type StickView = (typeof stickViews)[number];
  // Poses read into reused buffers (#36) and interpolated between frames (#30), and the mesh
  // deformed in place, straight into the attribute arrays (#31): no per-frame objects.
  const syncStickView = (view: StickView) => {
    const { source, interpolator, deformer, colorizer, geometry, material, glowing } = view;
    const position = geometry.getAttribute('position') as THREE.BufferAttribute;
    const normal = geometry.getAttribute('normal') as THREE.BufferAttribute;
    const colors = geometry.getAttribute('color') as THREE.BufferAttribute;
    const count = interpolator.update(source, drawFrame, drawAlpha);
    const poses = interpolator.output;
    deformer.setPoseBuffer(poses, count);
    deformer.deform(simToRender(1), position.array as Float32Array, normal.array as Float32Array);
    if (colorizer.colorizeBuffer(poses, count, colors.array as Float32Array)) {
      colors.needsUpdate = true;
    }
    position.needsUpdate = true;
    normal.needsUpdate = true;
    // A conservative sphere from the ring centreline points, updated in place, instead of
    // computeBoundingSphere() over every vertex (#36). Culling and picking read it.
    deformer.boundingSphere(simToRender(1), geometry.boundingSphere!);
    material.emissiveIntensity = glowing ? SLIP_GLOW_INTENSITY : 0;
  };

  /** Repaints a stick view's vertex colours from its held stresses, in `relaxed`. */
  const paintStickView = (view: StickView, relaxed: Rgb, emissiveIntensity: number) => {
    const colors = view.geometry.getAttribute('color') as THREE.BufferAttribute;
    view.colorizer.setRelaxedColor(relaxed);
    view.colorizer.repaint(colors.array as Float32Array);
    colors.needsUpdate = true;
    view.material.emissiveIntensity = emissiveIntensity;
  };

  const syncViews = () => {
    for (const { source, mesh } of views) {
      const p = source.position();
      const q = source.rotation();
      mesh.position.set(simToRender(p.x), simToRender(p.y), simToRender(p.z));
      mesh.quaternion.set(q.x, q.y, q.z, q.w);
    }
    for (const view of stickViews) syncStickView(view);
    for (const { read, radius, group, arrow } of pressViews) {
      const state = read();
      group.visible = !state.removed;
      arrow.visible = !state.removed;
      if (state.removed) continue;
      const p = state.position;
      const q = state.rotation;
      group.position.set(simToRender(p.x), simToRender(p.y), simToRender(p.z));
      group.quaternion.set(q.x, q.y, q.z, q.w);
      // The arrow points along the force and ends at the far side of the capsule, so it reads
      // as pushing the press point into the stick.
      const length = Math.min(
        ARROW_MAX_LENGTH,
        Math.max(ARROW_MIN_LENGTH, state.forceN * ARROW_METRES_PER_NEWTON),
      );
      const d = state.direction;
      arrowDirection.set(d.x, d.y, d.z).normalize();
      arrow.position
        .copy(group.position)
        .addScaledVector(arrowDirection, -(simToRender(radius) + length + 0.001));
      arrow.setDirection(arrowDirection);
      arrow.setLength(length, Math.min(0.01, length * 0.4), Math.min(0.006, length * 0.3));
      arrow.setColor(state.touching ? ARROW_COLOR_LOADED : ARROW_COLOR_IDLE);
    }
  };

  // Click picking for press points. OrbitControls also listens for pointer events; a click is a
  // press and release without (much) movement, so camera drags never remove a press point.
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let downAt: { x: number; y: number } | undefined;
  /** Aims `raycaster` through a point on the page, CSS px. */
  const aimAt = (x: number, y: number) => {
    const rect = canvas.getBoundingClientRect();
    pointer.set(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
  };
  /**
   * What a click at the pointer would pick: a press point first, else a pickable stick. A finger
   * that hits neither also picks a press point up to `TOUCH_PICK_RADIUS_PX` away (#117); a
   * finger on a pickable stick picks that stick, which is a big enough target.
   */
  const pickAt = (event: PointerEvent): { onPick: () => void } | undefined => {
    const pickableSticks = stickViews.filter((v) => v.onPick);
    if (pressViews.length === 0 && pickableSticks.length === 0) return undefined;
    const targets = pressViews.filter((v) => v.group.visible).map((v) => v.hit);
    const pressAt = (x: number, y: number) => {
      aimAt(x, y);
      const hit = raycaster.intersectObjects(targets, false)[0];
      return hit && pressViews.find((v) => v.hit === hit.object);
    };
    const press = pressAt(event.clientX, event.clientY);
    if (press) return press;
    const stickHit = raycaster.intersectObjects(
      pickableSticks.map((v) => v.mesh),
      false,
    )[0];
    const stick = stickHit && pickableSticks.find((v) => v.mesh === stickHit.object);
    if (stick?.onPick) return { onPick: stick.onPick };
    if (targets.length === 0 || event.pointerType !== 'touch') return undefined;
    return pickNear(event.clientX, event.clientY, event.pointerType, pressAt);
  };
  // Touch (#111): fingers on the canvas now. A second finger makes a pinch or a two-finger pan,
  // never a tap, so it cancels a pending pick, a pending poke and a gizmo drag (committing what
  // the drag did so far, as a cancelled pointer does). A finger is forgotten when it lifts or is
  // cancelled anywhere in the window: an ended poke releases its capture, so it may lift elsewhere.
  const fingers = new Set<number>();
  const onFingerDown = (event: PointerEvent) => {
    if (event.pointerType !== 'touch') return;
    fingers.add(event.pointerId);
    if (fingers.size < 2) return;
    downAt = undefined;
    // A touch poke left OrbitControls tracking its finger (#116): keep that finger's capture, so
    // the controls see both fingers and pinch (dolly/pan) instead of rotating with the second.
    if (poke) {
      const withRod = poke.rod;
      endPoke({ keepCapture: poke.touch });
      // A pinch, not a poke: the rod goes without striking.
      if (withRod) cancelPointerStrike();
    }
    gizmo.endDrag();
  };
  const onFingerUp = (event: PointerEvent) => {
    fingers.delete(event.pointerId);
  };
  const onPointerDown = (event: PointerEvent) => {
    downAt =
      event.button === 0 && fingers.size < 2 ? { x: event.clientX, y: event.clientY } : undefined;
  };
  const onPointerUp = (event: PointerEvent) => {
    const start = downAt;
    downAt = undefined;
    if (!start || event.button !== 0) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > CLICK_SLOP_PX) return;
    pickAt(event)?.onPick();
  };
  const onPointerMove = (event: PointerEvent) => {
    if (event.buttons !== 0 || event.pointerType === 'touch') return;
    canvas.style.cursor = pickAt(event) ? 'pointer' : '';
  };
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointermove', onPointerMove);

  // The poke tool (#15). Its listeners run in the capture phase, so they see a press before
  // OrbitControls (a target's capture listeners run first) and can keep the camera still.
  let pokeTool: PokeTool | undefined;
  let poke:
    | {
        source: StickPoseSource;
        /** The hit, in the frame of the segment nearest it (sim cm), so it moves with the stick. */
        segment: number;
        local: THREE.Vector3;
        ray: THREE.Vector3;
        x: number;
        y: number;
        pointerId: number;
        /** A finger, which OrbitControls tracks too (with rotation off) for a pinch (#116). */
        touch: boolean;
        /** The rod showed this press (#125): its release strikes. */
        rod: boolean;
      }
    | undefined;
  const scratchQuat = new THREE.Quaternion();
  const scratchPosition = new THREE.Vector3();
  /**
   * Sim point → (nearest segment, offset in its frame), from the poses last drawn: the point was
   * hit on the drawn mesh, which is interpolated up to one physics frame behind the simulation
   * (#30). `fromSegmentFrame` goes back from the current poses.
   */
  const toSegmentFrame = (view: StickView, simPoint: THREE.Vector3) => {
    const poses = view.interpolator.output;
    const count = view.source.segmentCount;
    let segment = 0;
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i < count; i++) {
      const d = simPoint.distanceToSquared(
        scratchPosition.fromArray(poses, i * SEGMENT_POSE_STRIDE),
      );
      if (d < best) {
        best = d;
        segment = i;
      }
    }
    const o = segment * SEGMENT_POSE_STRIDE;
    scratchQuat.fromArray(poses, o + 3).invert();
    const local = simPoint
      .clone()
      .sub(scratchPosition.fromArray(poses, o))
      .applyQuaternion(scratchQuat);
    return { segment, local };
  };
  const fromSegmentFrame = (source: StickPoseSource, segment: number, local: THREE.Vector3) => {
    const pose = source.segmentPoses()[segment];
    if (!pose) return undefined;
    const q = pose.rotation;
    scratchQuat.set(q.x, q.y, q.z, q.w);
    return local
      .clone()
      .applyQuaternion(scratchQuat)
      .add(pose.position as THREE.Vector3Like);
  };
  const dragPlane = new THREE.Plane();
  const dragEnd = new THREE.Vector3();
  type ClientPoint = { readonly clientX: number; readonly clientY: number };
  const setRay = (event: ClientPoint) => aimAt(event.clientX, event.clientY);
  /** The stick under the pointer, unless a press point is in front of it. */
  const stickUnder = (event: ClientPoint) => {
    if (stickViews.length === 0) return undefined;
    setRay(event);
    const targets = pressViews.filter((v) => v.group.visible).map((v) => v.hit);
    if (raycaster.intersectObjects(targets, false)[0]) return undefined;
    const hit = raycaster.intersectObjects(
      stickViews.map((v) => v.mesh),
      false,
    )[0];
    const view = hit && stickViews.find((v) => v.mesh === hit.object);
    return view && hit ? { view, point: hit.point.clone() } : undefined;
  };
  // The rod (#125): what it aims at (a point on a drawn stick, in its nearest segment's frame, sim
  // cm, and the push direction), and the timeline that says where along that direction it is.
  const motionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const strike = new PokeStrike({ reducedMotion: motionQuery?.matches ?? false });
  const onMotionPreference = (event: MediaQueryListEvent) => (strike.reducedMotion = event.matches);
  motionQuery?.addEventListener?.('change', onMotionPreference);
  /**
   * The strike under way came from the "Poke selected stick" button, not a pointer: pointer events
   * (a pinch, a lost capture) and the tool going off must not take its poke away.
   */
  let buttonStrike = false;
  /** A pointer press or the tool going off: the rod goes; a button's strike still lands. */
  const cancelPointerStrike = () => {
    const now = performance.now();
    if (buttonStrike && strike.busy) strike.hide(now);
    else strike.cancel(now);
  };
  const rod = createPokeRod();
  scene.add(rod.object);
  disposables.push(rod);
  let rodAim:
    | { view: StickView; segment: number; local: THREE.Vector3; direction: THREE.Vector3 }
    | undefined;
  /** The mouse's last position over the canvas with the tool on: the rod aims there again. */
  let hoverAt: ClientPoint | undefined;
  const rodContact = new THREE.Vector3();
  /**
   * Where the rod landed, render m. From contact on it stays there: following a stick the push
   * sends flying would carry the rod along, or (paused) push it through the stick.
   */
  const rodLanded = new THREE.Vector3();
  let landed = false;
  /**
   * `direction` as the poke tool turns it for a poke on `source` at `renderPoint` (render m)
   * (#191): a new vector.
   */
  const aimed = (source: StickPoseSource, direction: THREE.Vector3, renderPoint: THREE.Vector3) => {
    const k = lengthToSim(1);
    const d = pokeTool?.aim?.(
      source,
      { x: direction.x, y: direction.y, z: direction.z },
      { x: renderPoint.x * k, y: renderPoint.y * k, z: renderPoint.z * k },
    );
    return d ? new THREE.Vector3(d.x, d.y, d.z) : direction.clone();
  };
  const aimRod = (view: StickView, renderPoint: THREE.Vector3, direction: THREE.Vector3) => {
    const sim = renderPoint.clone().multiplyScalar(lengthToSim(1));
    rodAim = { view, ...toSegmentFrame(view, sim), direction: direction.clone().normalize() };
    landed = false;
    requestRender();
  };
  /** Where the aimed point is on the stick as drawn (interpolated, #30), render m. */
  const rodContactPoint = (aim: NonNullable<typeof rodAim>) => {
    const o = aim.segment * SEGMENT_POSE_STRIDE;
    const poses = aim.view.interpolator.output;
    scratchQuat.fromArray(poses, o + 3);
    return rodContact
      .copy(aim.local)
      .applyQuaternion(scratchQuat)
      .add(scratchPosition.fromArray(poses, o))
      .multiplyScalar(simToRender(1));
  };
  const syncRod = () => {
    const f = strike.frame;
    const aim = rodAim;
    if (!aim || (f.opacity === 0 && f.ringOpacity === 0) || !stickViews.includes(aim.view)) {
      rod.hide();
      return;
    }
    const afterContact = f.phase === 'pushing' || f.phase === 'retracting';
    if (afterContact && !landed) rodLanded.copy(rodContactPoint(aim));
    landed = afterContact;
    rod.place(f, afterContact ? rodLanded : rodContactPoint(aim), aim.direction, camera);
  };
  /** The mouse moved to `at`: aim the rod at the stick there, or let it go. */
  const hoverRod = (at: ClientPoint, hit: ReturnType<typeof stickUnder>) => {
    const now = performance.now();
    if (!hit || !pokeTool?.canPoke()) {
      strike.hide(now);
      return;
    }
    // Mid-strike the rod stays on its stick; it comes back here once the strike is over.
    if (!strike.busy)
      aimRod(hit.view, hit.point, aimed(hit.view.source, raycaster.ray.direction, hit.point));
    strike.aim(now);
    hoverAt = at;
  };
  /** After a strike, the rod comes back to where the mouse is now, if a stick is there. */
  const reaimRod = () => {
    const hit = hoverAt && pokeTool?.canPoke() ? stickUnder(hoverAt) : undefined;
    if (hit) {
      aimRod(hit.view, hit.point, aimed(hit.view.source, raycaster.ray.direction, hit.point));
    } else strike.hide(performance.now());
  };

  const onPokeDown = (event: PointerEvent) => {
    if (!pokeTool || event.button !== 0 || fingers.size > 1) return;
    const hit = stickUnder(event);
    if (!hit) return;
    // This press pokes; it does not move the camera. A finger stays known to OrbitControls with
    // rotation, zoom and pan off (#116, #150): if a second finger lands, the poke ends and
    // OrbitControls pinches with both. A mouse turns the controls off (see camera-hold.ts).
    const touch = event.pointerType === 'touch';
    holdCamera(controls, touch);
    // Capture the pointer, so a release outside the canvas still ends the poke.
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      // Not capturable (e.g. a synthetic event): pointerup on the canvas still ends it.
    }
    const sim = hit.point.clone().multiplyScalar(lengthToSim(1));
    const ray = raycaster.ray.direction.clone();
    // The rod: shown on the press (a finger has no hover), drawn back. A strike still landing
    // keeps it; this press then pokes on release without it.
    let withRod = false;
    if (pokeTool.canPoke() && !strike.striking) {
      aimRod(hit.view, hit.point, aimed(hit.view.source, ray, hit.point));
      withRod = strike.press(performance.now());
    }
    poke = {
      source: hit.view.source,
      ...toSegmentFrame(hit.view, sim),
      ray,
      x: event.clientX,
      y: event.clientY,
      pointerId: event.pointerId,
      touch,
      rod: withRod,
    };
  };
  /**
   * The push a press at `start` released at (x, y) asks for: a click pushes along the view ray; a
   * drag from the hit point towards the pointer, in the plane facing the camera.
   */
  const pokeDirection = (start: NonNullable<typeof poke>, x: number, y: number) => {
    // Where the hit point is now: the stick may have moved since the press (while playing).
    const simPoint = fromSegmentFrame(start.source, start.segment, start.local);
    if (!simPoint) return undefined;
    const point = simPoint.clone().multiplyScalar(simToRender(1)); // render m
    let direction = start.ray;
    if (Math.hypot(x - start.x, y - start.y) > CLICK_SLOP_PX) {
      aimAt(x, y);
      const facing = camera.getWorldDirection(new THREE.Vector3());
      dragPlane.setFromNormalAndCoplanarPoint(facing, point);
      if (raycaster.ray.intersectPlane(dragPlane, dragEnd)) {
        const drag = dragEnd.clone().sub(point);
        if (drag.lengthSq() > 0) direction = drag.normalize();
      }
    }
    return aimed(start.source, direction, point);
  };
  /** A drag during a press: the rod aims the way the poke would push now (#125). */
  const onPokeDrag = (event: PointerEvent) => {
    const start = poke;
    if (!start?.rod || event.pointerId !== start.pointerId || !rodAim) return;
    if (strike.current !== 'pressed') return;
    const direction = pokeDirection(start, event.clientX, event.clientY);
    if (!direction || direction.equals(rodAim.direction)) return;
    rodAim.direction.copy(direction);
    requestRender();
  };
  /**
   * Ends a pending poke, if any, giving the camera back. Without one it does nothing, so it never
   * re-enables the controls under a gizmo drag. `keepCapture` leaves a finger captured for
   * OrbitControls, which tracks touch pokes' fingers (#116).
   */
  const endPoke = ({ keepCapture = false }: { keepCapture?: boolean } = {}) => {
    if (!poke) return;
    const id = poke.pointerId;
    poke = undefined;
    releaseCamera(controls);
    if (keepCapture) return;
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
  };
  const onPokeUp = (event: PointerEvent) => {
    const start = poke;
    if (!start || event.button !== 0) return;
    endPoke();
    downAt = undefined; // not a pick as well
    const tool = pokeTool;
    const direction = pokeDirection(start, event.clientX, event.clientY);
    if (!tool || !direction) return;
    const send = () => {
      // Where the hit point is when the poke goes (the rod's contact): it may have moved.
      const simPoint = fromSegmentFrame(start.source, start.segment, start.local);
      if (!simPoint) return;
      tool.poke({
        source: start.source,
        point: { x: simPoint.x, y: simPoint.y, z: simPoint.z },
        direction: { x: direction.x, y: direction.y, z: direction.z },
      });
    };
    const now = performance.now();
    // No rod (it could not poke at the press, or one was still landing), or none can strike now:
    // poke on release, as before #125.
    if (!start.rod || !rodAim || !tool.canPoke() || !strike.release(now, tool.strength(), send)) {
      if (start.rod) cancelPointerStrike();
      send();
      return;
    }
    buttonStrike = false;
    rodAim.direction.copy(direction);
    requestRender();
    // A mouse is still over the view: the rod comes back to it after the strike.
    if (!start.touch) {
      hoverAt = { clientX: event.clientX, clientY: event.clientY };
      strike.aim(now);
    }
  };
  /** Capture lost without a pointerup reaching us (e.g. the window lost focus): no poke. */
  const cancelPoke = () => {
    if (!poke) return;
    const withRod = poke.rod;
    endPoke();
    if (withRod) cancelPointerStrike();
  };
  const onPokeCancel = () => cancelPoke();
  const onLostCapture = (event: PointerEvent) => {
    if (poke?.pointerId === event.pointerId) {
      // pointerup releases capture before `onPokeUp` runs; let that one finish.
      setTimeout(() => {
        if (poke?.pointerId === event.pointerId) cancelPoke();
      }, 0);
    }
  };
  const onPokeHover = (event: PointerEvent) => {
    if (!pokeTool || event.buttons !== 0 || event.pointerType === 'touch') return;
    const hit = stickUnder(event);
    if (hit) canvas.style.cursor = 'crosshair';
    else if (canvas.style.cursor === 'crosshair') canvas.style.cursor = '';
    hoverRod({ clientX: event.clientX, clientY: event.clientY }, hit);
  };
  /** The mouse left the view: the rod goes too. */
  const onPokeLeave = (event: PointerEvent) => {
    if (event.pointerType === 'touch' || poke) return;
    hoverAt = undefined;
    strike.hide(performance.now());
  };
  // Before the poke and gizmo presses, so they see how many fingers are down.
  canvas.addEventListener('pointerdown', onFingerDown, { capture: true });
  window.addEventListener('pointerup', onFingerUp, { capture: true });
  window.addEventListener('pointercancel', onFingerUp, { capture: true });
  canvas.addEventListener('pointerdown', onPokeDown, { capture: true });
  canvas.addEventListener('pointerup', onPokeUp, { capture: true });
  canvas.addEventListener('pointercancel', onPokeCancel);
  canvas.addEventListener('lostpointercapture', onLostCapture);
  // After the pick hover above has set its cursor.
  canvas.addEventListener('pointermove', onPokeHover);
  canvas.addEventListener('pointermove', onPokeDrag);
  canvas.addEventListener('pointerleave', onPokeLeave);

  /** Each stick view by the handle `addStickView` returned (the gizmo's target names it). */
  const stickViewOfHandle = new WeakMap<object, StickView>();
  // The builder's drag gizmo (#46). Registered after the pick and poke hovers, so its cursor wins.
  const gizmo = createGizmo({
    scene,
    camera,
    canvas,
    controls,
    raycaster,
    setRay,
    aimAt,
    requestRender,
    meshOf: (handle) => {
      const view = stickViewOfHandle.get(handle);
      return view && stickViews.includes(view) ? view.mesh : undefined;
    },
    stickMeshes: () => stickViews.map((v) => v.mesh),
    blocked: () => pokeTool !== undefined || fingers.size > 1,
    cancelClick: () => {
      downAt = undefined;
    },
    clickSlopPx: CLICK_SLOP_PX,
  });

  const render = (simStateKey?: string, frame?: number, alpha?: number): boolean => {
    // Every frame, so damping keeps easing the camera.
    controls.update();
    if (cameraMovedSinceDraw()) gate.request();
    // A highlight can change without a sim step (e.g. the debug overlay turns stability tracking
    // on or off while paused). Reading it is cheap; drawing is not, so compare first.
    for (const view of stickViews) {
      const glowing = view.highlight?.() ?? false;
      if (glowing !== view.glowing) {
        view.glowing = glowing;
        gate.request();
      }
    }
    if (simStateKey !== undefined) gate.noteState(simStateKey);
    // While playing, α moves between physics frames, so each display frame draws a new pose
    // (#30). Paused, α is undefined and unchanging; the change to undefined draws once, snapping
    // to the exact frame.
    if (alpha !== drawAlpha) gate.request();
    drawFrame = frame ?? Number.NaN;
    drawAlpha = alpha;
    // The rod (#125) animates on the display clock, and its strike's contact sends the poke.
    const now = performance.now();
    if (pokeTool && strike.current === 'aiming' && !pokeTool.canPoke()) strike.hide(now);
    const wasBusy = strike.busy;
    if (strike.update(now)) gate.request();
    if (wasBusy && strike.current === 'aiming') reaimRod();
    if (!gate.consume()) return false;
    syncViews();
    syncRod();
    renderer.render(scene, camera);
    drawnPosition.copy(camera.position);
    drawnQuaternion.copy(camera.quaternion);
    drawnTarget.copy(controls.target);
    return true;
  };

  // Clean captures (#169) draw the shared scene on their own renderer: a transparent, antialiased
  // canvas whose drawing buffer survives until it is encoded. The view's renderer stays opaque and
  // on demand. Made on the first capture and kept; a lost context makes a new one.
  let captureRenderer: THREE.WebGLRenderer | undefined;
  const captureCamera = new THREE.PerspectiveCamera();
  const capturePoint = new THREE.Vector3();
  const captureViewPoint = new THREE.Vector3();
  const captureRendererReady = (): THREE.WebGLRenderer => {
    if (captureRenderer && !captureRenderer.getContext().isContextLost()) return captureRenderer;
    captureRenderer?.dispose();
    const r = new THREE.WebGLRenderer({
      canvas: document.createElement('canvas'),
      alpha: true,
      antialias: true,
      preserveDrawingBuffer: true,
    });
    r.setPixelRatio(1);
    r.setClearColor(0x000000, 0);
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    captureRenderer = r;
    return r;
  };
  /** The largest image the capture renderer can draw, px. */
  const captureLimit = (r: THREE.WebGLRenderer): number => {
    const gl = r.getContext();
    const dims = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as ArrayLike<number> | null;
    return Math.min(
      gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number,
      r.capabilities.maxTextureSize,
      dims?.[0] ?? Infinity,
      dims?.[1] ?? Infinity,
    );
  };

  const capture = async (
    longEdge: number,
    thumbnailLongEdge: number,
  ): Promise<SceneCapture | undefined> => {
    const subjects = [...views.map((v) => v.mesh), ...stickViews.map((v) => v.mesh)].filter(
      (mesh) => mesh.visible,
    );
    const { clientWidth: width, clientHeight: height } = canvas;
    if (subjects.length === 0 || width === 0 || height === 0) return undefined;

    // Frame the sticks: project every vertex as the view's camera sees it.
    scene.updateMatrixWorld();
    camera.updateMatrixWorld();
    const points: CaptureFramePoint[] = [];
    let allInFront = true;
    for (const mesh of subjects) {
      const position = mesh.geometry.getAttribute('position');
      for (let i = 0; i < position.count; i++) {
        capturePoint.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
        captureViewPoint.copy(capturePoint).applyMatrix4(camera.matrixWorldInverse);
        if (captureViewPoint.z > -camera.near) allInFront = false;
        capturePoint.project(camera);
        points.push({
          x: ((capturePoint.x + 1) / 2) * width,
          y: ((1 - capturePoint.y) / 2) * height,
        });
      }
    }

    const r = captureRendererReady();
    const frame = captureFrame({
      viewWidth: width,
      viewHeight: height,
      points,
      allInFront,
      longEdge: Math.min(longEdge, captureLimit(r)),
    });
    captureCamera.copy(camera);
    captureCamera.setViewOffset(width, height, frame.x, frame.y, frame.width, frame.height);
    captureCamera.updateMatrixWorld();
    r.setSize(frame.outputWidth, frame.outputHeight, false);

    // Only the sticks and the lights; put everything back before the view's next frame.
    const keep = new Set<THREE.Object3D>(subjects);
    const hidden: THREE.Object3D[] = [];
    for (const child of scene.children) {
      if (child.visible && !keep.has(child) && !(child instanceof THREE.Light)) {
        child.visible = false;
        hidden.push(child);
      }
    }
    const background = scene.background;
    scene.background = null;
    // UI highlights are not the bomb (#171): draw each stick in its base colour, keeping the
    // tension colours, with no slip glow.
    const highlighted = stickViews.filter(
      (v) => v.mesh.visible && (v.glowing || !sameRgb(v.shownColor, v.baseColor)),
    );
    try {
      for (const view of highlighted) paintStickView(view, view.baseColor, 0);
      r.render(scene, captureCamera);
    } finally {
      scene.background = background;
      for (const child of hidden) child.visible = true;
      // The view's next frame draws as before; nothing is redrawn now.
      for (const view of highlighted) {
        paintStickView(view, view.shownColor, view.glowing ? SLIP_GLOW_INTENSITY : 0);
      }
    }

    const thumbnailScale = Math.min(
      1,
      thumbnailLongEdge / Math.max(frame.outputWidth, frame.outputHeight),
    );
    const thumbnailCanvas = scaleImage(
      r.domElement,
      Math.max(1, Math.round(frame.outputWidth * thumbnailScale)),
      Math.max(1, Math.round(frame.outputHeight * thumbnailScale)),
    );
    // Both copy the canvas now (`toBlob` snapshots its bitmap when called); encoding is async.
    const encoding = Promise.all([canvasToBlob(r.domElement), canvasToBlob(thumbnailCanvas)]);
    // Give back the 3000 px colour, depth and MSAA buffers between captures (phones, #169).
    r.setSize(1, 1, false);
    releaseCanvas(thumbnailCanvas);
    const [image, thumbnail] = await encoding;
    return { image, width: frame.outputWidth, height: frame.outputHeight, thumbnail };
  };

  const resize = () => {
    const { clientWidth: width, clientHeight: height } = canvas;
    if (width === 0 || height === 0) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    requestRender(); // setSize clears the canvas
  };

  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();
  // A restored context has a blank canvas.
  canvas.addEventListener('webglcontextrestored', requestRender);

  let homeView: HomeView = 'work-area';
  const handle: SceneHandle = {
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
      viewObjects.push(mesh);
      viewDisposables.push(geometry, material);
      requestRender();
    },
    addStickView(source, params, color = STICK_COLOR, onPick, options = {}) {
      const template = buildStickMeshTemplate({
        length: params.length,
        segmentLength: params.segmentLength,
        thickness: 2 * params.segmentHalfExtents.y,
        width: 2 * params.segmentHalfExtents.z,
        endRadius: params.endRadius,
        squareEnds: options.squareEnds === true,
      });
      const geometry = new THREE.BufferGeometry();
      const position = new THREE.BufferAttribute(new Float32Array(template.vertexCount * 3), 3);
      const normal = new THREE.BufferAttribute(new Float32Array(template.vertexCount * 3), 3);
      const colors = new THREE.BufferAttribute(new Float32Array(template.vertexCount * 3), 3);
      position.setUsage(THREE.DynamicDrawUsage);
      normal.setUsage(THREE.DynamicDrawUsage);
      colors.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute('position', position);
      geometry.setAttribute('normal', normal);
      geometry.setAttribute('color', colors);
      geometry.setIndex(new THREE.BufferAttribute(template.indices, 1));
      // Filled every frame by the deformer (`syncViews`); set here so three.js never computes it.
      geometry.boundingSphere = new THREE.Sphere();
      // The vertex colours carry the stick colour (tension-mapped); the material stays white.
      const material = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        roughness: 0.7,
        emissive: SLIP_GLOW_COLOR,
        emissiveIntensity: 0,
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      scene.add(mesh);
      const deformer = new StickMeshDeformer(template, params.segmentLength);
      const relaxedColor = new THREE.Color(color);
      const colorizer = new TensionColorizer(
        template.ringS,
        template.vertexRing,
        params.segmentLength,
        stressRatioPerRadian(params),
        {
          relaxed: linearRgb(color),
          half: linearRgb(TENSION_HALF_COLOR),
          full: linearRgb(TENSION_FULL_COLOR),
        },
      );
      const view: StickView = {
        source,
        interpolator: new SegmentPoseInterpolator(source.segmentCount),
        deformer,
        colorizer,
        baseColor: linearRgb(color),
        shownColor: linearRgb(color),
        geometry,
        material,
        highlight: options.highlight,
        glowing: options.highlight?.() ?? false,
        mesh,
        onPick,
      };
      stickViews.push(view);
      viewObjects.push(mesh);
      viewDisposables.push(geometry, material);
      syncStickView(view); // valid geometry (and bounds) before the first frame
      // That read used the last draw's frame number; the first real draw snaps again at its own.
      view.interpolator.snap();
      requestRender();
      const handle: StickViewHandle = {
        setColor(c) {
          // The material stays white; the vertex colours carry the stick colour. The next
          // draw repaints them (`syncViews`).
          if (relaxedColor.equals(scratchColor.set(c))) return;
          relaxedColor.copy(scratchColor);
          view.shownColor = linearRgb(c);
          colorizer.setRelaxedColor(view.shownColor);
          requestRender();
        },
      };
      stickViewOfHandle.set(handle, view);
      return handle;
    },
    addPressPointView(read, shape, onPick) {
      const group = new THREE.Group();
      // Capsule axis is local y, like the sim's CapsuleShape.
      const geometry = new THREE.CapsuleGeometry(
        simToRender(shape.radius),
        simToRender(2 * shape.halfLength),
        6,
        16,
      );
      const mesh = new THREE.Mesh(geometry, pressMaterial);
      mesh.castShadow = true;
      group.add(mesh);
      const hitGeometry = new THREE.CapsuleGeometry(
        simToRender(PRESS_POINT_PICK_RADIUS),
        simToRender(2 * shape.halfLength),
        2,
        8,
      );
      const hit = new THREE.Mesh(hitGeometry, hitMaterial);
      group.add(hit);
      const arrow = new THREE.ArrowHelper(
        new THREE.Vector3(0, -1, 0),
        new THREE.Vector3(),
        ARROW_MIN_LENGTH,
        ARROW_COLOR_IDLE,
      );
      scene.add(group, arrow);
      pressViews.push({ read, radius: shape.radius, group, arrow, hit, onPick });
      viewObjects.push(group, arrow);
      // Only the arrow's materials: ArrowHelper.dispose() would also free the line and cone
      // geometry that three.js shares between all arrows.
      viewDisposables.push(
        geometry,
        hitGeometry,
        arrow.line.material as THREE.Material,
        arrow.cone.material as THREE.Material,
      );
      syncViews();
      requestRender();
    },
    clearViews() {
      for (const object of viewObjects) scene.remove(object);
      for (const d of viewDisposables) d.dispose();
      viewObjects = [];
      viewDisposables = [];
      views.length = 0;
      stickViews.length = 0;
      pressViews.length = 0;
      gizmo.set(undefined);
      // The rod's stick is gone: so is the rod, and a strike on its way never pokes.
      strike.reset();
      rodAim = undefined;
      landed = false;
      rod.hide();
      canvas.style.cursor = '';
      requestRender();
    },
    setPokeTool(tool) {
      pokeTool = tool;
      if (!tool) {
        // A finger may stay down after the tool goes off: OrbitControls still tracks it (#116).
        endPoke({ keepCapture: poke?.touch ?? false });
        cancelPointerStrike();
        hoverAt = undefined;
        canvas.style.cursor = '';
      }
    },
    strike(source, point, direction, strength, onContact) {
      const view = stickViews.find((v) => v.source === source);
      // Not over a pointer's press (its release strikes), nor a strike still landing: the caller
      // pokes at once then.
      if (!view || poke || strike.striking) return false;
      const d = new THREE.Vector3(direction.x, direction.y, direction.z);
      if (!(d.lengthSq() > 0)) return false;
      const renderPoint = new THREE.Vector3(point.x, point.y, point.z).multiplyScalar(
        simToRender(1),
      );
      aimRod(view, renderPoint, d);
      const now = performance.now();
      if (!strike.release(now, strength, onContact)) return false;
      buttonStrike = true;
      // The mouse is still over the view with the tool on: the rod goes back to it after.
      if (hoverAt && pokeTool) strike.aim(now);
      return true;
    },
    get pokeRod() {
      const tip = rod.tip;
      const toSim = lengthToSim(1);
      return {
        phase: strike.current,
        tip: tip && { x: tip.x * toSim, y: tip.y * toSim, z: tip.z * toSim },
        strikes: strike.strikes,
        contacts: strike.contacts,
        lastThrustMs: strike.lastThrustMs,
      };
    },
    setGizmo(target) {
      gizmo.set(target);
    },
    project(point) {
      const v = new THREE.Vector3(simToRender(point.x), simToRender(point.y), simToRender(point.z));
      v.project(camera);
      const rect = canvas.getBoundingClientRect();
      return {
        x: rect.left + ((v.x + 1) / 2) * rect.width,
        y: rect.top + ((1 - v.y) / 2) * rect.height,
      };
    },
    setGroundColor(color) {
      groundMaterial.color.set(color);
      requestRender();
    },
    setHomeView(home) {
      if (home === homeView) return;
      homeView = home;
      const { position, target } = HOME_VIEWS[home];
      controls.position0.copy(position);
      controls.target0.copy(target);
      handle.resetView();
    },
    resetView() {
      // With damping on, leftover rotate/pan momentum would keep moving the camera after the
      // reset. An update with damping off applies and clears it; then restore the saved view.
      controls.enableDamping = false;
      controls.update();
      controls.reset();
      controls.enableDamping = true;
      requestRender(); // the next frame would see the move; this also covers no move
    },
    cameraPose() {
      const { x, y, z } = camera.position;
      const t = controls.target;
      return { position: { x, y, z }, target: { x: t.x, y: t.y, z: t.z } };
    },
    requestRender,
    render,
    capture,
    snapPoses() {
      for (const view of stickViews) view.interpolator.snap();
      requestRender();
    },
    get renderedFrames() {
      return gate.drawnFrames;
    },
    quality: {
      tier,
      rendererName: rendererInfo.rendererName,
      majorPerformanceCaveat: rendererInfo.majorPerformanceCaveat,
      get antialias() {
        return renderer.getContext().getContextAttributes()?.antialias ?? false;
      },
      get shadowMapSize() {
        return sun.shadow.mapSize.x;
      },
    },
    dispose() {
      observer.disconnect();
      canvas.removeEventListener('webglcontextrestored', requestRender);
      canvas.removeEventListener('keydown', onZoomKey);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerdown', onFingerDown, { capture: true });
      window.removeEventListener('pointerup', onFingerUp, { capture: true });
      window.removeEventListener('pointercancel', onFingerUp, { capture: true });
      canvas.removeEventListener('pointerdown', onPokeDown, { capture: true });
      canvas.removeEventListener('pointerup', onPokeUp, { capture: true });
      canvas.removeEventListener('pointercancel', onPokeCancel);
      canvas.removeEventListener('lostpointercapture', onLostCapture);
      canvas.removeEventListener('pointermove', onPokeHover);
      canvas.removeEventListener('pointermove', onPokeDrag);
      canvas.removeEventListener('pointerleave', onPokeLeave);
      motionQuery?.removeEventListener?.('change', onMotionPreference);
      gizmo.dispose();
      controls.dispose();
      for (const d of [...viewDisposables, ...disposables]) d.dispose();
      captureRenderer?.dispose();
      renderer.dispose();
    },
  };
  return handle;
}

/** A colour as linear RGB (what vertex colours need under three.js colour management). */
function linearRgb(color: THREE.ColorRepresentation): Rgb {
  const c = new THREE.Color(color);
  return [c.r, c.g, c.b];
}

function sameRgb(a: Rgb, b: Rgb): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}
