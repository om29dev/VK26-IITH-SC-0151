import * as THREE from 'three';

/* Fixed furniture of the pole model and the textures it uses. Nothing here depends on telemetry. */

export function shadowed<T extends THREE.Mesh>(mesh: T) {
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** Deterministic value noise, so surfaces look the same on every visit and no image has to be shipped. */
export function grainTexture(size: number, low: number, high: number, repeat: number) {
  const data = new Uint8Array(size * size * 4);
  let seed = 7;
  for (let i = 0; i < data.length; i += 4) {
    seed = (seed * 16807) % 2147483647;
    const v = low + (seed % (high - low + 1));
    data.set([v, v, v, 255], i);
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(repeat, repeat);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

/** Soft radial falloff, used to ground objects where the shadow map alone looks detached. */
export function contactShadow(radius: number, opacity: number) {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - (size - 1) / 2, y - (size - 1) / 2) / (size / 2);
      data.set([15, 23, 42, Math.round(255 * Math.max(0, 1 - d) ** 2)], (y * size + x) * 4);
    }
  }
  const map = new THREE.DataTexture(data, size, size);
  map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(radius * 2, radius * 2),
    new THREE.MeshBasicMaterial({ map, transparent: true, opacity, depthWrite: false })
  );
  mesh.rotation.x = -Math.PI / 2;
  return mesh;
}

/** One draw call for a set of identical hex bolt heads. */
export function bolts(positions: [number, number, number][], material: THREE.Material) {
  const mesh = shadowed(new THREE.InstancedMesh(new THREE.CylinderGeometry(0.022, 0.022, 0.035, 6), material, positions.length));
  const matrix = new THREE.Matrix4();
  positions.forEach(([x, y, z], i) => mesh.setMatrixAt(i, matrix.makeTranslation(x, y, z)));
  return mesh;
}

/** Crossarm with braces and ribbed pin insulators, centred on the shaft at height `y`. */
export function crossarm(y: number, poleRadius: number, steel: THREE.Material) {
  const group = new THREE.Group();
  const ceramic = new THREE.MeshPhysicalMaterial({ color: '#7c4a32', roughness: 0.22, clearcoat: 0.8 });

  const beam = shadowed(new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.08, 0.08), steel));
  beam.position.set(0, y, poleRadius + 0.03);
  group.add(beam);

  for (const side of [-1, 1]) {
    const brace = shadowed(new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.03, 0.02), steel));
    brace.position.set(side * 0.25, y - 0.19, poleRadius + 0.03);
    brace.rotation.z = side * 0.66;
    group.add(brace);
  }

  // A lathed profile gives the stacked sheds of a real insulator in a single mesh
  const profile = [
    [0.012, 0], [0.012, 0.04], [0.05, 0.055], [0.022, 0.07], [0.045, 0.095], [0.02, 0.11], [0.034, 0.135], [0, 0.15]
  ].map(([r, h]) => new THREE.Vector2(r, h));
  const insulator = new THREE.LatheGeometry(profile, 16);
  const xs = [-0.66, -0.3, 0.3, 0.66];
  const pins = shadowed(new THREE.InstancedMesh(insulator, ceramic, xs.length));
  const matrix = new THREE.Matrix4();
  xs.forEach((x, i) => pins.setMatrixAt(i, matrix.makeTranslation(x, y + 0.04, poleRadius + 0.03)));
  group.add(pins);
  return group;
}
