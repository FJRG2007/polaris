// js/weapon-models.js
// Low-poly weapon models built from primitives, so nothing is downloaded. Each one faces +Z with its grip at the
// origin, and is merged into one mesh per material, so a weapon costs at most four draw calls. Geometry and materials
// are built once and shared by everybody who holds that weapon (the player, the crews, other players, pickups).
import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const FINISHES = {
  steel: { color: 0x3b4048, roughness: 0.35, metalness: 0.8 },
  polymer: { color: 0x17191d, roughness: 0.75, metalness: 0.1 },
  trim: { color: 0x8a6a45, roughness: 0.6, metalness: 0.1 },
  dot: { color: 0x111111, roughness: 0.5, metalness: 0, emissive: 0x49ff9a }
};

// box: [finish, 'box', width, height, length, y, z, tilt]   tube: [finish, 'tube', radius, length, y, z]
const PARTS = {
  pistol: [
    ['steel', 'box', 0.055, 0.06, 0.26, 0.075, 0.06], // slide
    ['polymer', 'box', 0.048, 0.035, 0.22, 0.032, 0.045], // frame
    ['polymer', 'box', 0.046, 0.15, 0.065, -0.05, -0.02, 0.25], // grip
    ['polymer', 'box', 0.012, 0.008, 0.075, -0.012, 0.05], // trigger guard
    ['steel', 'box', 0.008, 0.035, 0.012, 0.008, 0.042, 0.3], // trigger
    ['steel', 'tube', 0.016, 0.03, 0.078, 0.2], // muzzle
    ['polymer', 'box', 0.01, 0.022, 0.012, 0.115, 0.17], // front sight
    ['polymer', 'box', 0.034, 0.02, 0.014, 0.114, -0.05], // rear sight
    ['dot', 'box', 0.006, 0.006, 0.004, 0.124, 0.163]
  ],
  smg: [
    ['polymer', 'box', 0.065, 0.095, 0.3, 0.06, 0.06], // receiver
    ['steel', 'box', 0.05, 0.02, 0.28, 0.118, 0.06], // top rail
    ['steel', 'tube', 0.02, 0.14, 0.07, 0.27], // barrel
    ['polymer', 'tube', 0.03, 0.09, 0.07, 0.25], // shroud
    ['polymer', 'box', 0.048, 0.14, 0.06, -0.045, -0.03, 0.22], // grip
    ['steel', 'box', 0.04, 0.2, 0.052, -0.075, 0.12, -0.1], // magazine
    ['polymer', 'box', 0.02, 0.02, 0.16, 0.08, -0.16], // stock rod
    ['polymer', 'box', 0.045, 0.11, 0.03, 0.04, -0.245], // stock plate
    ['polymer', 'box', 0.012, 0.035, 0.012, 0.145, 0.19], // front sight
    ['polymer', 'box', 0.034, 0.035, 0.016, 0.143, -0.06], // rear sight
    ['dot', 'box', 0.006, 0.006, 0.004, 0.166, 0.183]
  ],
  rifle: [
    ['steel', 'box', 0.065, 0.09, 0.32, 0.06, 0.04], // receiver
    ['trim', 'box', 0.07, 0.07, 0.22, 0.055, 0.31], // handguard
    ['steel', 'tube', 0.017, 0.26, 0.068, 0.54], // barrel
    ['polymer', 'tube', 0.026, 0.05, 0.068, 0.69], // muzzle brake
    ['polymer', 'box', 0.048, 0.13, 0.06, -0.04, -0.04, 0.3], // grip
    ['polymer', 'box', 0.042, 0.12, 0.075, -0.045, 0.11, -0.15], // magazine, upper
    ['polymer', 'box', 0.042, 0.09, 0.075, -0.135, 0.135, -0.4], // magazine, curve
    ['trim', 'box', 0.055, 0.085, 0.17, 0.035, -0.2, -0.08], // stock
    ['polymer', 'box', 0.06, 0.12, 0.025, 0.022, -0.29], // butt plate
    ['polymer', 'tube', 0.032, 0.14, 0.15, 0.02], // scope
    ['steel', 'box', 0.02, 0.03, 0.06, 0.112, 0.02], // scope mount
    ['polymer', 'box', 0.012, 0.055, 0.012, 0.12, 0.42], // front sight
    ['dot', 'box', 0.012, 0.012, 0.004, 0.15, -0.052]
  ],
  sniper: [
    ['steel', 'box', 0.062, 0.085, 0.3, 0.055, 0.03], // receiver
    ['trim', 'box', 0.066, 0.06, 0.34, 0.04, 0.34], // forestock
    ['steel', 'tube', 0.018, 0.5, 0.068, 0.72], // long barrel
    ['polymer', 'tube', 0.028, 0.07, 0.068, 1.0], // muzzle brake
    ['polymer', 'box', 0.048, 0.13, 0.06, -0.04, -0.04, 0.3], // grip
    ['polymer', 'box', 0.044, 0.08, 0.07, -0.025, 0.09], // magazine
    ['trim', 'box', 0.056, 0.1, 0.24, 0.025, -0.23, -0.06], // stock
    ['polymer', 'box', 0.062, 0.14, 0.028, 0.015, -0.36], // butt plate
    ['polymer', 'tube', 0.03, 0.34, 0.165, 0.04], // scope tube
    ['polymer', 'tube', 0.045, 0.07, 0.165, 0.23], // objective bell
    ['steel', 'box', 0.02, 0.045, 0.04, 0.122, -0.05], // rear ring
    ['steel', 'box', 0.02, 0.045, 0.04, 0.122, 0.13], // front ring
    ['dot', 'box', 0.012, 0.012, 0.004, 0.165, -0.132]
  ],
  shotgun: [
    ['steel', 'box', 0.066, 0.095, 0.24, 0.055, 0.02], // receiver
    ['steel', 'tube', 0.024, 0.46, 0.085, 0.37], // barrel
    ['steel', 'tube', 0.019, 0.4, 0.04, 0.34], // tube magazine
    ['trim', 'box', 0.066, 0.055, 0.17, 0.035, 0.34], // pump
    ['polymer', 'box', 0.05, 0.12, 0.062, -0.035, -0.07, 0.4], // grip
    ['trim', 'box', 0.056, 0.095, 0.2, 0.012, -0.19, -0.14], // stock
    ['polymer', 'box', 0.062, 0.115, 0.025, -0.006, -0.29], // butt pad
    ['polymer', 'box', 0.014, 0.016, 0.014, 0.115, 0.58], // bead
    ['dot', 'box', 0.007, 0.007, 0.004, 0.128, 0.573]
  ]
};

/**
 * Where each weapon's muzzle and line of sight are, and where hands go on it (`grip` for the right palm, `support` for
 * the left one, `magazine` for reloading), in its own coordinates.
 */
const WEAPON_POINTS = {
  pistol: { muzzle: [0, 0.078, 0.23], sight: 0.124, grip: [0, -0.025, -0.02], support: [0.022, -0.045, -0.01], magazine: [0, -0.13, -0.04] },
  smg: { muzzle: [0, 0.07, 0.35], sight: 0.166, grip: [0, -0.04, -0.03], support: [0, 0.025, 0.22], magazine: [0, -0.15, 0.12] },
  rifle: { muzzle: [0, 0.068, 0.72], sight: 0.15, grip: [0, -0.035, -0.04], support: [0, 0.005, 0.3], magazine: [0, -0.13, 0.12] },
  sniper: { muzzle: [0, 0.068, 1.04], sight: 0.165, grip: [0, -0.035, -0.04], support: [0, 0.0, 0.33], magazine: [0, -0.08, 0.09] },
  shotgun: { muzzle: [0, 0.085, 0.61], sight: 0.128, grip: [0, -0.03, -0.07], support: [0, 0.01, 0.31], magazine: [0, -0.01, 0.08] }
};

let materials = null;
const cache = new Map();

function finishMaterials() {
  materials ??= Object.fromEntries(Object.entries(FINISHES).map(([name, finish]) => [name, new THREE.MeshStandardNodeMaterial(finish)]));
  return materials;
}

function partGeometry([, shape, ...n]) {
  if (shape === 'tube') {
    const [radius, length, y, z] = n;
    return new THREE.CylinderGeometry(radius, radius, length, 10).rotateX(Math.PI / 2).translate(0, y, z);
  }
  const [width, height, length, y, z, tilt = 0] = n;
  return new THREE.BoxGeometry(width, height, length).rotateX(tilt).translate(0, y, z);
}

function weaponGeometries(id) {
  let built = cache.get(id);
  if (built) return built;
  if (!PARTS[id]) throw new Error(`unknown weapon ${id}`);
  built = Object.keys(FINISHES).flatMap((finish) => {
    const parts = PARTS[id].filter((p) => p[0] === finish).map(partGeometry);
    return parts.length ? [{ finish, geometry: mergeGeometries(parts) }] : [];
  });
  cache.set(id, built);
  return built;
}

/** A new holder of the weapon: its own group, sharing geometry and materials. */
function createWeaponModel(id) {
  const group = new THREE.Group();
  group.name = `weapon-${id}`;
  const shared = finishMaterials();
  for (const { finish, geometry } of weaponGeometries(id)) group.add(new THREE.Mesh(geometry, shared[finish]));
  return group;
}

export { WEAPON_POINTS, createWeaponModel };
