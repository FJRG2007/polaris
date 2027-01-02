// Bins, cones and benches on the sidewalks that vehicles knock about (prop-physics.js), one instanced mesh a kind.

import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PROP_KINDS, createProp, pushProp, stepProp } from '../../../engine/shooter/world/prop-physics.js';

const CELL = 8;
const cellKey = (x, z) => `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`;

function geometries() {
  const box = (w, h, d, x, y, z) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
  const bench = [box(0.5, 0.08, 1.7, 0, 0.48, 0), box(0.08, 0.4, 1.7, -0.25, 0.75, 0)];
  for (const z of [-0.75, 0.75]) bench.push(box(0.46, 0.46, 0.08, 0, 0.23, z));
  return {
    bin: new THREE.CylinderGeometry(0.32, 0.27, 1, 10).translate(0, 0.5, 0),
    cone: mergeGeometries([new THREE.ConeGeometry(0.18, 0.72, 10).translate(0, 0.38, 0), box(0.44, 0.04, 0.44, 0, 0.02, 0)]),
    bench: mergeGeometries(bench)
  };
}

const COLORS = { bin: 0x2f4a3a, cone: 0xff5518, bench: 0x5a4028 };

/**
 * @param {THREE.Scene} scene
 * @param {{ kind: string, x: number, z: number, rot?: number }[]} spots where they stand
 * @param {(x: number, z: number) => number} ground
 */
function createLooseProps(scene, spots, ground) {
  const shapes = geometries();
  const props = spots.map((s) => {
    const prop = createProp(s.kind, s.x, s.z, s.rot);
    prop.y = ground(s.x, s.z);
    return prop;
  });
  const dummy = new THREE.Object3D();
  const axis = new THREE.Vector3();
  const turn = new THREE.Quaternion();
  const meshes = new Map(Object.keys(PROP_KINDS).map((kind) => {
    const mesh = new THREE.InstancedMesh(shapes[kind], new THREE.MeshStandardNodeMaterial({ color: COLORS[kind], roughness: 0.7 }),
      Math.max(1, props.filter((p) => p.kind === kind).length));
    mesh.count = 0;
    // Spread over the whole island, and moved after the bounds were worked out
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    scene.add(mesh);
    return [kind, mesh];
  }));

  function place(prop) {
    // Lying down it rests on its side, not through the ground
    dummy.position.set(prop.x, prop.y + Math.sin(prop.tilt) * PROP_KINDS[prop.kind].radius * 0.8, prop.z);
    dummy.quaternion.setFromAxisAngle(axis.set(Math.cos(prop.fallTo), 0, -Math.sin(prop.fallTo)), prop.tilt);
    dummy.quaternion.multiply(turn.setFromAxisAngle(axis.set(0, 1, 0), prop.rot));
    dummy.updateMatrix();
    const mesh = meshes.get(prop.kind);
    mesh.setMatrixAt(prop.index, dummy.matrix);
    mesh.instanceMatrix.needsUpdate = true;
  }

  const cells = new Map();
  function file(prop) {
    const key = cellKey(prop.x, prop.z);
    if (key === prop.cell) return;
    cells.get(prop.cell)?.delete(prop);
    if (!cells.has(key)) cells.set(key, new Set());
    cells.get(key).add(prop);
    prop.cell = key;
  }

  for (const prop of props) {
    prop.index = meshes.get(prop.kind).count++;
    file(prop);
    place(prop);
  }

  const moving = new Set();
  /** `vehicles`: those near enough to matter, as pushProp takes them. */
  function update(dt, vehicles, blocked) {
    for (const vehicle of vehicles) {
      const reach = Math.ceil((vehicle.halfLength + 1) / CELL);
      const cx = Math.floor(vehicle.x / CELL), cz = Math.floor(vehicle.z / CELL);
      for (let x = cx - reach; x <= cx + reach; x++) {
        for (let z = cz - reach; z <= cz + reach; z++) {
          for (const prop of cells.get(`${x},${z}`) ?? []) if (pushProp(prop, vehicle)) moving.add(prop);
        }
      }
    }
    for (const prop of moving) {
      stepProp(prop, dt, ground, blocked);
      file(prop);
      place(prop);
      if (!prop.moving) moving.delete(prop);
    }
  }

  return { props, update };
}

export { createLooseProps };
