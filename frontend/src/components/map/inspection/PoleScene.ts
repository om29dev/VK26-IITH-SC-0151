import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { HardwareModule, ModuleState } from './poleHardware';
import { MODULE_STATE_LABEL } from './poleHardware';
import { bolts, contactShadow, crossarm, grainTexture, shadowed } from './poleParts';
import { arc, buildNetwork, nodePosition, tag, type SceneLink, type SceneNode } from './networkLayer';
import { BOX, EXITS, buildInterior, buildShell, easeOutBack, type Interior, type NodeLight } from './sensorBox';

/*
 * Procedural model of a deployed NIRIKSHA pole. Units are metres, +y is up,
 * -z is north. Nothing here animates on a timer pretending to be telemetry:
 * pings, mesh pulses and USB pulses are fired by emitPacket(), which the React
 * layer calls when a new packet actually arrives.
 */

export interface SceneModule {
  spec: HardwareModule;
  state: ModuleState;
  reading: string | null;
}

export interface SceneNeighbour {
  id: number;
  label: string;
  isRoot: boolean;
  online: boolean;
  distanceM: number;
  /** Bearing from the inspected pole, degrees clockwise from north */
  bearingDeg: number;
}

export interface PoleSceneState {
  poleId: number;
  isRoot: boolean;
  online: boolean;
  modules: SceneModule[];
  nodes: SceneNode[];
  links: SceneLink[];
  pitchDeg: number | null;
  rollDeg: number | null;
  tiltedBySwitch: boolean;
  waterDepthCm: number | null;
  showLabels: boolean;
}

interface Pulse {
  mesh: THREE.Mesh;
  curve: THREE.Curve<THREE.Vector3>;
  t: number;
  speed: number;
  onDone?: () => void;
}

interface Ping {
  mesh: THREE.Mesh;
  age: number;
  from: number;
  to: number;
}

const COLOURS = {
  root: '#16a34a',
  relay: '#2563eb',
  offline: '#dc2626',
  link: '#2f7bff',
  linkDown: '#94a3b8',
  steel: '#a3adb8'
};

const POLE_HEIGHT = 7;
const BASE_Y = 0.29;
const ENCLOSURE_Y = 3.0;
const INTRO_SECONDS = 2.1;
const NODE_CAMERA = new THREE.Vector3(4.5, 3.9, 5.9);
const NODE_TARGET = new THREE.Vector3(0, 2.5, 0);
const OVERHEAD = new THREE.Vector3(1.5, 46, 6);
const DOOR_SECONDS = 0.9;
const REVEAL_SECONDS = 1.6;
/** Camera offset from the box when it is open, in the pole's frame */
const BOX_VIEW = new THREE.Vector3(0.28, 0.08, 0.98);
const MIN_DISTANCE = { pole: 4.5, box: 0.45 };

const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

const radiusAt = (y: number) => 0.11 - ((y - BASE_Y) / POLE_HEIGHT) * 0.035;

export class PoleScene {
  private readonly host: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly labelRenderer: CSS2DRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(40, 1, 0.1, 200);
  private readonly controls: OrbitControls;
  private readonly clock = new THREE.Clock();
  private readonly resizeObserver: ResizeObserver;
  private readonly reducedMotion: boolean;

  private readonly poleRoot = new THREE.Group();
  private readonly tiltGroup = new THREE.Group();
  private readonly linkGroup = new THREE.Group();
  private readonly fxGroup = new THREE.Group();
  private water: THREE.Mesh | null = null;
  private readonly concreteGrain = grainTexture(64, 190, 255, 3);
  private readonly groundGrain = grainTexture(128, 225, 255, 40);
  private readonly zincGrain = grainTexture(32, 150, 255, 4);
  private statusLed: THREE.Mesh | null = null;
  private signature = '';
  private state: PoleSceneState | null = null;

  private pulses: Pulse[] = [];
  private pings: Ping[] = [];
  private glows: { mat: THREE.MeshStandardMaterial; base: number; t: number }[] = [];
  private anchors = new Map<string, THREE.Vector3>();
  private nodeAnchors = new Map<number, THREE.Vector3>();
  private beacons = new Map<number, THREE.Mesh>();
  private view: 'network' | 'node' = 'network';
  private radius = 0;
  private ground!: THREE.Mesh;
  private grid!: THREE.GridHelper;
  private usbPath: THREE.CatmullRomCurve3 | null = null;

  private introT = 1;
  private introStartedAt = 0;
  private readonly introFrom = new THREE.Vector3();
  private readonly introTo = new THREE.Vector3();
  private readonly targetFrom = new THREE.Vector3(0, 0, 0);
  private readonly targetTo = new THREE.Vector3();
  private frame = 0;
  private slowFrames = 0;
  private sampledFrames = 0;
  private degraded = false;
  private disposed = false;

  // Sensor box: door swing and the parts settling onto the board
  private poseCover: ((t: number) => void) | null = null;
  private interior: Interior | null = null;
  private interiorLight: THREE.PointLight | null = null;
  private boxPick: THREE.Object3D[] = [];
  private closedTags = new THREE.Group();
  private openTags = new THREE.Group();
  private boxOpen = false;
  private doorT = 0;
  private revealT = 0;
  private boxAnimating = false;
  private readonly onBoxChange?: (open: boolean) => void;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private pressAt: { x: number; y: number; t: number } | null = null;

  constructor(host: HTMLElement, opts: { reducedMotion: boolean; onBoxChange?: (open: boolean) => void }) {
    this.host = host;
    this.reducedMotion = opts.reducedMotion;
    this.onBoxChange = opts.onBoxChange;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.95;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // Every shadow caster is static between rebuilds, so the map is redrawn only when one happens
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.domElement.style.display = 'block';
    host.appendChild(this.renderer.domElement);

    this.labelRenderer = new CSS2DRenderer();
    const ld = this.labelRenderer.domElement;
    ld.style.position = 'absolute';
    ld.style.inset = '0';
    ld.style.pointerEvents = 'none';
    host.appendChild(ld);

    this.buildEnvironment();
    this.scene.add(this.poleRoot, this.linkGroup, this.fxGroup);
    this.poleRoot.add(this.tiltGroup);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.enablePan = false;
    this.controls.minDistance = 4.5;
    this.controls.maxDistance = 30;
    this.controls.maxPolarAngle = 1.48;

    const canvas = this.renderer.domElement;
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointermove', this.onPointerMove);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(host);
    this.resize();
    this.playIntro();
    this.loop();
  }

  get isBoxOpen() {
    return this.boxOpen;
  }

  /** Opens or shuts the sensor box; the camera moves in to the board, or back out to the pole. */
  setBoxOpen(open: boolean) {
    if (open === this.boxOpen || !this.poseCover) return;
    this.boxOpen = open;
    this.boxAnimating = true;
    if (open) this.view = 'node';
    if (this.reducedMotion) {
      this.doorT = this.revealT = open ? 1 : 0;
    }
    const target = this.worldOf(new THREE.Vector3(0, ENCLOSURE_Y, this.boxZ()));
    if (open) {
      const offset = BOX_VIEW.clone().applyQuaternion(this.tiltGroup.quaternion);
      this.flyTo(target.clone().add(offset), target);
    } else {
      this.flyTo(NODE_CAMERA, NODE_TARGET);
    }
    this.onBoxChange?.(open);
  }

  private flyTo(position: THREE.Vector3, target: THREE.Vector3) {
    this.labelRenderer.domElement.classList.remove('nk-pole3d-overview');
    this.introFrom.copy(this.camera.position);
    this.targetFrom.copy(this.controls.target);
    this.introTo.copy(position);
    this.targetTo.copy(target);
    this.controls.minDistance = Math.min(this.controls.minDistance, MIN_DISTANCE.box);
    if (this.reducedMotion) {
      this.introT = 1;
      this.camera.position.copy(position);
      this.controls.target.copy(target);
      this.controls.minDistance = this.boxOpen ? MIN_DISTANCE.box : MIN_DISTANCE.pole;
      return;
    }
    this.introT = 0;
    this.introStartedAt = performance.now();
    this.controls.enabled = false;
  }

  /** The box stands off the pole on a bracket far enough that its mounting plate clears the shaft */
  private boxZ() {
    return radiusAt(ENCLOSURE_Y) + BOX.PLATE / 2 + 0.01;
  }

  // A click is a press and release that barely moved; a drag orbits the camera instead
  private onPointerDown = (e: PointerEvent) => {
    this.pressAt = { x: e.clientX, y: e.clientY, t: performance.now() };
  };

  private onPointerUp = (e: PointerEvent) => {
    const press = this.pressAt;
    this.pressAt = null;
    if (!press || Math.hypot(e.clientX - press.x, e.clientY - press.y) > 6 || performance.now() - press.t > 600) return;
    if (this.hitsBox(e)) this.setBoxOpen(!this.boxOpen);
  };

  private onPointerMove = (e: PointerEvent) => {
    if (e.buttons !== 0) return;
    this.renderer.domElement.style.cursor = this.hitsBox(e) ? 'pointer' : '';
  };

  private hitsBox(e: PointerEvent) {
    if (!this.boxPick.length) return false;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    return this.raycaster.intersectObjects(this.boxPick, false).length > 0;
  }

  /** Camera travels from a map-like overhead view down to the pole. */
  playIntro(fromHere = false) {
    const goal = this.view === 'network' && this.state?.nodes.length ? this.overview() : null;
    this.introTo.copy(goal?.position ?? NODE_CAMERA);
    this.targetTo.copy(goal?.target ?? NODE_TARGET);
    this.labelRenderer.domElement.classList.toggle('nk-pole3d-overview', Boolean(goal));
    if (this.reducedMotion) {
      this.introT = 1;
      this.camera.position.copy(this.introTo);
      this.controls.target.copy(this.targetTo);
      return;
    }
    this.introT = 0;
    this.introStartedAt = performance.now();
    if (fromHere) {
      this.introFrom.copy(this.camera.position);
      this.targetFrom.copy(this.controls.target);
    } else {
      this.introFrom.copy(this.targetTo).add(OVERHEAD);
      this.targetFrom.set(this.targetTo.x, 0, this.targetTo.z);
      this.camera.position.copy(this.introFrom);
      this.controls.target.copy(this.targetFrom);
    }
    this.controls.enabled = false;
  }

  resetView() {
    this.playIntro();
  }

  setState(next: PoleSceneState) {
    const poleChanged = this.state?.poleId !== next.poleId;
    this.state = next;
    const sig = JSON.stringify([
      next.poleId,
      next.online,
      next.showLabels,
      next.modules.map((m) => [m.spec.id, m.state, m.reading]),
      next.nodes.map((n) => [n.id, n.label, n.online, n.hazard, Math.round(n.distanceM), Math.round(n.bearingDeg)]),
      next.links.map((l) => [l.from, l.to]),
      next.pitchDeg === null ? null : Math.round(next.pitchDeg),
      next.rollDeg === null ? null : Math.round(next.rollDeg),
      next.tiltedBySwitch,
      next.waterDepthCm === null ? null : Math.round(next.waterDepthCm)
    ]);
    if (sig === this.signature) return;
    this.signature = sig;
    if (poleChanged && this.boxOpen) {
      // Another pole: start it with its box shut
      this.boxOpen = false;
      this.doorT = this.revealT = 0;
      this.controls.minDistance = MIN_DISTANCE.pole;
      this.onBoxChange?.(false);
    }
    this.rebuild();
    if (poleChanged) {
      this.clearFx();
      this.playIntro();
    }
  }

  /** A packet from `fromPoleId` has just been received by the dashboard. */
  emitPacket(fromPoleId: number) {
    const st = this.state;
    if (!st || this.disposed) return;

    if (fromPoleId === st.poleId) {
      for (const m of st.modules) {
        if (m.state !== 'live') continue;
        if (m.spec.kind === 'ultrasonic') this.spawnPing();
        this.flashModule(m.spec.id);
      }
    }
    this.relayPacket(fromPoleId, new Set());
  }

  /** The packet reached the dashboard, so it crossed the mesh: show it hop by hop to its gateway. */
  private relayPacket(id: number, visited: Set<number>) {
    const st = this.state;
    if (!st || this.disposed) return;
    visited.add(id);
    const link = st.links.find((l) => l.from === id);
    const from = this.nodeAnchors.get(id);
    const to = link && this.nodeAnchors.get(link.to);
    if (link && from && to && !visited.has(link.to)) {
      this.spawnPulse(arc(from, to), link.colour, () => this.relayPacket(link.to, visited));
    } else if (id === st.poleId && st.isRoot) {
      this.sendDownUsb();
    }
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('pointerdown', this.onPointerDown);
    canvas.removeEventListener('pointerup', this.onPointerUp);
    canvas.removeEventListener('pointermove', this.onPointerMove);
    this.controls.dispose();
    this.clearGroup(this.tiltGroup);
    this.clearGroup(this.linkGroup);
    this.clearFx();
    this.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat?.dispose();
    });
    this.scene.environment?.dispose();
    for (const t of [this.concreteGrain, this.groundGrain, this.zincGrain]) t.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.labelRenderer.domElement.remove();
  }

  // ---------------------------------------------------------------- build

  private buildEnvironment() {
    const sky = new THREE.Color('#e7f0fb');
    this.scene.background = sky;
    this.scene.fog = new THREE.Fog(sky, 30, 70);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    this.scene.add(new THREE.HemisphereLight('#ffffff', '#aebdd0', 0.7));
    const sun = new THREE.DirectionalLight('#ffffff', 1.8);
    sun.position.set(7, 14, 8);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -9;
    sun.shadow.camera.right = 9;
    sun.shadow.camera.top = 11;
    sun.shadow.camera.bottom = -4;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.02;
    this.scene.add(sun);

    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(40, 72),
      new THREE.MeshStandardMaterial({ color: '#cdd8e4', map: this.groundGrain, roughness: 0.96 })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.scene.add(ground);
    this.ground = ground;

    const pad = new THREE.Mesh(
      new THREE.CircleGeometry(1.6, 48),
      new THREE.MeshStandardMaterial({ color: '#b3bdc9', map: this.concreteGrain, roughness: 0.9 })
    );
    pad.rotation.x = -Math.PI / 2;
    pad.position.y = 0.004;
    pad.receiveShadow = true;
    this.scene.add(pad);

    const contact = contactShadow(0.95, 0.45);
    contact.position.y = 0.008;
    this.scene.add(contact);

    const grid = new THREE.GridHelper(60, 60, '#b2c2d4', '#c7d3e1');
    grid.position.y = 0.006;
    const gm = grid.material as THREE.Material;
    gm.transparent = true;
    gm.opacity = 0.55;
    this.scene.add(grid);
    this.grid = grid;
  }

  private rebuild() {
    const st = this.state;
    if (!st) return;
    this.clearGroup(this.tiltGroup);
    this.clearGroup(this.linkGroup);
    this.anchors.clear();
    this.nodeAnchors.clear();
    this.beacons.clear();
    this.glows = [];
    this.statusLed = null;
    this.usbPath = null;
    if (this.water) {
      this.scene.remove(this.water);
      this.water.geometry.dispose();
      (this.water.material as THREE.Material).dispose();
      this.water = null;
    }

    // Measured tilt (MPU6050) takes precedence; the SW-520D switch only knows "tilted", not by how much.
    if (st.pitchDeg !== null && st.rollDeg !== null) {
      this.tiltGroup.rotation.set(THREE.MathUtils.degToRad(st.pitchDeg), 0, THREE.MathUtils.degToRad(-st.rollDeg));
    } else {
      this.tiltGroup.rotation.set(0, 0, st.tiltedBySwitch ? THREE.MathUtils.degToRad(12) : 0);
    }
    this.tiltGroup.updateMatrixWorld(true);

    this.buildPoleStructure();
    this.buildEnclosure(st);
    const usb = st.modules.find((m) => m.spec.kind === 'usb');
    if (usb) this.buildGatewayLink(usb);

    this.buildNetwork(st);
    this.applyBoxPose();
    for (const g of this.glows) g.mat.emissiveIntensity = g.base;
    this.renderer.shadowMap.needsUpdate = true;

    if (st.waterDepthCm !== null && st.waterDepthCm > 0) {
      const depth = Math.min(st.waterDepthCm / 100, 1.6);
      this.water = new THREE.Mesh(
        new THREE.CircleGeometry(5.5, 64),
        new THREE.MeshPhysicalMaterial({ color: '#3b82f6', transparent: true, opacity: 0.32, roughness: 0.08, metalness: 0, clearcoat: 1 })
      );
      this.water.rotation.x = -Math.PI / 2;
      this.water.position.y = depth;
      this.water.userData.baseY = depth;
      this.scene.add(this.water);
      this.addLabel(this.linkGroup, new THREE.Vector3(-3.6, depth + 0.05, 2.2), `<b>Water</b><span>${st.waterDepthCm.toFixed(1)} cm measured</span>`, 'live', 'water');
    }
  }

  private buildPoleStructure() {
    const concrete = new THREE.MeshStandardMaterial({ color: '#948e88', map: this.concreteGrain, bumpMap: this.concreteGrain, bumpScale: 0.6, roughness: 0.92 });
    const steel = new THREE.MeshStandardMaterial({ color: COLOURS.steel, metalness: 0.85, roughness: 0.55, roughnessMap: this.zincGrain });
    const darkSteel = new THREE.MeshStandardMaterial({ color: '#6b7684', metalness: 0.8, roughness: 0.4 });

    const foundation = this.mesh(new THREE.CylinderGeometry(0.42, 0.46, 0.25, 48), concrete);
    foundation.position.y = 0.125;
    this.poleRoot.add(foundation);

    const plate = this.mesh(new RoundedBoxGeometry(0.46, 0.035, 0.46, 2, 0.01), darkSteel);
    plate.position.y = 0.268;
    this.tiltGroup.add(plate);
    this.tiltGroup.add(bolts([[0.17, 0.3, 0.17], [-0.17, 0.3, 0.17], [0.17, 0.3, -0.17], [-0.17, 0.3, -0.17]], darkSteel));

    // Triangular stiffeners welded between the shaft and the base plate
    const profile = new THREE.Shape().moveTo(0, 0).lineTo(0.09, 0).lineTo(0, 0.2);
    const gusset = new THREE.ExtrudeGeometry(profile, { depth: 0.014, bevelEnabled: false }).translate(radiusAt(BASE_Y) - 0.004, 0, -0.007);
    for (let i = 0; i < 4; i++) {
      const fin = this.mesh(gusset, darkSteel);
      fin.position.y = BASE_Y - 0.004;
      fin.rotation.y = (i * Math.PI) / 2;
      this.tiltGroup.add(fin);
    }

    const shaft = this.mesh(new THREE.CylinderGeometry(radiusAt(BASE_Y + POLE_HEIGHT), radiusAt(BASE_Y), POLE_HEIGHT, 24), steel);
    shaft.position.y = BASE_Y + POLE_HEIGHT / 2;
    this.tiltGroup.add(shaft);

    const cap = this.mesh(new THREE.SphereGeometry(radiusAt(BASE_Y + POLE_HEIGHT) * 1.05, 24, 8, 0, Math.PI * 2, 0, Math.PI / 2), darkSteel);
    cap.position.y = BASE_Y + POLE_HEIGHT;
    this.tiltGroup.add(cap);

    const armY = BASE_Y + POLE_HEIGHT - 0.3;
    this.tiltGroup.add(crossarm(armY, radiusAt(armY), darkSteel));

    // Hand-hole door near the base, as on a real street pole
    const door = this.mesh(new RoundedBoxGeometry(0.09, 0.26, 0.02, 2, 0.008), darkSteel);
    door.position.set(0, 0.85, radiusAt(0.85) + 0.004);
    this.tiltGroup.add(door);
    this.tiltGroup.add(bolts([[0, 0.95, radiusAt(0.85) + 0.008], [0, 0.75, radiusAt(0.85) + 0.008]], steel));
  }

  private buildEnclosure(st: PoleSceneState) {
    const r = radiusAt(ENCLOSURE_Y);
    const z = this.boxZ();
    const band = new THREE.MeshStandardMaterial({ color: '#4b5563', metalness: 0.7, roughness: 0.35 });

    // Two straps round the pole carry a bracket out to the back of the box
    for (const dy of [-0.08, 0.08]) {
      const strap = this.mesh(new THREE.TorusGeometry(r + 0.006, 0.012, 8, 32), band);
      strap.rotation.x = Math.PI / 2;
      strap.position.y = ENCLOSURE_Y + dy;
      this.tiltGroup.add(strap);
    }
    const reach = z - BOX.D / 2 - r;
    const bracket = this.mesh(new THREE.BoxGeometry(0.06, 0.2, reach), band);
    bracket.position.set(0, ENCLOSURE_Y, r + reach / 2);
    this.tiltGroup.add(bracket);

    // Cover LEDs: green while packets are fresh, red once the node has gone quiet, none before any data
    const mcu = st.modules.find((m) => m.spec.kind === 'mcu');
    const light: NodeLight = st.online ? 'online' : mcu?.state === 'no_data' ? 'none' : 'offline';
    const shell = buildShell(light);
    shell.group.position.set(0, ENCLOSURE_Y, z);
    this.tiltGroup.add(shell.group);
    this.poseCover = shell.poseCover;
    this.statusLed = shell.led;
    this.boxPick = shell.pickables;

    const inside = st.modules
      .filter((m) => m.spec.kind !== 'usb')
      .map((m) => ({
        id: m.spec.id,
        kind: m.spec.kind,
        live: m.state === 'live',
        dim: m.state === 'not_reported' || m.state === 'not_connected' || m.state === 'no_data'
      }));
    const interior = buildInterior(inside, { gateway: st.isRoot });
    interior.root.position.set(0, ENCLOSURE_Y, z);
    this.tiltGroup.add(interior.root);
    this.interior = interior;
    for (const [id, mats] of interior.glow) {
      for (const mat of mats) this.glows.push({ mat, base: id === 'esp32' ? 0.4 : 0, t: 0 });
    }

    this.interiorLight = new THREE.PointLight('#fff4e0', 0, 0.7, 1.8);
    this.interiorLight.position.set(0, ENCLOSURE_Y + 0.12, z + 0.06);
    this.tiltGroup.add(this.interiorLight);

    const boxAt = (local: THREE.Vector3) => local.clone().add(new THREE.Vector3(0, ENCLOSURE_Y, z));
    const sonar = interior.anchors.get('ultrasonic');
    if (sonar) this.anchors.set('ultrasonic', this.worldOf(boxAt(sonar)));
    this.anchors.set('esp32', this.worldOf(new THREE.Vector3(0, ENCLOSURE_Y + BOX.TOP, z)));

    if (inside.some((m) => m.kind === 'voltage')) this.buildProbe(z);

    this.closedTags = new THREE.Group();
    this.openTags = new THREE.Group();
    this.tiltGroup.add(this.closedTags, this.openTags);
    if (!st.showLabels) return;

    const role = st.isRoot ? 'Gateway' : 'Relay';
    const sensors = inside.length - 1;
    const boxState = mcu?.state ?? 'no_data';
    this.addTag(
      this.closedTags,
      new THREE.Vector3(BOX.W / 2, ENCLOSURE_Y + 0.12, z),
      new THREE.Vector3(0.95, 3.75, z),
      `<b>NIRIKSHA ${role.toLowerCase()} node</b><span>ESP32${sensors > 0 ? ` and ${sensors} sensor${sensors === 1 ? '' : 's'}` : ''} in the case</span><em>Click the box to open</em>`,
      boxState,
      'box'
    );

    // Open: one tag per board, in two columns either side of the box
    const columns = { left: ENCLOSURE_Y + 0.17, right: ENCLOSURE_Y + 0.17 };
    let side: 'left' | 'right' = 'right';
    for (const m of st.modules) {
      const at = interior.anchors.get(m.spec.id);
      if (!at || m.spec.kind === 'usb') continue;
      const purpose = m.spec.kind === 'mcu' ? `${role} radio, 2.4 GHz` : m.spec.purpose;
      const y = m.spec.kind === 'ultrasonic' ? ENCLOSURE_Y - BOX.H / 2 - 0.08 : columns[side];
      if (m.spec.kind !== 'ultrasonic') columns[side] -= 0.12;
      const labelPos = new THREE.Vector3(side === 'left' ? -0.33 : 0.33, y, z + 0.08);
      const value = m.state === 'live' || m.state === 'stale' ? (m.reading ? `: ${m.reading}` : '') : '';
      this.addTag(this.openTags, boxAt(at), labelPos, `<b>${m.spec.part}</b><span>${purpose}</span><em>${MODULE_STATE_LABEL[m.state]}${value}</em>`, m.state, m.spec.id);
      if (m.spec.kind !== 'ultrasonic') side = side === 'left' ? 'right' : 'left';
    }

    // Parts every node of this build carries; they are not in the telemetry, so they are tagged as such
    const support: [string, string, string][] = [
      ['power', 'Power', `18650 cell, TP4056 charger, MT3608 boost, AMS1117 3.3 V${st.isRoot ? ', USB from the backend' : ''}`],
      ['mains', 'Mains and solar', 'HLK-PM01 AC-DC 5 V behind a fuse, solar panel on the top plate'],
      ['alarm', 'Buzzer and LEDs', 'Local siren and status lights']
    ];
    for (const [id, title, detail] of support) {
      const at = interior.anchors.get(id);
      if (!at) continue;
      const labelPos = new THREE.Vector3(side === 'left' ? -0.33 : 0.33, columns[side], z + 0.08);
      columns[side] -= 0.12;
      this.addTag(this.openTags, boxAt(at), labelPos, `<b>${title}</b><span>${detail}</span><em>${MODULE_STATE_LABEL.not_reported}</em>`, 'not_reported', id);
      side = side === 'left' ? 'right' : 'left';
    }
  }

  /** Probe lead for the voltage sensor: out of the left gland, down the pole, into the ground water. */
  private buildProbe(z: number) {
    const dark = new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.6 });
    const steel = new THREE.MeshStandardMaterial({ color: '#cbd5e1', metalness: 0.9, roughness: 0.25 });
    const exit = new THREE.Vector3(EXITS.probe.x, ENCLOSURE_Y + EXITS.probe.y, z + EXITS.probe.z);
    const path = new THREE.CatmullRomCurve3([
      exit,
      new THREE.Vector3(exit.x - 0.02, exit.y - 0.4, radiusAt(2.2) + 0.05),
      new THREE.Vector3(-0.1, 0.8, radiusAt(0.8) + 0.03),
      new THREE.Vector3(-0.35, 0.12, 0.55),
      new THREE.Vector3(-0.62, 0.06, 0.78)
    ]);
    const cable = this.mesh(new THREE.TubeGeometry(path, 60, 0.009, 8, false), dark);
    cable.castShadow = false;
    this.tiltGroup.add(cable);
    for (const dx of [-0.03, 0.03]) {
      const rod = this.mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.22, 10), steel);
      rod.position.set(-0.62 + dx, 0.05, 0.78);
      this.tiltGroup.add(rod);
    }
  }

  /** Gateway only: the USB lead from the box down to the backend computer's cabinet. */
  private buildGatewayLink(m: SceneModule) {
    const dark = new THREE.MeshStandardMaterial({ color: '#1f2937', roughness: 0.5 });
    const z = this.boxZ();
    const path = new THREE.CatmullRomCurve3([
      new THREE.Vector3(EXITS.lead.x, ENCLOSURE_Y + EXITS.lead.y, z + EXITS.lead.z),
      new THREE.Vector3(EXITS.lead.x + 0.03, ENCLOSURE_Y - 0.55, radiusAt(2) + 0.04),
      new THREE.Vector3(0.12, 0.6, radiusAt(0.6) + 0.02),
      new THREE.Vector3(0.2, 0.1, 0.4),
      new THREE.Vector3(0.6, 0.05, 0.85),
      new THREE.Vector3(1.55, 0.05, 1.45),
      new THREE.Vector3(1.75, 0.55, 1.6)
    ]);
    const cable = this.mesh(new THREE.TubeGeometry(path, 80, 0.012, 8, false), dark);
    this.tiltGroup.add(cable);
    const paint = new THREE.MeshStandardMaterial({ color: '#cbd5e1', roughness: 0.55, metalness: 0.2 });
    const cabinet = this.mesh(new RoundedBoxGeometry(0.62, 1.0, 0.42, 3, 0.03), paint);
    cabinet.position.set(1.95, 0.5, 1.75);
    cabinet.rotation.y = -0.6;
    const roof = this.mesh(new RoundedBoxGeometry(0.7, 0.05, 0.5, 2, 0.015), paint);
    roof.position.y = 0.52;
    const handle = this.mesh(new RoundedBoxGeometry(0.03, 0.16, 0.03, 2, 0.01), dark);
    handle.position.set(0.2, 0.05, 0.22);
    cabinet.add(roof, handle);
    for (let i = 0; i < 4; i++) {
      const vent = this.mesh(new THREE.BoxGeometry(0.3, 0.012, 0.006), dark);
      vent.position.set(-0.08, -0.22 - i * 0.04, 0.212);
      cabinet.add(vent);
    }
    this.linkGroup.add(cabinet);
    const footing = contactShadow(0.65, 0.4);
    footing.position.set(1.95, 0.009, 1.75);
    this.linkGroup.add(footing);
    this.usbPath = path;

    const anchor = new THREE.Vector3(1.95, 1.0, 1.75);
    this.anchors.set(m.spec.id, this.worldOf(anchor));
    if (!this.state?.showLabels) return;
    const value = m.state === 'live' || m.state === 'stale' ? (m.reading ? `: ${m.reading}` : '') : '';
    this.addTag(this.tiltGroup, anchor, new THREE.Vector3(2.4, 1.6, 2.1), `<b>${m.spec.part}</b><span>${m.spec.purpose}</span><em>${MODULE_STATE_LABEL[m.state]}${value}</em>`, m.state, m.spec.id);
  }

  private buildNetwork(st: PoleSceneState) {
    const enclosure = this.anchors.get('esp32');
    if (!enclosure) return;
    const built = buildNetwork(this.linkGroup, { id: st.poleId, online: st.online, anchor: enclosure }, st.nodes, st.links, st.showLabels);
    this.nodeAnchors = built.anchors;
    this.beacons = built.beacons;
    this.radius = Math.max(0, ...st.nodes.map((n) => n.distanceM));
    if (st.nodes.length) {
      const self = tag('nk-pole3d-node nk-pole3d-node--self', '<b>This node</b>', new THREE.Vector3(0, 7.6, 0));
      this.linkGroup.add(self);
    }
    const spread = Math.max(1, this.radius / 25);
    this.ground.scale.setScalar(spread);
    this.grid.scale.setScalar(spread);
    this.controls.maxDistance = Math.max(30, this.radius * 6);
  }

  /** Centre and size of the whole layout, for the overview camera. */
  private overview() {
    const box = new THREE.Box3().expandByPoint(new THREE.Vector3());
    for (const n of this.state?.nodes ?? []) box.expandByPoint(nodePosition(n));
    const centre = box.getCenter(new THREE.Vector3()).setY(3);
    const size = box.getSize(new THREE.Vector3());
    const reach = Math.max(10, Math.hypot(size.x, size.z) / 2);
    const distance = (reach * 2.5) / Math.min(1, this.camera.aspect);
    const position = new THREE.Vector3(0.25, 0.6, 0.76).normalize().multiplyScalar(distance).add(centre);
    return { position, target: centre };
  }

  /** Switches between the whole mesh and the inspected node's hardware. */
  setView(view: 'network' | 'node') {
    this.view = view;
    this.playIntro(true);
  }

  // ---------------------------------------------------------------- helpers

  private mesh(geo: THREE.BufferGeometry, mat: THREE.Material) {
    return shadowed(new THREE.Mesh(geo, mat));
  }

  private worldOf(local: THREE.Vector3) {
    this.tiltGroup.updateMatrixWorld(true);
    return local.clone().applyMatrix4(this.tiltGroup.matrixWorld);
  }

  /** Leader line from a part to its tag */
  private addTag(parent: THREE.Object3D, anchor: THREE.Vector3, labelPos: THREE.Vector3, html: string, state: ModuleState, id: string) {
    const line = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([anchor, labelPos]),
      new THREE.LineBasicMaterial({ color: state === 'live' ? '#2563eb' : '#94a3b8', transparent: true, opacity: 0.7 })
    );
    parent.add(line);
    this.addLabel(parent, labelPos, html, state, id);
  }

  private addLabel(parent: THREE.Object3D, pos: THREE.Vector3, html: string, state: ModuleState, id: string) {
    const el = document.createElement('div');
    el.className = `nk-pole3d-tag nk-pole3d-tag--${state}`;
    el.dataset.module = id;
    el.innerHTML = html;
    const obj = new CSS2DObject(el);
    obj.position.copy(pos);
    parent.add(obj);
  }

  private spawnPulse(curve: THREE.Curve<THREE.Vector3>, colour: string, onDone?: () => void) {
    if (this.reducedMotion) {
      onDone?.();
      return;
    }
    const core = new THREE.Mesh(new THREE.SphereGeometry(0.07, 16, 12), new THREE.MeshBasicMaterial({ color: colour }));
    const halo = new THREE.Mesh(new THREE.SphereGeometry(0.16, 16, 12), new THREE.MeshBasicMaterial({ color: colour, transparent: true, opacity: 0.25, depthWrite: false }));
    core.add(halo);
    core.position.copy(curve.getPoint(0));
    this.fxGroup.add(core);
    const length = curve.getLength();
    this.pulses.push({ mesh: core, curve, t: 0, speed: 1 / Math.max(0.6, length / 9), onDone });
  }

  private sendDownUsb() {
    if (this.usbPath) {
      const path = this.usbPath.clone();
      path.points = path.points.map((p) => this.worldOf(p));
      this.spawnPulse(path, '#16a34a');
    }
  }

  private spawnPing() {
    const from = this.anchors.get('ultrasonic');
    if (!from || this.reducedMotion) return;
    const floor = this.water ? (this.water.userData.baseY as number) : 0.02;
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.05, 0.075, 40),
      new THREE.MeshBasicMaterial({ color: '#38bdf8', transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.copy(from);
    this.fxGroup.add(ring);
    this.pings.push({ mesh: ring, age: 0, from: from.y, to: floor + 0.01 });
  }

  private flashModule(id: string) {
    const label = this.labelRenderer.domElement.querySelector<HTMLElement>(`[data-module="${id}"]`);
    if (label) {
      label.classList.remove('nk-pole3d-tag--flash');
      void label.offsetWidth;
      label.classList.add('nk-pole3d-tag--flash');
    }
    for (const g of this.glows) g.t = 1;
  }

  private clearGroup(group: THREE.Object3D) {
    for (const child of [...group.children]) {
      group.remove(child);
      this.disposeObject(child);
    }
  }

  private disposeObject(obj: THREE.Object3D) {
    obj.traverse((o) => {
      // A label's element is only taken off the page when the label itself is removed, not its parent
      if (o instanceof CSS2DObject) o.element.remove();
      const mesh = o as THREE.Mesh;
      if (mesh instanceof THREE.InstancedMesh) mesh.dispose();
      if (mesh.geometry) mesh.geometry.dispose();
      const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
      // Textures made for one object go with it; the shared grain maps are released in dispose()
      if (mat instanceof THREE.MeshBasicMaterial) mat.map?.dispose();
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat?.dispose();
    });
  }

  private clearFx() {
    this.pulses = [];
    this.pings = [];
    this.clearGroup(this.fxGroup);
  }

  private resize() {
    const w = Math.max(1, this.host.clientWidth);
    const h = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.labelRenderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** Haze and clipping planes follow the camera, so a mesh hundreds of metres wide stays readable. */
  private fitDepthRange() {
    const distance = this.camera.position.distanceTo(this.controls.target);
    const fog = this.scene.fog as THREE.Fog;
    fog.near = distance + this.radius * 1.5 + 23;
    fog.far = fog.near * 2 + 16;
    const near = THREE.MathUtils.clamp(distance * 0.02, 0.02, 5);
    const far = fog.far + distance;
    if (Math.abs(near - this.camera.near) < near * 0.2 && Math.abs(far - this.camera.far) < far * 0.2) return;
    this.camera.near = near;
    this.camera.far = far;
    this.camera.updateProjectionMatrix();
  }

  /** Machines without a usable GPU fall back to software WebGL: shed shadows and resolution rather than stutter. */
  private adaptQuality(frameSeconds: number) {
    if (this.degraded || this.sampledFrames >= 90) return;
    this.sampledFrames += 1;
    if (this.sampledFrames < 4) return; // first frames include shader compilation
    if (frameSeconds > 0.05) this.slowFrames += 1;
    if (this.slowFrames < 4) return;
    this.degraded = true;
    this.renderer.setPixelRatio(0.75);
    this.renderer.shadowMap.enabled = false;
    this.scene.traverse((obj) => {
      const mat = (obj as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((m) => (m.needsUpdate = true));
      else if (mat) mat.needsUpdate = true;
    });
    this.resize();
  }

  /** Opening: the door swings, then the boards settle onto the back wall in turn and the wires draw in. Shutting reverses it. */
  private animateBox(dt: number) {
    if (!this.boxAnimating) return;
    if (!this.reducedMotion) {
      if (this.boxOpen) {
        this.doorT = Math.min(1, this.doorT + dt / DOOR_SECONDS);
        if (this.doorT > 0.45) this.revealT = Math.min(1, this.revealT + dt / REVEAL_SECONDS);
      } else {
        this.revealT = Math.max(0, this.revealT - (dt / REVEAL_SECONDS) * 2.2);
        if (this.revealT < 0.5) this.doorT = Math.max(0, this.doorT - dt / DOOR_SECONDS);
      }
    }
    this.applyBoxPose();
    this.renderer.shadowMap.needsUpdate = true;
    const settled = this.boxOpen ? this.doorT >= 1 && this.revealT >= 1 : this.doorT <= 0 && this.revealT <= 0;
    if (settled) this.boxAnimating = false;
  }

  private applyBoxPose() {
    this.poseCover?.(this.doorT);
    const interior = this.interior;
    if (interior) {
      // Nothing inside is drawn while the door is shut
      interior.inside.visible = this.doorT > 0;
      const elapsed = this.revealT * REVEAL_SECONDS;
      for (const p of interior.parts) {
        const k = THREE.MathUtils.clamp((elapsed - p.order * 0.14) / 0.5, 0, 1);
        const e = k === 0 ? 0 : easeOutBack(k);
        p.object.visible = k > 0;
        p.object.position.z = p.restZ + (1 - e) * 26;
        p.object.scale.setScalar(Math.max(0.001, 0.55 + 0.45 * e));
      }
      const wireK = THREE.MathUtils.clamp((this.revealT - 0.45) / 0.5, 0, 1);
      for (const w of interior.wires) {
        const count = w.userData.indexCount as number;
        w.geometry.setDrawRange(0, Math.floor((count * wireK) / 3) * 3);
      }
    }
    if (this.interiorLight) this.interiorLight.intensity = 0.3 * this.doorT;
    // Labels are page elements: each one has to be hidden itself, hiding the group is not enough
    const closed = this.doorT === 0;
    const open = this.revealT >= 0.85;
    for (const o of this.closedTags.children) o.visible = closed;
    for (const o of this.openTags.children) o.visible = open;
  }

  // ---------------------------------------------------------------- loop

  private loop = () => {
    if (this.disposed) return;
    this.frame = requestAnimationFrame(this.loop);
    const rawDt = this.clock.getDelta();
    const dt = Math.min(rawDt, 0.1);
    const now = this.clock.elapsedTime;
    this.adaptQuality(rawDt);

    if (this.introT < 1) {
      // Wall-clock driven, so a slow GPU stretches nothing: the approach always takes INTRO_SECONDS
      this.introT = Math.min(1, (performance.now() - this.introStartedAt) / (INTRO_SECONDS * 1000));
      const k = easeInOutCubic(this.introT);
      this.camera.position.lerpVectors(this.introFrom, this.introTo, k);
      this.controls.target.lerpVectors(this.targetFrom, this.targetTo, k);
      if (this.introT >= 1) {
        this.controls.enabled = true;
        this.controls.minDistance = this.boxOpen ? MIN_DISTANCE.box : MIN_DISTANCE.pole;
      }
    }
    this.animateBox(dt);
    this.controls.update(dt);
    this.fitDepthRange();
    for (const beacon of this.beacons.values()) {
      beacon.scale.setScalar(Math.max(1, this.camera.position.distanceTo(beacon.position) / 25));
    }

    if (this.statusLed && this.state?.online) {
      const mat = this.statusLed.material as THREE.MeshStandardMaterial;
      mat.emissiveIntensity = 0.6 + 1.6 * (0.5 + 0.5 * Math.sin(now * Math.PI * 2));
    }

    for (const g of this.glows) {
      if (g.t <= 0) continue;
      g.t = Math.max(0, g.t - dt * 1.4);
      g.mat.emissiveIntensity = g.base + g.t * 1.5;
    }

    if (this.water) {
      this.water.position.y = (this.water.userData.baseY as number) + Math.sin(now * 1.3) * 0.008;
    }

    for (let i = this.pulses.length - 1; i >= 0; i--) {
      const p = this.pulses[i];
      p.t += dt * p.speed;
      if (p.t >= 1) {
        this.fxGroup.remove(p.mesh);
        this.disposeObject(p.mesh);
        this.pulses.splice(i, 1);
        p.onDone?.();
        continue;
      }
      p.mesh.position.copy(p.curve.getPoint(p.t));
      p.mesh.scale.setScalar(Math.max(1, this.camera.position.distanceTo(p.mesh.position) / 18));
    }

    for (let i = this.pings.length - 1; i >= 0; i--) {
      const p = this.pings[i];
      p.age += dt;
      const k = Math.min(1, p.age / 1.1);
      p.mesh.position.y = THREE.MathUtils.lerp(p.from, p.to, k);
      const s = 1 + k * 9;
      p.mesh.scale.set(s, s, s);
      (p.mesh.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - k);
      if (k >= 1) {
        this.fxGroup.remove(p.mesh);
        this.disposeObject(p.mesh);
        this.pings.splice(i, 1);
      }
    }

    this.renderer.render(this.scene, this.camera);
    this.labelRenderer.render(this.scene, this.camera);
  };
}
