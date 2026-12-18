import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';

/* Every other placed node and the mesh routes between them, at true scale: one unit is one metre. */

export interface SceneNode {
  id: number;
  label: string;
  isRoot: boolean;
  online: boolean;
  hazard: string | null;
  /** Straight-line distance and bearing (clockwise from north) from the inspected node */
  distanceM: number;
  bearingDeg: number;
}

export interface SceneLink {
  /** Node id and its next hop towards the gateway */
  from: number;
  to: number;
  metres: number;
  colour: string;
}

const STATUS = { root: '#16a34a', relay: '#2563eb', offline: '#dc2626', hazard: '#f59e0b', down: '#94a3b8' };
const HEAD_Y = 5.55;

const distanceText = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`);

export const nodePosition = (n: SceneNode) => {
  const rad = THREE.MathUtils.degToRad(n.bearingDeg);
  return new THREE.Vector3(Math.sin(rad) * n.distanceM, 0, -Math.cos(rad) * n.distanceM);
};

export const arc = (a: THREE.Vector3, b: THREE.Vector3) => {
  const mid = a.clone().add(b).multiplyScalar(0.5);
  mid.y += 1.4 + a.distanceTo(b) * 0.12;
  return new THREE.QuadraticBezierCurve3(a.clone(), mid, b.clone());
};

export function tag(className: string, html: string, position: THREE.Vector3) {
  const el = document.createElement('div');
  el.className = className;
  el.innerHTML = html;
  const object = new CSS2DObject(el);
  object.position.copy(position);
  // Sits above its point, so a distant pole and its lamp are not hidden behind the text
  object.center.set(0.5, 1.35);
  return object;
}

export interface NetworkBuild {
  /** Where mesh traffic leaves and arrives, per node id */
  anchors: Map<number, THREE.Vector3>;
  /** Status lamps, resized with the camera so a distant node stays visible */
  beacons: Map<number, THREE.Mesh>;
}

export function buildNetwork(
  group: THREE.Group,
  self: { id: number; online: boolean; anchor: THREE.Vector3 },
  nodes: SceneNode[],
  links: SceneLink[],
  showLabels: boolean
): NetworkBuild {
  const anchors = new Map([[self.id, self.anchor]]);
  const beacons = new Map<number, THREE.Mesh>();
  const up = new Map([[self.id, self.online]]);

  const steel = new THREE.MeshStandardMaterial({ color: '#9aa5b1', metalness: 0.6, roughness: 0.45 });
  const casing = new THREE.MeshStandardMaterial({ color: '#e7eaee', roughness: 0.55 });
  const shaft = new THREE.CylinderGeometry(0.075, 0.11, 7, 12);
  const arm = new THREE.BoxGeometry(1.5, 0.08, 0.08);
  const box = new THREE.BoxGeometry(0.36, 0.46, 0.17);
  const lamp = new THREE.SphereGeometry(0.16, 20, 16);

  // A 0.2 m shaft vanishes from across the site, so width (never position or height) grows with the layout
  const girth = THREE.MathUtils.clamp(Math.max(0, ...nodes.map((n) => n.distanceM)) / 45, 1, 5);

  if (nodes.length) {
    const colour = self.online ? STATUS.root : STATUS.offline;
    const own = new THREE.Mesh(lamp, new THREE.MeshStandardMaterial({ color: colour, emissive: colour, emissiveIntensity: 1 }));
    own.position.set(0, 7.6, 0);
    group.add(own);
    beacons.set(self.id, own);
  }

  for (const n of nodes) {
    const at = nodePosition(n);
    const colour = !n.online ? STATUS.offline : n.hazard ? STATUS.hazard : n.isRoot ? STATUS.root : STATUS.relay;
    const pole = new THREE.Mesh(shaft, steel);
    pole.position.set(at.x, 3.5, at.z);
    pole.scale.set(girth, 1, girth);
    const cross = new THREE.Mesh(arm, steel);
    cross.position.set(at.x, 6.7, at.z);
    cross.scale.set(girth, girth, girth);
    const enclosure = new THREE.Mesh(box, casing);
    enclosure.position.set(at.x, 3, at.z + 0.19);
    const beacon = new THREE.Mesh(lamp, new THREE.MeshStandardMaterial({ color: colour, emissive: colour, emissiveIntensity: n.online ? 1.2 : 0.5 }));
    beacon.position.set(at.x, 7.4, at.z);
    group.add(pole, cross, enclosure, beacon);

    anchors.set(n.id, new THREE.Vector3(at.x, HEAD_Y, at.z));
    beacons.set(n.id, beacon);
    up.set(n.id, n.online);

    const kind = !n.online ? 'offline' : n.isRoot ? 'root' : 'relay';
    const state = n.hazard ?? (n.online ? 'Online' : 'Offline');
    group.add(
      tag(
        `nk-pole3d-node nk-pole3d-node--${kind}`,
        `<b>Node ${n.label} (${n.isRoot ? 'gateway' : 'relay'})</b><span>${distanceText(n.distanceM)}, ${state}</span>`,
        new THREE.Vector3(at.x, 7.4, at.z)
      )
    );
  }

  for (const link of links) {
    const a = anchors.get(link.from);
    const b = anchors.get(link.to);
    if (!a || !b) continue;
    const live = Boolean(up.get(link.from) && up.get(link.to));
    const curve = arc(a, b);
    const dash = Math.max(0.3, curve.getLength() / 70);
    const line = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(curve.getPoints(64)),
      new THREE.LineDashedMaterial({
        color: live ? link.colour : STATUS.down,
        dashSize: dash,
        gapSize: dash * 0.6,
        transparent: true,
        opacity: live ? 0.95 : 0.6
      })
    );
    line.computeLineDistances();
    group.add(line);
    if (showLabels) {
      const text = live ? distanceText(link.metres) : `No live link, ${distanceText(link.metres)}`;
      group.add(tag('nk-pole3d-linkdown', text, curve.getPoint(0.5)));
    }
  }

  return { anchors, beacons };
}
