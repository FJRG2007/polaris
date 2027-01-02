// What an arena looks like: textured ground, walls and cover of its theme and a skyline beyond the walls. The sky and
// the light are the city's own, which stay in the scene. Textures are drawn into data here: no canvas, no files.
import * as THREE from 'three/webgpu';

const SIZE = 64;

const shade = (hex, by) => [16, 8, 0].map((bit) => Math.max(0, Math.min(255, ((hex >> bit) & 255) * by)));
const noise = (x, y) => {
  const v = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return v - Math.floor(v);
};

// What each pixel of a surface is: the share of its color, or another color
const PATTERNS = {
  asphalt: (x, y) => 0.85 + noise(x, y) * 0.3,
  concrete: (x, y) => (x % 32 === 0 || y % 32 === 0 ? 0.72 : 0.93 + noise(x, y) * 0.14),
  tiles: (x, y) => (x % 16 === 0 || y % 16 === 0 ? 0.6 : 0.95 + noise(x >> 4, y >> 4) * 0.12),
  brick: (x, y) => (y % 8 === 0 || (x + ((y >> 3) % 2) * 8) % 16 === 0 ? 1.35 : 0.85 + noise((x + 8) >> 4, y >> 3) * 0.25),
  ribs: (x, y) => (y < 3 || y > 60 ? 0.6 : x % 8 < 3 ? 0.78 : 1.05),
  planks: (x, y) => (x % 16 === 0 || y < 4 || y > 59 || Math.abs(x - y) < 3 ? 0.65 : 0.92 + noise(x >> 4, y) * 0.16),
  stripes: (x, y) => ((x + y) % 32 < 16 ? 1.1 : 0.55),
  windows: (x, y) => {
    const glass = x % 16 > 3 && x % 16 < 13 && y % 16 > 3 && y % 16 < 13;
    if (!glass) return 1;
    return noise(x >> 4, y >> 4) > 0.65 ? [255, 214, 140] : [52, 66, 88];
  }
};

function texture(pattern, color) {
  const data = new Uint8Array(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const v = PATTERNS[pattern](x, y);
      data.set([...(typeof v === 'number' ? shade(color, v) : v), 255], (y * SIZE + x) * 4);
    }
  }
  const map = new THREE.DataTexture(data, SIZE, SIZE);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.colorSpace = THREE.SRGBColorSpace;
  map.needsUpdate = true;
  return map;
}

// Per kind of thing: [pattern, color, metres one repeat of it covers]
const SURFACES = {
  container: ['ribs', 0x2f6f8f, 2.6], crate: ['planks', 0x9a7440, 1.4], barrier: ['stripes', 0xd8d2c4, 1.2],
  kiosk: ['ribs', 0x2f7d4f, 2], bench: ['planks', 0x6e4a2c, 1], pillar: ['tiles', 0xb9a88f, 1.5],
  wall: ['brick', 0x96553f, 3], deck: ['concrete', 0x8c8f94, 3], train: ['windows', 0xc4c9d1, 3.2], unit: ['ribs', 0xaeb4ba, 1.6]
};
const RED = ['ribs', 0x8f3a2f, 2.6];

// `ground` and `edge` (what walls the map in, drawn `edgeHeight` high); `below` is how far down the street outside is
export const ARENA_THEMES = Object.freeze({
  yard: { ground: ['asphalt', 0x55585e, 6], edge: ['windows', 0xa8735a, 6], edgeHeight: 11, wall: ['windows', 0xb59b7c, 5], below: 0.3 },
  docks: { ground: ['concrete', 0x8a8c8e, 8], edge: ['ribs', 0x7d4a38, 2.6], edgeHeight: 5.2, wall: SURFACES.wall, below: 0.3 },
  court: { ground: ['tiles', 0xb8b2a4, 4], edge: ['tiles', 0x4f7f8c, 3], edgeHeight: 6, wall: SURFACES.wall, below: 0.3 },
  roofs: { ground: ['concrete', 0x4c4a48, 5], edge: ['brick', 0x8a5a48, 2], edgeHeight: 1.2, wall: SURFACES.wall, below: 30 }
});

/** A box (or a cylinder) whose texture repeats every `tile` metres. */
function shaped(o, w, h, d, tile) {
  const geometry = o === 'pillar' ? new THREE.CylinderGeometry(w / 2, w / 2, h, 12) : new THREE.BoxGeometry(w, h, d);
  const uv = geometry.attributes.uv, normal = geometry.attributes.normal;
  for (let i = 0; i < uv.count; i++) {
    const across = Math.abs(normal.getX(i)) > 0.9 ? d : w;
    const up = Math.abs(normal.getY(i)) > 0.9 ? d : h;
    uv.setXY(i, (uv.getX(i) * across) / tile, (uv.getY(i) * up) / tile);
  }
  return geometry;
}

/**
 * Everything of `map` there is to see, as one group: its ground is named `ArenaGround`. `kit` is the game's own city
 * ({ building, ground, prop }), used where it has something; without one every surface is a texture drawn here.
 */
export function buildArenaScenery(map, kit = null) {
  const theme = ARENA_THEMES[map.id] ?? ARENA_THEMES.yard;
  const root = new THREE.Group();
  root.name = 'MatchArena';
  const materials = new Map();
  const material = ([pattern, color]) => {
    const key = `${pattern}:${color}`;
    if (!materials.has(key)) materials.set(key, new THREE.MeshStandardNodeMaterial({ map: texture(pattern, color), roughness: 0.85 }));
    return materials.get(key);
  };
  const add = (kind, surface, x, y, z, w, h, d) => {
    const mesh = new THREE.Mesh(shaped(kind, w, h, d, surface[2]), material(surface));
    mesh.position.set(x, y, z);
    root.add(mesh);
    return mesh;
  };
  const { x: cx, z: cz } = map.hill;
  const { x: hx, z: hz } = map.half;
  const floor = add('ground', theme.ground, cx, -0.1, cz, hx * 2 + 2, 0.2, hz * 2 + 2);
  floor.name = 'ArenaGround';
  floor.material = kit?.ground(map.id) ?? floor.material;
  // A building of the game's, or a textured block where it has none
  const building = (surface, x, y, z, w, h, d, edge = false) => {
    const own = kit?.building({ x, y, z, w, h, d }, { id: map.id, edge });
    if (own) root.add(own);
    else add('block', surface, x, y, z, w, h, d);
  };
  // The street outside, so no edge of the world is ever seen
  add('ground', ['asphalt', 0x3a3c42, 8], cx, -theme.below - 0.2, cz, 600, 0.2, 600);
  if (theme.below > 1) add('block', ['windows', 0x8a6a58, 6], cx, -theme.below / 2 - 0.2, cz, hx * 2 + 2, theme.below, hz * 2 + 2);
  let containers = 0;
  for (const o of map.obstacles) {
    if (o.kind === 'boundary') {
      // A parapet stays a low wall: a facade on it would be windows on a ledge
      if (theme.edgeHeight < 3) add(o.kind, theme.edge, o.x, theme.edgeHeight / 2, o.z, o.w, theme.edgeHeight, o.d);
      else building(theme.edge, o.x, theme.edgeHeight / 2, o.z, o.w, theme.edgeHeight, o.d, true);
      continue;
    }
    if (o.kind === 'wall') {
      building(theme.wall, o.x, o.h / 2, o.z, o.w, o.h, o.d);
      continue;
    }
    const prop = kit?.prop(o.kind, o);
    if (prop) {
      prop.position.set(o.x, 0, o.z);
      root.add(prop);
      continue;
    }
    let surface = SURFACES[o.kind] ?? SURFACES.wall;
    if (o.kind === 'container' && containers++ % 2) surface = RED;
    add(o.kind, surface, o.x, o.h / 2, o.z, o.w, o.h, o.d);
  }
  // The city round about: two rings of blocks, the same in every browser
  const tones = [0x9c7a66, 0x7d8796, 0xb3a48c, 0x6d6f7c];
  for (let i = 0; i < 40; i++) {
    const angle = (i / 20) * Math.PI * 2 + (i >= 20 ? 0.16 : 0);
    const far = (i >= 20 ? 55 : 24) + noise(i, 1) * 10;
    const w = 12 + noise(i, 2) * 8, h = 18 + noise(i, 3) * (i >= 20 ? 60 : 24);
    building(['windows', tones[i % tones.length], 6], cx + Math.sin(angle) * (hx + far), h / 2 - theme.below,
      cz + Math.cos(angle) * (hz + far), w, h, w);
  }
  return root;
}
