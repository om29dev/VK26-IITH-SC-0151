import * as THREE from 'three';
import type { ModuleKind } from './poleHardware';

/*
 * The NIRIKSHA node enclosure and everything inside it, built in millimetres
 * and scaled as one group so the case and the boards keep their true sizes.
 * The case is the white and orange design: chamfered corners, orange accents
 * and black vents down both sides, a front cover held by four screws into
 * brass inserts, two cable glands in the floor, and a black neck and square
 * mounting plate on top carrying the solar panel. The boards are fixed
 * straight to the back wall, laid out as in the bench build: the mains module
 * and fuse across the top, the 18650 holder down the left, the charger, boost
 * and regulator in a row, the ESP32 in the middle with the sonar driver to its
 * left and the voltage transformer to its right, the LEDs and buzzer below,
 * and the mercury tilt switch along the floor.
 */

/** Metres per millimetre */
export const MM = 0.0022;
/** Case dimensions, millimetres */
const CASE = { w: 130, h: 170, d: 62, wall: 3, cover: 4, chamfer: 12, neckR: 22, neckH: 28, plate: 110, plateT: 8 };
/** Solar panel on the mounting plate: size, frame depth, forward tilt and the height of its front edge above the plate */
const PANEL = { w: 116, d: 100, t: 3, tilt: 0.2, rise: 6 };
/** Top face of the mounting plate, box millimetres */
const PLATE_TOP = CASE.h / 2 + CASE.neckH + CASE.plateT;
export const BOX = {
  W: CASE.w * MM,
  H: CASE.h * MM,
  D: CASE.d * MM,
  /** Height from the box centre to the top of the solar panel */
  TOP: (PLATE_TOP + PANEL.rise + PANEL.d * Math.sin(PANEL.tilt) + PANEL.t) * MM,
  /** Depth of the mounting plate, which sets how far the box stands off the pole */
  PLATE: CASE.plate * MM
} as const;
const INNER_HALF_H = CASE.h / 2 - CASE.wall;
const BACK_Z = -CASE.d / 2 + CASE.wall;
/** Boards sit on short standoffs off the back wall */
const BED = BACK_Z + 2;
const FLOOR_Y = -INNER_HALF_H;
/** Cable glands in the floor: mains, probe and USB on the left, the sonar transducer on the right */
const GLAND = { left: -34, right: 8, z: 0 };
/** Where the solar lead comes down the neck into the case */
const ROOF_PORT = new THREE.Vector3(0, CASE.h / 2, 0);
/** Where cables leave the case, metres from the box centre */
export const EXITS = {
  probe: new THREE.Vector3(GLAND.left - 2, -CASE.h / 2 - 14, GLAND.z).multiplyScalar(MM),
  lead: new THREE.Vector3(GLAND.left + 2, -CASE.h / 2 - 14, GLAND.z).multiplyScalar(MM)
};

export interface InteriorModule {
  id: string;
  kind: ModuleKind;
  live: boolean;
  dim: boolean;
}

export interface InteriorPart {
  object: THREE.Object3D;
  restZ: number;
  order: number;
}

export interface Interior {
  /** Scaled millimetre group, origin at the centre of the box */
  root: THREE.Group;
  /** Parts hidden while the door is shut */
  inside: THREE.Group;
  parts: InteriorPart[];
  wires: THREE.Mesh[];
  /** Label anchors per module id, in the box's metre frame */
  anchors: Map<string, THREE.Vector3>;
  /** Materials that light up when a packet from this module arrives */
  glow: Map<string, THREE.MeshStandardMaterial[]>;
}

export interface Shell {
  group: THREE.Group;
  pickables: THREE.Mesh[];
  /** The lit status LED on the cover */
  led: THREE.Mesh;
  /** Cover pose for 0 (screwed shut) to 1 (unscrewed and set aside) */
  poseCover: (t: number) => void;
}

export type NodeLight = 'online' | 'offline' | 'none';

// ------------------------------------------------------------------ helpers

const Z_AXIS = new THREE.Vector3(0, 0, 1);

const std = (color: string, roughness = 0.6, metalness = 0, emissive?: string) =>
  new THREE.MeshStandardMaterial({ color, roughness, metalness, ...(emissive ? { emissive, emissiveIntensity: 0 } : {}) });

const part = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) => {
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, y, z);
  return mesh;
};

/** Axis-aligned block resting on z = base */
const block = (w: number, h: number, d: number, mat: THREE.Material, x = 0, y = 0, base = 0) =>
  part(new THREE.BoxGeometry(w, h, d), mat, x, y, base + d / 2);

/** Upright cylinder (axis z) resting on z = base */
const post = (r: number, height: number, mat: THREE.Material, x = 0, y = 0, base = 0, segments = 20) => {
  const mesh = part(new THREE.CylinderGeometry(r, r, height, segments), mat, x, y, base + height / 2);
  mesh.rotation.x = Math.PI / 2;
  return mesh;
};

/** Cylinder lying along x or y, centre at (x, y, z) */
const rod = (r: number, length: number, mat: THREE.Material, axis: 'x' | 'y', x: number, y: number, z: number, segments = 20) => {
  const mesh = part(new THREE.CylinderGeometry(r, r, length, segments), mat, x, y, z);
  if (axis === 'x') mesh.rotation.z = Math.PI / 2;
  return mesh;
};

/** Printed text on a flat plane facing +z; several lines share the height */
const label = (lines: string | string[], w: number, h: number, ink = '#1f2937', weight = 600) => {
  const rows = Array.isArray(lines) ? lines : [lines];
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = Math.max(16, Math.round((256 * h) / w));
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const line = canvas.height / rows.length;
    ctx.fillStyle = ink;
    ctx.font = `${weight} ${Math.round(line * 0.72)}px Inter, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    rows.forEach((text, i) => ctx.fillText(text, canvas.width / 2, line * (i + 0.5), canvas.width - 8));
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
};

/** Row of square header pins standing on z = base */
const pins = (count: number, mat: THREE.Material, x0: number, y: number, base: number, length = 8.5, axis: 'x' | 'y' = 'x') => {
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.64, 0.64, length), mat, count);
  const m = new THREE.Matrix4();
  for (let i = 0; i < count; i++) {
    const along = x0 + i * 2.54;
    m.makeTranslation(axis === 'x' ? along : y, axis === 'x' ? y : along, base + length / 2);
    mesh.setMatrixAt(i, m);
  }
  return mesh;
};

/** Silver plated mounting holes in the corners of a breakout board */
const mountingHoles = (g: THREE.Group, w: number, h: number, top: number, mat: THREE.Material, inset = 2.6) => {
  for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
    g.add(post(1.5, 0.08, mat, sx * (w / 2 - inset), sy * (h / 2 - inset), top, 14));
  }
};

const MATERIALS = () => ({
  black: std('#17191e', 0.55),
  header: std('#121316', 0.7),
  gold: std('#d6b14a', 0.28, 1),
  silver: std('#cfd4da', 0.25, 0.95),
  brass: std('#c9a227', 0.3, 0.9),
  mesh: std('#2b2b2b', 0.9),
  white: std('#eef0f2', 0.5),
  green: std('#2f8f4e', 0.5),
  blueTerm: std('#2a64c8', 0.5),
  trimpot: std('#2b5fd9', 0.45),
  tape: std('#e7c35a', 0.6),
  core: std('#3a3f46', 0.4, 0.6),
  capSleeve: std('#20356f', 0.45),
  standoff: std('#c7a44a', 0.35, 0.9),
  nylon: std('#f4f5f6', 0.55),
  glass: new THREE.MeshPhysicalMaterial({ color: '#e2e8f0', roughness: 0.05, transmission: 0.7, transparent: true, opacity: 0.5, depthWrite: false }),
  redLed: std('#ef4444', 0.3, 0, '#ef4444'),
  blueLed: std('#3b82f6', 0.3, 0, '#3b82f6')
});
type Mats = ReturnType<typeof MATERIALS>;

const pcb = (colour: string, dim: boolean, glow = colour) => std(dim ? '#6f7c8f' : colour, 0.5, 0, glow);
const BREAKOUT_BLUE = '#1d4fb0';

// ------------------------------------------------------------------ boards

/**
 * ESP32 DevKit with the WROOM-32U (external antenna socket) on a black
 * expansion board (40 x 72 mm) with a header row down each side.
 * Origin at the centre of the expansion board, on its underside.
 */
function devkit(m: Mats, board: THREE.MeshStandardMaterial) {
  const g = new THREE.Group();
  g.add(block(40, 72, 1.6, std('#15171c', 0.6), 0, 0, 0));
  for (const x of [-17, 17]) g.add(pins(19, m.gold, -22.86, x, 1.6, 6, 'y'));
  for (const x of [-11.4, 11.4]) g.add(block(2.54, 48, 8.5, m.header, x, -3, 1.6));
  const lift = 10.1;
  const top = lift + 1.6;
  g.add(block(28, 52, 1.6, board, 0, -3, lift));
  g.add(block(18, 25.5, 0.8, m.black, 0, 10, top));
  g.add(block(16, 17.5, 2.6, m.silver, 0, 7.5, top + 0.8));
  const can = label(['ESPRESSIF', 'ESP32-WROOM-32U'], 13, 6, '#4b5563');
  can.position.set(0, 7.5, top + 3.45);
  g.add(can);
  // u.FL socket for the external antenna where the 32D would have its printed one
  g.add(post(1.3, 1.2, m.gold, 6, 19.5, top + 0.8, 12));
  g.add(block(9, 7.5, 3.2, m.silver, 0, -27, top));
  for (const x of [-8.5, 8.5]) {
    g.add(block(4.2, 3.2, 1.2, m.silver, x, -23, top));
    g.add(post(0.9, 1.4, m.black, x, -23, top + 1.2, 10));
  }
  g.add(block(5, 5, 1, m.black, 0, -12, top));
  g.add(block(3.5, 6.5, 1.6, m.black, -8, -14, top));
  g.add(block(1.6, 0.9, 0.6, m.redLed, -6, -18, top));
  const blue = block(1.6, 0.9, 0.6, m.blueLed, 6, -18, top);
  g.add(blue);
  for (const x of [-12.7, 12.7]) g.add(pins(19, m.gold, -25.86, x, top - 0.6, 1.4, 'y'));
  return { group: g, height: top + 3.4, led: blue.material as THREE.MeshStandardMaterial, usb: new THREE.Vector3(0, -31, top + 1.6) };
}

/** ZMPT101B voltage transformer module (49 x 19 mm) */
function zmpt(m: Mats, board: THREE.MeshStandardMaterial) {
  const g = new THREE.Group();
  const lift = 2.5;
  const top = lift + 1.6;
  g.add(pins(3, m.gold, -1.27 * 2, 22, 0, lift + 1.6, 'y'));
  g.add(block(49, 19, 1.6, board, 0, 0, lift));
  g.add(block(19.5, 17, 16, std('#2f6fe0', 0.4), -7, 0, top));
  const print = label('ZMPT101B', 15, 4, '#dbeafe');
  print.rotation.z = Math.PI / 2;
  print.position.set(-7, 0, top + 16.05);
  g.add(print);
  g.add(block(9.5, 9.5, 5, m.trimpot, 11, 2, top));
  g.add(post(1.6, 1.2, m.brass, 11, 2, top + 5, 12));
  g.add(block(5, 4, 1.5, m.black, 13, -6.5, top));
  g.add(block(7.5, 10, 10, m.green, -20.5, 0, top));
  for (const y of [-2.5, 2.5]) g.add(post(1.6, 1, m.silver, -20.5, y, top + 10, 10));
  g.add(block(1.6, 0.9, 0.6, m.redLed, 18, 7, top));
  mountingHoles(g, 49, 19, top, m.silver);
  return { group: g, height: top + 16, terminal: new THREE.Vector3(-20.5, 0, top + 10), header: (k: number) => new THREE.Vector3(22, k * 2.54, 5) };
}

/** SW-520D mercury tilt switch on its black breakout (34 x 14 mm), glass tube lying along the board */
function mercurySwitch(m: Mats, board: THREE.MeshStandardMaterial) {
  const g = new THREE.Group();
  const top = 1.6;
  g.add(block(34, 14, 1.6, board, 0, 0, 0));
  g.add(rod(2.6, 16, m.glass, 'x', -5, 2, top + 3));
  g.add(rod(1.6, 1.6, m.silver, 'x', -5, 2, top + 3, 12));
  for (const x of [-13.5, 3.5]) g.add(rod(2.7, 1.2, m.silver, 'x', x, 2, top + 3, 14));
  const print = label(['Mercury Sensor', 'SW-520D'], 18, 5, '#f8fafc');
  print.position.set(-5, -3.6, top + 0.05);
  g.add(print);
  g.add(block(3.2, 1.6, 0.6, m.black, 9, 3, top));
  g.add(block(1.6, 0.9, 0.6, m.redLed, 9, -3, top));
  for (const y of [-2.54, 0, 2.54]) g.add(block(6, 0.64, 0.64, m.gold, 15.5, y, top + 1.2));
  g.add(block(2.54, 7.6, 2.5, m.header, 13, 0, top));
  mountingHoles(g, 34, 14, top, m.silver, 2);
  return { group: g, height: top + 6, header: (k: number) => new THREE.Vector3(18, (k - 1) * 2.54, top + 1.2) };
}

/** JSN-SR04T driver board (22 x 42 mm): the transducer itself hangs under the box on its cable */
function jsnBoard(m: Mats, board: THREE.MeshStandardMaterial) {
  const g = new THREE.Group();
  const lift = 2;
  const top = lift + 1.6;
  for (const x of [-9, 9]) g.add(post(1.2, lift, m.standoff, x, 18, 0, 6));
  g.add(block(22, 42, 1.6, board, 0, 0, lift));
  // White JST socket for the transducer lead
  g.add(block(10, 6, 6, m.nylon, 0, 13, top));
  g.add(block(7, 3, 4, m.header, 0, 13, top + 2.5));
  g.add(block(5, 5, 1.2, m.black, -3, 3, top));
  g.add(block(3.5, 7, 1.4, m.black, 5, 2, top));
  g.add(block(6, 2.5, 2.5, m.silver, -4, -6, top));
  g.add(block(5, 5, 3.5, m.trimpot, 5, -7, top));
  g.add(post(1.1, 0.6, m.silver, 5, -7, top + 3.5, 12));
  g.add(post(2.2, 5, m.capSleeve, -6, 8, top, 14));
  const print = label('JSN-SR04T-V3.0', 18, 3.4, '#e2e8f0');
  print.position.set(0, -13, top + 0.05);
  g.add(print);
  g.add(pins(4, m.gold, -3.81, -18.5, top, 3));
  mountingHoles(g, 22, 42, top, m.silver);
  return {
    group: g,
    height: top + 8.5,
    socket: new THREE.Vector3(0, 13, top + 6),
    header: (i: number) => new THREE.Vector3(-3.81 + i * 2.54, -18.5, top + 3)
  };
}

/** TP4056 Li-ion charger (24 x 20 mm), micro USB on its left edge */
function tp4056(m: Mats) {
  const g = new THREE.Group();
  const top = 1.6;
  g.add(block(24, 20, 1.6, std(BREAKOUT_BLUE, 0.5), 0, 0, 0));
  g.add(block(6, 8, 2.8, m.silver, -9.5, 0, top));
  g.add(block(5, 4, 1.4, m.black, 1, 0, top));
  g.add(block(3, 3, 1, m.black, 5, -5, top));
  g.add(block(1.6, 0.9, 0.6, m.redLed, 6, 5, top));
  g.add(block(1.6, 0.9, 0.6, m.blueLed, 6, 7, top));
  for (const [x, y] of [[-9, -8], [-9, 8], [10, -8], [10, -3], [10, 3], [10, 8]] as const) g.add(post(1, 0.4, m.silver, x, y, top, 8));
  return {
    group: g,
    inPlus: new THREE.Vector3(-9, 8, top + 0.4),
    inMinus: new THREE.Vector3(-9, -8, top + 0.4),
    batPlus: new THREE.Vector3(10, 8, top + 0.4),
    batMinus: new THREE.Vector3(10, -8, top + 0.4),
    out: new THREE.Vector3(10, 3, top + 0.4)
  };
}

/** MT3608 boost converter (36 x 17 mm) with its trimmer and screw terminals */
function mt3608(m: Mats) {
  const g = new THREE.Group();
  const top = 1.6;
  g.add(block(36, 17, 1.6, std(BREAKOUT_BLUE, 0.5), 0, 0, 0));
  g.add(block(9.5, 9.5, 5, m.trimpot, 2, 0, top));
  g.add(post(1.6, 1.2, m.brass, 2, 0, top + 5, 12));
  g.add(block(6, 6, 3.5, std('#2b2f36', 0.5, 0.3), -8, 2, top));
  g.add(block(3, 2, 1, m.black, -8, -5, top));
  for (const [x, y] of [[-15, -5.5], [-15, 5.5], [15, -5.5], [15, 5.5]] as const) g.add(post(2, 1.6, m.silver, x, y, top, 10));
  const print = label('MT3608', 12, 3.2, '#f8fafc');
  print.position.set(8, -6, top + 0.05);
  g.add(print);
  return { group: g, vin: new THREE.Vector3(-15, 5.5, top + 1.6), vout: new THREE.Vector3(15, 5.5, top + 1.6) };
}

/** AMS1117 3.3 V regulator breakout (20 x 16 mm) */
function ams1117(m: Mats) {
  const g = new THREE.Group();
  const top = 1.6;
  g.add(block(20, 16, 1.6, std(BREAKOUT_BLUE, 0.5), 0, 0, 0));
  g.add(block(6.5, 7, 1.6, m.black, 0, 1, top));
  g.add(block(3.2, 1.6, 0.3, m.silver, 0, 5.2, top));
  for (const x of [-6.5, 6.5]) g.add(post(2.2, 4, m.black, x, 2, top, 14));
  for (const [x, y] of [[-7.5, -5.5], [7.5, -5.5]] as const) g.add(post(1.6, 1.4, m.silver, x, y, top, 10));
  const print = label('AMS1117', 10, 2.8, '#f8fafc');
  print.position.set(0, -4, top + 0.05);
  g.add(print);
  return { group: g, vin: new THREE.Vector3(-7.5, -5.5, top + 1.4), vout: new THREE.Vector3(7.5, -5.5, top + 1.4) };
}

/** Hi-Link HLK-PM01 mains to 5 V module (34 x 20 x 15 mm), lying flat */
function hlkPm01(m: Mats) {
  const g = new THREE.Group();
  g.add(block(34, 20, 15, m.header, 0, 0, 0));
  const print = label(['Hi-Link  HLK-PM01', '100-240Vac  5V 3W'], 26, 9, '#e5e7eb');
  print.position.set(1, 0, 15.05);
  g.add(print);
  const marks = label(['~AC', '', '~AC'], 5, 12, '#cbd5e1');
  marks.position.set(-14, 0, 15.05);
  const out = label(['+Vo', '', '-Vo'], 5, 12, '#cbd5e1');
  out.position.set(14.5, 0, 15.05);
  g.add(marks, out);
  return { group: g, ac: new THREE.Vector3(-17, 0, 7.5), vPlus: new THREE.Vector3(17, 5, 7.5), vMinus: new THREE.Vector3(17, -5, 7.5) };
}

/** Panel fuse holder: black base, glass cartridge between two clips */
function fuseHolder(m: Mats) {
  const g = new THREE.Group();
  g.add(block(30, 11, 4, m.header, 0, 0, 0));
  for (const x of [-10, 10]) {
    g.add(block(5, 8, 5, m.silver, x, 0, 4));
    g.add(post(1.8, 1.2, m.silver, x + (x < 0 ? -4.5 : 4.5), 0, 4, 10));
  }
  g.add(rod(2.6, 20, m.glass, 'x', 0, 0, 8.5));
  g.add(rod(0.3, 18, m.silver, 'x', 0, 0, 8.5, 6));
  for (const x of [-9, 9]) g.add(rod(2.8, 4.5, m.silver, 'x', x, 0, 8.5, 16));
  return { group: g, a: new THREE.Vector3(-14.5, 0, 5.2), b: new THREE.Vector3(14.5, 0, 5.2) };
}

/** Single 18650 holder with a blue-wrapped cell, standing up the left wall */
function batteryPack(m: Mats) {
  const g = new THREE.Group();
  g.add(block(22, 80, 2, m.header, 0, 0, 0));
  for (const y of [-38.5, 38.5]) g.add(block(22, 3, 13, m.header, 0, y, 0));
  for (const x of [-10, 10]) g.add(block(2, 74, 6, m.header, x, 0, 2));
  g.add(rod(9, 65, std('#2563eb', 0.35, 0.05), 'y', 0, 0, 11));
  g.add(rod(3, 1.4, m.silver, 'y', 0, 33.2, 11, 16));
  g.add(rod(8.4, 0.8, m.silver, 'y', 0, -32.9, 11, 24));
  const print = label('18650  3.7V', 34, 6, '#f8fafc', 700);
  print.rotation.z = -Math.PI / 2;
  print.position.set(0, -4, 20.1);
  const plus = label('+', 6, 6, '#f8fafc', 800);
  plus.position.set(0, 24, 20.1);
  g.add(print, plus);
  return { group: g, plus: new THREE.Vector3(0, 40, 7), minus: new THREE.Vector3(0, -40, 7) };
}

/** Round piezo buzzer, about 24 mm across */
function buzzer(m: Mats) {
  const g = new THREE.Group();
  g.add(post(12, 12, m.header, 0, 0, 0, 36));
  g.add(post(2, 0.4, std('#050506', 0.9), 0, 0, 12, 16));
  return g;
}

/** 5 mm LED on its legs, with the series resistor beside it */
function led5mm(m: Mats, colour: string) {
  const g = new THREE.Group();
  const lens = std(colour, 0.15, 0, colour);
  lens.transparent = true;
  lens.opacity = 0.85;
  lens.emissiveIntensity = 0.5;
  for (const x of [-1.27, 1.27]) g.add(post(0.25, 6, m.silver, x, 0, 0, 6));
  g.add(post(2.9, 1, lens, 0, 0, 6, 16));
  g.add(post(2.5, 5, lens, 0, 0, 7, 16));
  const dome = part(new THREE.SphereGeometry(2.5, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), lens, 0, 0, 12);
  dome.rotation.x = Math.PI / 2;
  g.add(dome);
  g.add(rod(1.1, 6, std('#d9b27c', 0.6), 'x', -9, 0, 2.5, 10));
  g.add(rod(0.25, 12, m.silver, 'x', -9, 0, 2.5, 6));
  for (const x of [-10.5, -8.5, -7]) g.add(rod(1.15, 0.6, std(x < -9 ? '#7c2d12' : '#111827', 0.5), 'x', x, 0, 2.5, 10));
  return { group: g, lens };
}

/** Nylon cable tie head, cinched on a bundle */
function tieHead(m: Mats, x: number, y: number, z: number, turn = 0) {
  const t = block(3.5, 4.5, 3, m.nylon, x, y, z);
  t.rotation.z = turn;
  return t;
}

// ------------------------------------------------------------------ interior

/** Where each part sits, box millimetres, and its turn about the box's depth axis */
const LAYOUT = {
  acdc: { x: -8, y: 63 },
  fuse: { x: 34, y: 61 },
  battery: { x: -46, y: 0 },
  charger: { x: -20, y: 36 },
  boost: { x: 8, y: 36 },
  ldo: { x: 37, y: 36 },
  mcu: { x: 10, y: -12 },
  ultrasonic: { x: -22, y: -16 },
  voltage: { x: 46, y: -4, turn: -Math.PI / 2 },
  meter: { x: 40, y: -8, turn: -Math.PI / 2, raise: 24 },
  imu: { x: -20, y: 15 },
  tilt: { x: -20, y: -66 },
  buzzer: { x: 26, y: -61 },
  greenLed: { x: 50, y: -38 },
  redLed: { x: 50, y: -50 }
} as const;

const WIRE_COLOURS = ['#dc2626', '#111827', '#f59e0b', '#16a34a', '#2563eb', '#a855f7', '#facc15'];

function wire(points: THREE.Vector3[], colour: string, radius = 0.55) {
  const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal');
  const mesh = new THREE.Mesh(new THREE.TubeGeometry(curve, 56, radius, 6, false), std(colour, 0.55));
  mesh.userData.indexCount = mesh.geometry.index?.count ?? 0;
  return mesh;
}

/** Two leads twisted round each other along a path */
function twistedPair(points: THREE.Vector3[], colours: [string, string], radius = 0.75) {
  const path = new THREE.CatmullRomCurve3(points, false, 'centripetal');
  const frames = path.computeFrenetFrames(80, false);
  return colours.map((colour, k) => {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 80; i++) {
      const a = (i / 80) * Math.PI * 2 * 9 + k * Math.PI;
      const off = frames.normals[i].clone().multiplyScalar(Math.cos(a) * radius * 1.1).add(frames.binormals[i].clone().multiplyScalar(Math.sin(a) * radius * 1.1));
      pts.push(path.getPointAt(i / 80).add(off));
    }
    return wire(pts, colour, radius);
  });
}

/** Cable gland: hex body and domed cap, axis y, the nut face on y = 0 pointing -y */
function gland(mat: THREE.Material, dark: THREE.Material, r: number) {
  const g = new THREE.Group();
  const nut = part(new THREE.CylinderGeometry(r + 3.5, r + 3.5, 5, 6), mat, 0, -2.5, 0);
  const cap = part(new THREE.CylinderGeometry(r + 1.2, r + 2.6, 7, 20), mat, 0, -8.5, 0);
  const bore = part(new THREE.CircleGeometry(r, 16), dark, 0, -12.05, 0);
  bore.rotation.x = Math.PI / 2;
  g.add(nut, cap, bore);
  return g;
}

export function buildInterior(modules: InteriorModule[], opts: { gateway: boolean }): Interior {
  const m = MATERIALS();
  // Power LEDs on the boards are always lit; the blue one on the ESP32 blinks when a packet goes out
  m.redLed.emissiveIntensity = 1.2;
  m.blueLed.emissiveIntensity = 0.6;
  const root = new THREE.Group();
  root.scale.setScalar(MM);
  const inside = new THREE.Group();
  root.add(inside);

  const parts: InteriorPart[] = [];
  const wires: THREE.Mesh[] = [];
  const anchors = new Map<string, THREE.Vector3>();
  const glow = new Map<string, THREE.MeshStandardMaterial[]>();
  const metres = (v: THREE.Vector3) => v.clone().multiplyScalar(MM);
  let order = 0;

  /** Fix a part to the back wall; returns a map from its own millimetres to box millimetres */
  const fit = (object: THREE.Object3D, at: { x: number; y: number }, turn = 0, base = BED) => {
    object.position.set(at.x, at.y, base);
    object.rotation.z = turn;
    inside.add(object);
    parts.push({ object, restZ: base, order: order++ });
    return (v: THREE.Vector3) => v.clone().applyAxisAngle(Z_AXIS, turn).add(new THREE.Vector3(at.x, at.y, base));
  };
  const lay = (w: THREE.Mesh) => {
    wires.push(w);
    inside.add(w);
  };
  const run = (from: THREE.Vector3, to: THREE.Vector3, lift = 8, colour = WIRE_COLOURS[wires.length % WIRE_COLOURS.length], radius = 0.55) => {
    const mid = from.clone().lerp(to, 0.5).setZ(Math.max(from.z, to.z) + lift);
    lay(wire([from, from.clone().setZ(from.z + 3), mid, to.clone().setZ(to.z + 3), to], colour, radius));
  };

  // ESP32 first: every sensor wires back to its header rows
  const mcu = modules.find((mod) => mod.kind === 'mcu');
  const espMat = pcb('#141820', mcu?.dim ?? false);
  const esp = devkit(m, espMat);
  const espAt = fit(esp.group, LAYOUT.mcu);
  const pinUsed = { left: 0, right: 0 };
  const espPin = (side: 'left' | 'right') => espAt(new THREE.Vector3(side === 'left' ? -17 : 17, 22 - pinUsed[side]++ * 2.54, 8));
  if (mcu) {
    anchors.set(mcu.id, metres(espAt(new THREE.Vector3(0, 0, esp.height))));
    glow.set(mcu.id, mcu.live ? [espMat, esp.led] : []);
  }

  for (const mod of modules) {
    const colour = mod.kind === 'tilt' ? '#15171c' : mod.kind === 'battery' ? '#1f6b3c' : BREAKOUT_BLUE;
    const boardMat = pcb(colour, mod.dim, mod.kind === 'tilt' ? '#64748b' : colour);
    const glowing: THREE.MeshStandardMaterial[] = [boardMat];

    switch (mod.kind) {
      case 'voltage': {
        const b = zmpt(m, boardMat);
        const to = fit(b.group, LAYOUT.voltage, LAYOUT.voltage.turn);
        const term = to(b.terminal);
        const centre = to(new THREE.Vector3(0, 0, b.height));
        const headers = [-1, 0, 1].map((k) => to(b.header(k)));
        // Probe leads: a twisted red and yellow pair from the screw terminal down to the left gland
        const exit = new THREE.Vector3(GLAND.left - 2, FLOOR_Y - 3, GLAND.z);
        for (const w of twistedPair([term, term.clone().setZ(term.z + 6), new THREE.Vector3(term.x - 6, -30, BED + 26), new THREE.Vector3(-4, -58, BED + 20), exit.clone().setY(FLOOR_Y + 10), exit], ['#dc2626', '#facc15'])) lay(w);
        for (const h of headers) run(h, espPin('right'), 10);
        anchors.set(mod.id, metres(centre));
        glow.set(mod.id, mod.live ? glowing : []);
        break;
      }
      case 'tilt': {
        const b = mercurySwitch(m, boardMat);
        const to = fit(b.group, LAYOUT.tilt);
        for (let k = 0; k < 3; k++) run(to(b.header(k)), espPin('left'), 12);
        anchors.set(mod.id, metres(to(new THREE.Vector3(-5, 2, b.height))));
        glow.set(mod.id, mod.live ? glowing : []);
        break;
      }
      case 'ultrasonic': {
        const b = jsnBoard(m, boardMat);
        const to = fit(b.group, LAYOUT.ultrasonic);
        for (let i = 0; i < 4; i++) run(to(b.header(i)), espPin('left'), 6);
        // Transducer lead from the JST socket down to the right-hand gland
        const socket = to(b.socket);
        lay(wire([socket, socket.clone().setZ(socket.z + 6), new THREE.Vector3(-14, -44, BED + 22), new THREE.Vector3(GLAND.right, -66, BED + 12), new THREE.Vector3(GLAND.right, FLOOR_Y - 3, GLAND.z)], '#111827', 1.6));
        // The waterproof transducer stays drawn with the door shut: it hangs under the box looking down
        const outside = new THREE.Group();
        const bottom = -CASE.h / 2 - 12;
        const head = -CASE.h / 2 - 36;
        outside.add(part(new THREE.TubeGeometry(new THREE.LineCurve3(new THREE.Vector3(GLAND.right, bottom, GLAND.z), new THREE.Vector3(GLAND.right, head + 10, GLAND.z)), 4, 1.6, 8, false), std('#111827', 0.6)));
        const housing = std('#1c1f24', 0.5);
        outside.add(part(new THREE.CylinderGeometry(9, 9, 6, 24), housing, GLAND.right, head + 7, GLAND.z));
        outside.add(part(new THREE.CylinderGeometry(11.5, 11.5, 14, 32), housing, GLAND.right, head - 3, GLAND.z));
        const face = part(new THREE.CircleGeometry(10.5, 32), std('#2b2f36', 0.85), GLAND.right, head - 10.05, GLAND.z);
        face.rotation.x = Math.PI / 2;
        outside.add(face);
        root.add(outside);
        anchors.set(mod.id, metres(to(new THREE.Vector3(0, 0, b.height))));
        anchors.set('ultrasonic', metres(new THREE.Vector3(GLAND.right, head - 10, GLAND.z)));
        glow.set(mod.id, mod.live ? glowing : []);
        break;
      }
      default:
        break;
    }
  }

  // Power: mains through the fuse into the AC-DC module, solar and the 18650 on the charger,
  // then the boost to 5 V and the regulator down to 3.3 V for the ESP32
  const acdc = hlkPm01(m);
  const acdcAt = fit(acdc.group, LAYOUT.acdc);
  const fuse = fuseHolder(m);
  const fuseAt = fit(fuse.group, LAYOUT.fuse);
  const cell = batteryPack(m);
  const cellAt = fit(cell.group, LAYOUT.battery);
  const charger = tp4056(m);
  const chargerAt = fit(charger.group, LAYOUT.charger);
  const boost = mt3608(m);
  const boostAt = fit(boost.group, LAYOUT.boost);
  const ldo = ams1117(m);
  const ldoAt = fit(ldo.group, LAYOUT.ldo);

  const glandIn = new THREE.Vector3(GLAND.left + 3, FLOOR_Y + 2, GLAND.z);
  const acPins = acdcAt(acdc.ac);
  for (const w of twistedPair([glandIn, glandIn.clone().setY(FLOOR_Y + 14), new THREE.Vector3(-30, -20, BED + 24), new THREE.Vector3(-30, 40, BED + 24), acPins.clone().setX(acPins.x - 4).setZ(acPins.z + 4), acPins], ['#92400e', '#1d4ed8'], 0.9)) lay(w);
  run(acdcAt(acdc.vPlus), fuseAt(fuse.a), 4, '#dc2626');
  run(fuseAt(fuse.b), chargerAt(charger.inPlus), 14, '#dc2626');
  run(acdcAt(acdc.vMinus), chargerAt(charger.inMinus), 10, '#111827');
  run(cellAt(cell.plus), chargerAt(charger.batPlus), 8, '#dc2626');
  run(cellAt(cell.minus), chargerAt(charger.batMinus), 16, '#111827');
  run(chargerAt(charger.out), boostAt(boost.vin), 4, '#dc2626');
  run(boostAt(boost.vout), ldoAt(ldo.vin), 4, '#dc2626');
  run(ldoAt(ldo.vout), espPin('right'), 10, '#dc2626');
  run(chargerAt(charger.batMinus), espPin('left'), 12, '#111827');
  // Solar lead down the neck, red and black to the charger input
  const roofIn = ROOF_PORT.clone().setY(INNER_HALF_H + 2);
  for (const [colour, pin, dx] of [['#dc2626', charger.inPlus, 0], ['#111827', charger.inMinus, 2]] as const) {
    const to = chargerAt(pin);
    lay(wire([roofIn.clone().setX(roofIn.x + dx), roofIn.clone().setX(roofIn.x + dx).setY(INNER_HALF_H - 8), new THREE.Vector3(20, 52, BED + 28), new THREE.Vector3(-14, 50, BED + 18), to.clone().setZ(to.z + 4), to], colour, 0.7));
  }

  // Siren and status lights below the ESP32
  const horn = buzzer(m);
  const hornAt = fit(horn, LAYOUT.buzzer);
  run(hornAt(new THREE.Vector3(-6, 8, 12)), espPin('right'), 10, '#dc2626');
  run(hornAt(new THREE.Vector3(-8, 6, 12)), espPin('left'), 12, '#111827');
  const leds: THREE.MeshStandardMaterial[] = [];
  for (const [at, colour] of [[LAYOUT.greenLed, '#22c55e'], [LAYOUT.redLed, '#ef4444']] as const) {
    const l = led5mm(m, colour);
    const to = fit(l.group, at);
    leds.push(l.lens);
    run(to(new THREE.Vector3(-12, 0, 2.5)), espPin('right'), 8, colour === '#22c55e' ? '#16a34a' : '#dc2626');
  }
  if (mcu?.live) glow.set('status-leds', leds);

  // A gateway's USB lead to the backend leaves through the left gland
  if (opts.gateway) {
    const from = espAt(esp.usb);
    const exit = new THREE.Vector3(GLAND.left + 2, FLOOR_Y - 3, GLAND.z);
    lay(wire([from, from.clone().setY(from.y - 6).setZ(from.z + 4), new THREE.Vector3(-8, -60, BED + 16), exit.clone().setY(FLOOR_Y + 10), exit], '#1f2937', 1.5));
  }

  for (const [x, y, z, turn] of [[-30, 0, BED + 22, 0], [-30, 30, BED + 22, 0], [GLAND.left + 2, FLOOR_Y + 12, BED + 14, Math.PI / 2], [-4, 52, BED + 18, 0.4]] as const) {
    inside.add(tieHead(m, x, y, z, turn));
  }

  anchors.set('power', metres(cellAt(new THREE.Vector3(0, 10, 20))));
  anchors.set('mains', metres(acdcAt(new THREE.Vector3(0, 0, 15))));
  anchors.set('alarm', metres(hornAt(new THREE.Vector3(0, 0, 12))));
  return { root, inside, parts, wires, anchors, glow };
}

// ------------------------------------------------------------------ shell

const PLA_WHITE = '#eceef0';
const CHARCOAL = '#202328';
const ORANGE = '#f7891f';
const NAVY = '#1b2a4e';
const BLUE = '#1d6fd8';

/** Rectangle with chamfered corners, centred on the origin */
function chamferRect(w: number, h: number, c: number) {
  const s = new THREE.Shape();
  s.moveTo(-w / 2 + c, -h / 2);
  s.lineTo(w / 2 - c, -h / 2);
  s.lineTo(w / 2, -h / 2 + c);
  s.lineTo(w / 2, h / 2 - c);
  s.lineTo(w / 2 - c, h / 2);
  s.lineTo(-w / 2 + c, h / 2);
  s.lineTo(-w / 2, h / 2 - c);
  s.lineTo(-w / 2, -h / 2 + c);
  s.closePath();
  return s;
}

const slab = (shape: THREE.Shape, depth: number, mat: THREE.Material) =>
  new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 16 }), mat);

/** Small monocrystalline panel: two columns of cell strips split by a silver busbar */
function solarFace(w: number, h: number) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = Math.round((256 * h) / w);
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const W = canvas.width;
    const H = canvas.height;
    ctx.fillStyle = '#0b0d12';
    ctx.fillRect(0, 0, W, H);
    const pad = 10;
    const strips = 11;
    const sh = (H - pad * 2) / strips;
    for (const [x0, x1] of [[pad, W / 2 - 3], [W / 2 + 3, W - pad]] as const) {
      for (let i = 0; i < strips; i++) {
        const grad = ctx.createLinearGradient(x0, 0, x1, 0);
        grad.addColorStop(0, '#1e3a6b');
        grad.addColorStop(1, '#2b4d86');
        ctx.fillStyle = grad;
        ctx.fillRect(x0, pad + i * sh + 1, x1 - x0, sh - 2);
      }
    }
    ctx.fillStyle = '#d7dde5';
    ctx.fillRect(W / 2 - 1.5, pad, 3, H - pad * 2);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshPhysicalMaterial({ map: tex, roughness: 0.15, clearcoat: 1, clearcoatRoughness: 0.08 }));
}

/** Where the two indicator windows sit on the cover, as fractions of the artwork */
const WINDOWS = [
  { u: 0.355, v: 0.928, colour: '#22c55e' },
  { u: 0.645, v: 0.928, colour: '#ef4444' }
];

/** The printed front cover artwork, drawn once to a canvas */
function coverArt(w: number, h: number) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = Math.round((512 * h) / w);
  const ctx = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  if (ctx) {
    const cx = W / 2;
    const C = (CASE.chamfer / w) * W;
    const font = (weight: string | number, size: number, italic = false) => `${italic ? 'italic ' : ''}${weight} ${Math.round(size)}px Inter, system-ui, sans-serif`;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(C, 0);
    ctx.lineTo(W - C, 0);
    ctx.lineTo(W, C);
    ctx.lineTo(W, H - C);
    ctx.lineTo(W - C, H);
    ctx.lineTo(C, H);
    ctx.lineTo(0, H - C);
    ctx.lineTo(0, C);
    ctx.closePath();
    ctx.clip();
    ctx.fillStyle = '#f8f9fa';
    ctx.fillRect(0, 0, W, H);

    // Orange frame with clipped corners
    const inset = 20;
    const c = 30;
    ctx.strokeStyle = ORANGE;
    ctx.lineWidth = 8;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(inset + c, inset);
    ctx.lineTo(W - inset - c, inset);
    ctx.lineTo(W - inset, inset + c);
    ctx.lineTo(W - inset, H - inset);
    ctx.moveTo(inset, H - inset);
    ctx.lineTo(inset, inset + c);
    ctx.closePath();
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Maker mark
    const markY = H * 0.085;
    ctx.fillStyle = NAVY;
    ctx.font = font(900, W * 0.08, true);
    ctx.fillText('H', W * 0.3, markY);
    ctx.fillStyle = ORANGE;
    ctx.fillRect(W * 0.3 + 4, markY - 4, 14, 8);
    ctx.fillStyle = '#334155';
    ctx.fillRect(W * 0.36, markY - 18, 2, 36);
    ctx.fillStyle = NAVY;
    ctx.font = font(600, W * 0.042);
    ctx.letterSpacing = '5px';
    ctx.fillText('HUSTLERS™', W * 0.58, markY);
    ctx.letterSpacing = '0px';

    // Pole emblem: signal arcs, waves, the pole and a bolt inside orange brackets
    const ey = H * 0.25;
    ctx.lineCap = 'round';
    ctx.strokeStyle = ORANGE;
    ctx.lineWidth = 9;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(cx + side * 42, ey - 48);
      ctx.lineTo(cx + side * 70, ey - 48);
      ctx.quadraticCurveTo(cx + side * 86, ey - 48, cx + side * 86, ey - 32);
      ctx.lineTo(cx + side * 86, ey + 24);
      ctx.quadraticCurveTo(cx + side * 86, ey + 40, cx + side * 70, ey + 40);
      ctx.lineTo(cx + side * 42, ey + 40);
      ctx.stroke();
    }
    ctx.strokeStyle = NAVY;
    ctx.lineWidth = 6;
    for (const r of [12, 24, 36]) {
      ctx.beginPath();
      ctx.arc(cx, ey - 50, r, Math.PI * 1.22, Math.PI * 1.78);
      ctx.stroke();
    }
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(cx, ey - 44);
    ctx.lineTo(cx, ey + 62);
    ctx.moveTo(cx - 34, ey - 26);
    ctx.lineTo(cx + 34, ey - 26);
    ctx.moveTo(cx - 22, ey - 10);
    ctx.lineTo(cx + 22, ey - 10);
    ctx.moveTo(cx - 18, ey + 62);
    ctx.lineTo(cx, ey + 18);
    ctx.lineTo(cx + 18, ey + 62);
    ctx.stroke();
    const waves = (x: number, y: number, span: number, rows: number, gap: number) => {
      ctx.strokeStyle = BLUE;
      ctx.lineWidth = 5;
      for (let i = 0; i < rows; i++) {
        ctx.beginPath();
        for (let k = 0; k <= 16; k++) {
          const px = x - span / 2 + (span * k) / 16;
          const py = y + i * gap + Math.sin((k / 16) * Math.PI * 3) * 4;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
    };
    waves(cx - 52, ey + 2, 40, 3, 12);
    const bolt = (x: number, y: number, s: number) => {
      ctx.fillStyle = ORANGE;
      ctx.beginPath();
      ctx.moveTo(x + 4 * s, y - 22 * s);
      ctx.lineTo(x - 10 * s, y + 3 * s);
      ctx.lineTo(x - 1 * s, y + 3 * s);
      ctx.lineTo(x - 5 * s, y + 22 * s);
      ctx.lineTo(x + 10 * s, y - 4 * s);
      ctx.lineTo(x + 1 * s, y - 4 * s);
      ctx.closePath();
      ctx.fill();
    };
    bolt(cx + 52, ey + 10, 1.1);

    // Name and tagline
    ctx.fillStyle = NAVY;
    ctx.font = font(900, W * 0.14);
    ctx.fillText('NIRIKSHA', cx, H * 0.43);
    const nameEnd = cx + ctx.measureText('NIRIKSHA').width / 2;
    ctx.font = font(600, W * 0.035);
    ctx.fillText('®', nameEnd + 10, H * 0.395);
    ctx.font = font(600, W * 0.031);
    ctx.letterSpacing = '2px';
    ctx.fillText('INTELLIGENT POLE MONITORING SYSTEM', cx, H * 0.49, W - 70);
    ctx.letterSpacing = '0px';
    ctx.fillStyle = ORANGE;
    ctx.fillRect(cx - 38, H * 0.52, 76, 4);

    // The three things it watches
    const fy = H * 0.585;
    const cols = [W * 0.24, W * 0.5, W * 0.76];
    waves(cols[0], fy - 12, 42, 3, 10);
    bolt(cols[1], fy, 0.85);
    ctx.strokeStyle = NAVY;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(cols[2], fy - 22);
    ctx.lineTo(cols[2], fy + 20);
    ctx.moveTo(cols[2] - 20, fy - 14);
    ctx.lineTo(cols[2] + 20, fy - 14);
    ctx.moveTo(cols[2] - 13, fy - 4);
    ctx.lineTo(cols[2] + 13, fy - 4);
    ctx.stroke();
    ctx.fillStyle = NAVY;
    ctx.font = font(500, W * 0.034);
    const captions = [['Flood', 'Detection'], ['Electrocution', 'Risk'], ['Pole Structure', 'Health']];
    captions.forEach(([a, b], i) => {
      ctx.fillText(a, cols[i], H * 0.64);
      ctx.fillText(b, cols[i], H * 0.67);
    });
    ctx.fillStyle = '#94a3b8';
    for (const x of [W * 0.37, W * 0.63]) ctx.fillRect(x - 1, H * 0.56, 2, H * 0.115);

    // Edge AI | Mesh Network banner
    const by = H * 0.705;
    const bh = H * 0.05;
    ctx.fillStyle = NAVY;
    ctx.beginPath();
    ctx.moveTo(W * 0.17, by);
    ctx.lineTo(W * 0.86, by);
    ctx.lineTo(W * 0.83, by + bh);
    ctx.lineTo(W * 0.14, by + bh);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = ORANGE;
    ctx.beginPath();
    ctx.moveTo(W * 0.14, by);
    ctx.lineTo(W * 0.19, by);
    ctx.lineTo(W * 0.16, by + bh);
    ctx.lineTo(W * 0.11, by + bh);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = font(700, W * 0.04, true);
    ctx.fillText('Edge AI   |   Mesh Network', W * 0.52, by + bh / 2);

    // Navy foot with the orange wave, the two indicator windows and their captions
    const wave = (y0: number) => {
      ctx.beginPath();
      ctx.moveTo(0, y0 + H * 0.02);
      ctx.bezierCurveTo(W * 0.3, y0 - H * 0.04, W * 0.6, y0 + H * 0.06, W, y0 - H * 0.01);
    };
    wave(H * 0.8);
    ctx.lineTo(W, H);
    ctx.lineTo(0, H);
    ctx.closePath();
    ctx.fillStyle = NAVY;
    ctx.fill();
    ctx.strokeStyle = ORANGE;
    ctx.lineWidth = 7;
    wave(H * 0.793);
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = font(700, W * 0.036);
    ctx.fillText('POWER', W * WINDOWS[0].u, H * 0.885);
    ctx.fillText('ALERT', W * WINDOWS[1].u, H * 0.885);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(W * WINDOWS[0].u, H * 0.85, 11, Math.PI * 1.65, Math.PI * 1.35);
    ctx.moveTo(W * WINDOWS[0].u, H * 0.83);
    ctx.lineTo(W * WINDOWS[0].u, H * 0.85);
    ctx.stroke();
    ctx.strokeStyle = ORANGE;
    ctx.beginPath();
    ctx.moveTo(W * WINDOWS[1].u - 11, H * 0.862);
    ctx.quadraticCurveTo(W * WINDOWS[1].u - 11, H * 0.83, W * WINDOWS[1].u, H * 0.83);
    ctx.quadraticCurveTo(W * WINDOWS[1].u + 11, H * 0.83, W * WINDOWS[1].u + 11, H * 0.862);
    ctx.closePath();
    ctx.stroke();
    for (const win of WINDOWS) {
      ctx.fillStyle = '#05070c';
      ctx.beginPath();
      ctx.arc(W * win.u, H * win.v, W * 0.034, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 3;
      ctx.stroke();
    }
    ctx.restore();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, transparent: true }));
}

function screw(steel: THREE.Material, slotMat: THREE.Material) {
  const g = new THREE.Group();
  const head = new THREE.Mesh(new THREE.CylinderGeometry(3, 3, 1.6, 20), steel);
  head.rotation.x = Math.PI / 2;
  head.position.z = 0.8;
  g.add(head);
  for (const turn of [0, Math.PI / 2]) {
    const cut = new THREE.Mesh(new THREE.BoxGeometry(4, 0.7, 0.5), slotMat);
    cut.position.z = 1.65;
    cut.rotation.z = turn;
    g.add(cut);
  }
  return g;
}

/** The case, in millimetres, origin at the centre of the box; the cover can be unscrewed and set aside. */
export function buildShell(light: NodeLight): Shell {
  const group = new THREE.Group();
  group.scale.setScalar(MM);
  const body = std(PLA_WHITE, 0.72);
  const coverMat = std('#f3f4f5', 0.68);
  const dark = std('#0b0c0f', 0.9);
  const steel = std('#b8bec6', 0.3, 0.9);
  const brass = std('#c9a227', 0.3, 0.9);
  const { w, h, d, wall, chamfer: c } = CASE;
  const accent = std(ORANGE, 0.45);
  const black = std(CHARCOAL, 0.6, 0.08);
  const pickables: THREE.Mesh[] = [];
  const add = (mesh: THREE.Mesh, pick = true) => {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    if (pick) pickables.push(mesh);
    return mesh;
  };

  // Back plate and the rounded wall ring standing on it
  const back = add(slab(chamferRect(w, h, c), wall, body));
  back.position.z = -d / 2;
  const ringShape = chamferRect(w, h, c);
  ringShape.holes.push(chamferRect(w - wall * 2, h - wall * 2, c - wall * 0.4));
  const ring = add(slab(ringShape, d - wall, body));
  ring.position.z = -d / 2 + wall;

  // Both side walls: black vent slots between orange accent bars; a charging port on the right, a ringed sound port on the left
  for (const side of [-1, 1]) {
    const x = side * (w / 2 + 0.06);
    for (let i = 0; i < 6; i++) {
      const slot = new THREE.Mesh(new THREE.BoxGeometry(0.6, 3, 22), black);
      slot.position.set(x, 8 + i * 7, -4);
      group.add(slot);
    }
    for (const y of [1, -1]) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(1, 34, 5), accent);
      bar.position.set(side * (w / 2 + 0.3), y * (h / 2 - c - 19), d / 2 - 8);
      group.add(bar);
      const kick = new THREE.Mesh(new THREE.BoxGeometry(1, 12, 5), accent);
      kick.position.set(side * (w / 2 + 0.3), y * (h / 2 - c - 2), d / 2 - 14);
      kick.rotation.x = y * -0.55;
      group.add(kick);
    }
  }
  const usbPort = new THREE.Mesh(new THREE.BoxGeometry(0.6, 9.5, 3.8), dark);
  usbPort.position.set(w / 2 + 0.1, -22, 4);
  group.add(usbPort);
  const soundPort = new THREE.Mesh(new THREE.CylinderGeometry(3.5, 3.5, 0.6, 20), dark);
  soundPort.rotation.z = Math.PI / 2;
  soundPort.position.set(-w / 2 - 0.1, -6, 6);
  const soundRing = new THREE.Mesh(new THREE.TorusGeometry(5.2, 1.1, 8, 24), accent);
  soundRing.rotation.y = Math.PI / 2;
  soundRing.position.set(-w / 2 - 0.3, -6, 6);
  group.add(soundPort, soundRing);

  // Screw bosses in the corners, each with a brass insert
  const bosses = [[1, 1], [-1, 1], [1, -1], [-1, -1]].map(([sx, sy]) => [sx * (w / 2 - 11), sy * (h / 2 - 11)] as const);
  for (const [x, y] of bosses) {
    const boss = add(new THREE.Mesh(new THREE.CylinderGeometry(5.5, 5.5, d - wall - 1, 18), body), false);
    boss.rotation.x = Math.PI / 2;
    boss.position.set(x, y, wall / 2 - 0.5);
    const insert = add(new THREE.Mesh(new THREE.CylinderGeometry(2.8, 2.8, 1.2, 16), brass), false);
    insert.rotation.x = Math.PI / 2;
    insert.position.set(x, y, d / 2 - 1.3);
    const hole = new THREE.Mesh(new THREE.CircleGeometry(1.5, 12), dark);
    hole.position.set(x, y, d / 2 - 0.65);
    group.add(hole);
  }

  // Two white nylon glands in the floor, with the mains cable through the left one
  for (const x of [GLAND.left, GLAND.right]) {
    const g = gland(body, dark, x === GLAND.left ? 5 : 3.5);
    g.position.set(x, -h / 2, GLAND.z);
    group.add(g);
    const nut = new THREE.Mesh(new THREE.CylinderGeometry(8, 8, 3, 6), body);
    nut.position.set(x, -h / 2 + wall + 1.5, GLAND.z);
    group.add(nut);
  }
  const mains = new THREE.Mesh(
    new THREE.TubeGeometry(new THREE.CatmullRomCurve3([new THREE.Vector3(GLAND.left, -h / 2 - 10, GLAND.z), new THREE.Vector3(GLAND.left - 2, -h / 2 - 40, GLAND.z + 4), new THREE.Vector3(GLAND.left - 10, -h / 2 - 90, GLAND.z - 20)]), 20, 3.2, 10, false),
    std('#1f2328', 0.6)
  );
  group.add(mains);

  // Black neck and square mounting plate on top, orange ring where the neck meets the case
  const neck = add(new THREE.Mesh(new THREE.CylinderGeometry(CASE.neckR, CASE.neckR, CASE.neckH, 40), black));
  neck.position.y = h / 2 + CASE.neckH / 2;
  const collar = new THREE.Mesh(new THREE.CylinderGeometry(CASE.neckR + 1.2, CASE.neckR + 1.2, 3.5, 40), accent);
  collar.position.y = h / 2 + 1.75;
  group.add(collar);
  for (const x of [-9, 9]) {
    const port = new THREE.Mesh(new THREE.CircleGeometry(4.5, 16), dark);
    port.position.set(x, h / 2 + CASE.neckH * 0.55, Math.sqrt(CASE.neckR ** 2 - x ** 2) + 0.05);
    port.rotation.y = Math.asin(x / CASE.neckR);
    group.add(port);
  }
  const plate = add(slab(chamferRect(CASE.plate, CASE.plate, 10), CASE.plateT, black));
  plate.rotation.x = Math.PI / 2;
  plate.position.y = PLATE_TOP;
  for (const [sx, sz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]] as const) {
    const bolt = new THREE.Mesh(new THREE.CylinderGeometry(3, 3, 1.4, 12), steel);
    bolt.position.set(sx * 44, PLATE_TOP + 0.7, sz * 44);
    group.add(bolt);
  }

  // Solar panel on two risers across the plate, tipped forward to the sun; its lead drops into a neck port
  const riser = (x: number) => {
    const s = new THREE.Shape();
    const half = CASE.plate / 2 - 8;
    const at = (z: number) => PANEL.rise + (PANEL.d / 2 - z) * Math.sin(PANEL.tilt);
    s.moveTo(-half, 0);
    s.lineTo(half, 0);
    s.lineTo(half, at(half));
    s.lineTo(-half, at(-half));
    s.closePath();
    const m = add(new THREE.Mesh(new THREE.ExtrudeGeometry(s, { depth: 6, bevelEnabled: false }), black), false);
    m.rotation.y = -Math.PI / 2;
    m.position.set(x + 3, PLATE_TOP, 0);
  };
  riser(-CASE.plate / 2 + 12);
  riser(CASE.plate / 2 - 12);
  const panel = new THREE.Group();
  panel.position.set(0, PLATE_TOP + PANEL.rise + (PANEL.d / 2) * Math.sin(PANEL.tilt), 0);
  panel.rotation.x = PANEL.tilt;
  group.add(panel);
  const frame = new THREE.Mesh(new THREE.BoxGeometry(PANEL.w, PANEL.t, PANEL.d), std('#111318', 0.4, 0.2));
  frame.position.y = PANEL.t / 2;
  frame.castShadow = true;
  panel.add(frame);
  pickables.push(frame);
  const face = solarFace(PANEL.w - 3, PANEL.d - 3);
  face.rotation.x = -Math.PI / 2;
  face.position.y = PANEL.t + 0.05;
  panel.add(face);
  panel.updateMatrix();
  const leadTop = new THREE.Vector3(9, -0.5, PANEL.d / 2 - 6).applyMatrix4(panel.matrix);
  const portAt = new THREE.Vector3(9, h / 2 + CASE.neckH * 0.55, CASE.neckR - 1);
  group.add(new THREE.Mesh(
    new THREE.TubeGeometry(new THREE.CatmullRomCurve3([leadTop, leadTop.clone().add(new THREE.Vector3(1, -4, -2)), new THREE.Vector3(10, PLATE_TOP - CASE.plateT - 6, CASE.neckR + 10), portAt.clone().setZ(CASE.neckR + 5), portAt]), 24, 1.2, 6, false),
    std('#111827', 0.6)
  ));

  // Front cover with the printed artwork, two indicator windows and its four screws
  const cover = new THREE.Group();
  cover.position.z = d / 2;
  group.add(cover);
  const coverSlab = slab(chamferRect(w, h, c), CASE.cover, coverMat);
  coverSlab.castShadow = true;
  cover.add(coverSlab);
  pickables.push(coverSlab);
  const art = coverArt(w, h);
  art.position.z = CASE.cover + 0.05;
  cover.add(art);
  const lit = { online: 0, none: -1, offline: 1 }[light];
  let led: THREE.Mesh | null = null;
  WINDOWS.forEach((win, i) => {
    const on = i === lit;
    const mat = new THREE.MeshStandardMaterial({ color: win.colour, emissive: win.colour, emissiveIntensity: on ? 1.8 : 0.05, roughness: 0.2 });
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(3.4, 16, 12, 0, Math.PI * 2, 0, Math.PI / 2), mat);
    bulb.rotation.x = Math.PI / 2;
    bulb.position.set((win.u - 0.5) * w, (0.5 - win.v) * h, CASE.cover - 0.6);
    cover.add(bulb);
    if (on || (!led && i === 0)) led = bulb;
  });
  const screws = bosses.map(([x, y]) => {
    const s = screw(steel, dark);
    s.position.set(x, y, CASE.cover);
    cover.add(s);
    return s;
  });

  const smooth = (t: number) => t * t * (3 - 2 * t);
  const poseCover = (t: number) => {
    // Screws back out first, then the cover comes away and is set down beside the box
    const unscrew = THREE.MathUtils.clamp(t / 0.35, 0, 1);
    for (const s of screws) {
      s.rotation.z = -unscrew * Math.PI * 8;
      s.position.z = CASE.cover + unscrew * 7;
    }
    const k = THREE.MathUtils.clamp((t - 0.3) / 0.7, 0, 1);
    const out = smooth(Math.min(1, k * 2.2));
    const aside = smooth(THREE.MathUtils.clamp((k - 0.3) / 0.7, 0, 1));
    cover.position.set(-aside * (w + 110), out * 6, d / 2 + out * 34);
    cover.rotation.y = aside * 0.55;
  };
  poseCover(0);

  return { group, pickables, led: led!, poseCover };
}

export const easeOutBack = (t: number) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};
