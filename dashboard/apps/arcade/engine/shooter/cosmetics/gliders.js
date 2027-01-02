// The gliders of the catalog (src/lib/cosmetics/catalog.ts). Each is built with its origin at the flyer's feet and
// facing +z, with `hands` saying where the two hands hold it (left, +x, first). Colours are baked into the vertices, so
// a canopy is one draw.

import * as THREE from 'three/webgpu';

const TAU = Math.PI * 2;
const _color = new THREE.Color();

const paint = (side = THREE.DoubleSide) => new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.7, side });

/** One colour per vertex, chosen by where the vertex's triangle is. */
function tint(geometry, colorAt) {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry;
  if (flat !== geometry) geometry.dispose();
  const at = flat.getAttribute('position');
  const colors = new Float32Array(at.count * 3);
  for (let i = 0; i < at.count; i += 3) {
    const x = (at.getX(i) + at.getX(i + 1) + at.getX(i + 2)) / 3;
    const z = (at.getZ(i) + at.getZ(i + 1) + at.getZ(i + 2)) / 3;
    _color.set(colorAt(x, z));
    for (let v = 0; v < 3; v++) _color.toArray(colors, (i + v) * 3);
  }
  flat.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  flat.computeVertexNormals();
  return flat;
}

const alternate = (colors, sectors) => (x, z) => colors[Math.floor(((Math.atan2(z, x) + Math.PI) / TAU) * sectors) % colors.length];

const mesh = (geometry, colorAt, position = [0, 0, 0]) => {
  const out = new THREE.Mesh(tint(geometry, colorAt), paint());
  out.position.set(...position);
  return out;
};

/** Straight cords, ribs and struts: pairs of points. */
function cords(pairs, color = 0x20242c) {
  const geometry = new THREE.BufferGeometry().setFromPoints(pairs.flat().map((p) => new THREE.Vector3(...p)));
  return new THREE.LineSegments(geometry, new THREE.LineBasicNodeMaterial({ color }));
}

const bar = (from, to, radius, color) => {
  const a = new THREE.Vector3(...from), b = new THREE.Vector3(...to);
  const geometry = new THREE.CylinderGeometry(radius, radius, a.distanceTo(b), 6);
  geometry.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize()));
  return mesh(geometry, () => color, a.add(b).multiplyScalar(0.5).toArray());
};

const umbrella = (detail) => {
  const gores = 12, radius = 1.55, reach = Math.PI * 0.34, centre = 2.5, squash = 0.8;
  const dome = new THREE.SphereGeometry(radius, gores * detail, 3 * detail, 0, TAU, 0, reach).scale(1, squash, 1);
  const rim = [Math.sin(reach) * radius, centre + Math.cos(reach) * radius * squash];
  const apex = centre + radius * squash;
  const ribs = [];
  for (let i = 0; i < gores; i++) {
    const a = (i / gores) * TAU;
    const tip = [Math.cos(a) * rim[0], rim[1], Math.sin(a) * rim[0]];
    ribs.push([[0, apex + 0.02, 0], [tip[0] * 0.62, rim[1] + (apex - rim[1]) * 0.75, tip[2] * 0.62]]);
    ribs.push([[tip[0] * 0.62, rim[1] + (apex - rim[1]) * 0.75, tip[2] * 0.62], tip]);
    ribs.push([[0, rim[1] - 0.25, 0.14], tip]);
  }
  return {
    parts: [
      mesh(dome, alternate([0xe5484d, 0xfff1d0], gores), [0, centre, 0]),
      cords(ribs, 0x3a2a2a),
      bar([0, 1.78, 0.14], [0, apex + 0.15, 0], 0.022, 0x6b5232),
      mesh(new THREE.TorusGeometry(0.06, 0.022, 6, 10, Math.PI), () => 0x6b5232, [0.06, 1.78, 0.14])
    ],
    hands: [[0.05, 2.02, 0.16], [-0.04, 1.87, 0.16]]
  };
};

const parachute = (detail) => {
  const cells = 9, span = 1.5, radius = 2.7, pivot = 1.5;
  const parts = [];
  const lines = [];
  const edge = (i, z) => {
    const a = -span / 2 + (i / cells) * span;
    return [Math.sin(a) * radius, pivot + Math.cos(a) * radius, z];
  };
  for (let i = 0; i < cells; i++) {
    const a = -span / 2 + ((i + 0.5) / cells) * span;
    const cell = new THREE.BoxGeometry((radius * span) / cells - 0.015, 0.16, 1.15, detail, 1, 2).rotateZ(-a);
    const color = [0x2f8fd8, 0xffbe0b][Math.abs(i - 4) % 2];
    parts.push(mesh(cell, () => color, [Math.sin(a) * radius, pivot + Math.cos(a) * radius, 0]));
  }
  for (let i = 0; i <= cells; i += detail > 1 ? 1 : 3) {
    const side = i < cells / 2 ? -1 : 1;
    for (const z of [0.5, -0.5]) lines.push([edge(i, z), [side * 0.22, 1.55, -0.05]]);
  }
  for (const side of [1, -1]) {
    lines.push([[side * 0.34, 2.02, 0.12], edge(side > 0 ? cells : 0, -0.5)]);
    lines.push([[side * 0.22, 1.55, -0.05], [side * 0.12, 1.2, -0.05]]);
  }
  parts.push(cords(lines));
  return { parts, hands: [[0.34, 2.02, 0.12], [-0.34, 2.02, 0.12]] };
};

const wing = () => {
  const nose = [0, 2.5, 1.15], keel = [0, 2.42, -0.55], left = [2.4, 2.28, -0.85], right = [-2.4, 2.28, -0.85];
  const mid = (a, b) => a.map((v, i) => (v + b[i]) / 2);
  const triangles = [nose, left, mid(left, keel), nose, mid(left, keel), keel, nose, keel, mid(right, keel), nose, mid(right, keel), right].flat();
  const sail = new THREE.BufferGeometry();
  sail.setAttribute('position', new THREE.Float32BufferAttribute(triangles, 3));
  const base = [[0.45, 1.93, 0.3], [-0.45, 1.93, 0.3]];
  return {
    parts: [
      mesh(sail, (x) => (Math.abs(x) > 0.75 ? 0x7a35d6 : 0x22c3ad)),
      bar(nose, left, 0.025, 0xd0d4da), bar(nose, right, 0.025, 0xd0d4da), bar(nose, keel, 0.025, 0xd0d4da),
      bar(base[0], base[1], 0.022, 0x2a2e36),
      bar(base[0], [0, 2.44, 0.2], 0.018, 0x2a2e36), bar(base[1], [0, 2.44, 0.2], 0.018, 0x2a2e36),
      cords([[base[0], left], [base[1], right], [base[0], nose], [base[1], nose]])
    ],
    hands: [[0.3, 1.94, 0.3], [-0.3, 1.94, 0.3]]
  };
};

const balloon = (detail) => {
  const bunch = [
    [0, 4.15, 0, 0.62, 0xe5484d], [0.75, 3.75, 0.1, 0.5, 0x3fd0a5], [-0.72, 3.8, -0.12, 0.52, 0x4d9de0],
    [0.25, 3.55, -0.62, 0.44, 0xffbe0b], [-0.22, 3.5, 0.6, 0.42, 0xd93a6a]
  ];
  const parts = bunch.map(([x, y, z, r, color]) =>
    mesh(new THREE.SphereGeometry(r, 7 * detail, 5 * detail).scale(1, 1.18, 1), () => color, [x, y, z]));
  parts.push(cords(bunch.map(([x, y, z, r]) => [[x, y - r * 1.18, z], [0, 2.05, 0.12]]), 0xf2f0ea));
  parts.push(bar([-0.1, 2.02, 0.12], [0.1, 2.02, 0.12], 0.028, 0x6b5232));
  return { parts, hands: [[0.07, 2.02, 0.12], [-0.07, 2.02, 0.12]] };
};

const kite = () => {
  const top = [0, 4.5, -0.5], low = [0, 2.9, 0.55], left = [1.25, 3.65, 0.05], right = [-1.25, 3.65, 0.05], heart = [0, 3.75, 0.2];
  const sail = new THREE.BufferGeometry();
  sail.setAttribute('position', new THREE.Float32BufferAttribute(
    [top, left, heart, top, heart, right, heart, left, low, heart, low, right].flat(), 3));
  const tail = [[0, 2.9, 0.55], [0.25, 2.7, -0.2], [-0.2, 2.6, -0.9], [0.2, 2.55, -1.6]];
  const parts = [
    mesh(sail, (x, z) => ((x > 0) === (z > 0.1) ? 0xf08c14 : 0xfff1d0)),
    bar(top, low, 0.018, 0x6b5232), bar(left, right, 0.018, 0x6b5232),
    cords([...tail.slice(1).map((p, i) => [tail[i], p]), [left, [0.3, 2.05, 0.12]], [right, [-0.3, 2.05, 0.12]], [low, [0, 2.05, 0.12]]], 0x8a5cff),
    bar([-0.34, 2.03, 0.12], [0.34, 2.03, 0.12], 0.024, 0x2a2e36)
  ];
  for (const [x, y, z] of tail.slice(1)) {
    parts.push(mesh(new THREE.OctahedronGeometry(0.11).scale(1.6, 0.6, 0.4), () => 0xd93a6a, [x, y, z]));
  }
  return { parts, hands: [[0.28, 2.03, 0.12], [-0.28, 2.03, 0.12]] };
};

const rotor = (detail) => {
  const hub = new THREE.Group();
  hub.position.set(0, 2.62, -0.2);
  for (let i = 0; i < 3; i++) {
    const blade = mesh(new THREE.BoxGeometry(1.5, 0.025, 0.17, 3 * detail).translate(0.82, 0, 0), (x) => (x > 1.3 ? 0xffbe0b : 0x2b2d48));
    blade.rotation.y = (i / 3) * TAU;
    hub.add(blade);
  }
  hub.add(mesh(new THREE.SphereGeometry(0.09, 10, 6), () => 0xd11f2f));
  return {
    parts: [
      hub,
      mesh(new THREE.BoxGeometry(0.3, 0.38, 0.16), () => 0xd11f2f, [0, 1.3, -0.22]),
      bar([0, 1.4, -0.24], [0, 2.62, -0.2], 0.035, 0xd0d4da),
      bar([0, 1.5, -0.24], [0.34, 1.75, 0.2], 0.022, 0x2a2e36), bar([0, 1.5, -0.24], [-0.34, 1.75, 0.2], 0.022, 0x2a2e36)
    ],
    hands: [[0.34, 1.75, 0.22], [-0.34, 1.75, 0.22]],
    spin: hub
  };
};

const BUILDERS = { umbrella, parachute, wing, balloon, kite, rotor };

/**
 * The glider `id` (an unknown one is the umbrella). `group` is placed at the flyer's feet; `open(k)` unfolds it from the
 * hands, 0 folded .. 1 open; `update(time)` moves what moves. `detail` 1 is the light one.
 */
export function buildGlider(id, detail = 2) {
  const { parts, hands, spin = null } = (BUILDERS[id] ?? umbrella)(detail);
  const group = new THREE.Group();
  const fold = new THREE.Group();
  const held = (hands[0][1] + hands[1][1]) / 2;
  const inner = new THREE.Group();
  inner.position.y = -held;
  inner.add(...parts);
  fold.position.y = held;
  fold.add(inner);
  group.add(fold);
  return {
    group,
    hands,
    open(k) {
      // A little past open and back, as cloth does catching the air
      const e = 1 + 2.2 * (k - 1) ** 3 + 1.2 * (k - 1) ** 2;
      fold.scale.set(0.08 + 0.92 * e, 0.35 + 0.65 * e, 0.08 + 0.92 * e);
    },
    update(time) {
      if (spin) spin.rotation.y = time * 22;
    }
  };
}

/** Takes a built object out of its scene and frees its shapes and materials. */
export function release(root) {
  root.removeFromParent();
  root.traverse((part) => {
    part.geometry?.dispose();
    part.material?.dispose?.();
  });
}

/** One canopy shape for the many that are only seen from far off. */
export function farCanopy() {
  return new THREE.SphereGeometry(1.7, 10, 4, 0, TAU, 0, Math.PI * 0.34).scale(1, 0.8, 1).translate(0, 2.2, 0);
}
