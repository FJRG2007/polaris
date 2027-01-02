// How each outfit of the catalog (src/lib/cosmetics/catalog.ts) looks on the person rig: the colours of coat, legs and
// shirt, and the things worn on the head and back. Accessories are modelled around the rig's bind pose (metres, feet at
// the origin, facing +z), so they only have to follow a bone (cosmetics/avatar.js).

import * as THREE from 'three/webgpu';

const TAU = Math.PI * 2;

// Each piece: [bone, geometry, colour, position, rotation?]
const cap = (radius, y, theta = Math.PI / 2) => [() => new THREE.SphereGeometry(radius, 14, 6, 0, TAU, 0, theta), [0, y, -0.005]];
const beanie = (color, pompom) => [
  ['HEAD', cap(0.128, 1.71)[0], color, [0, 1.71, -0.005]],
  ...(pompom ? [['HEAD', () => new THREE.SphereGeometry(0.04, 8, 6), pompom, [0, 1.855, -0.005]]] : [])
];
const brimmedHat = (color, band) => [
  ['HEAD', () => new THREE.CylinderGeometry(0.21, 0.21, 0.014, 20), color, [0, 1.755, 0]],
  ['HEAD', () => new THREE.CylinderGeometry(0.095, 0.115, 0.11, 16), color, [0, 1.815, 0]],
  ['HEAD', () => new THREE.CylinderGeometry(0.118, 0.118, 0.025, 16), band, [0, 1.775, 0]]
];
const helmet = (color, visor) => [
  ['HEAD', cap(0.145, 1.685)[0], color, [0, 1.685, -0.005]],
  ['HEAD', () => new THREE.CylinderGeometry(0.146, 0.146, 0.035, 16, 1, true, -1.1, 2.2), visor, [0, 1.69, -0.002]],
  ['HEAD', () => new THREE.BoxGeometry(0.025, 0.02, 0.24), 0xffffff, [0, 1.826, -0.005]]
];
const goggles = (frame, glass) => [
  ...[-0.038, 0.038].flatMap((x) => [
    ['HEAD', () => new THREE.TorusGeometry(0.028, 0.009, 6, 14), frame, [x, 1.725, 0.118]],
    ['HEAD', () => new THREE.CircleGeometry(0.025, 14), glass, [x, 1.725, 0.12]]
  ]),
  ['HEAD', () => new THREE.TorusGeometry(0.117, 0.008, 5, 24), frame, [0, 1.725, 0], [Math.PI / 2, 0, 0]]
];
const mask = (color) => [
  ['HEAD', () => new THREE.CylinderGeometry(0.117, 0.096, 0.085, 16, 1, true, -1.3, 2.6), color, [0, 1.585, 0.002]]
];
const backpack = (color, flap) => [
  ['CHEST', () => new THREE.BoxGeometry(0.27, 0.32, 0.13), color, [0, 1.27, -0.2]],
  ['CHEST', () => new THREE.BoxGeometry(0.29, 0.1, 0.15), flap, [0, 1.41, -0.2]]
];
const scarf = (color) => [
  ['CHEST', () => new THREE.TorusGeometry(0.085, 0.038, 6, 16), color, [0, 1.505, -0.005], [Math.PI / 2, 0, 0]],
  ['CHEST', () => new THREE.BoxGeometry(0.085, 0.3, 0.025), color, [0.06, 1.36, -0.15], [0.25, 0, 0.18]]
];

/** `colors: null` is the clothes the player's character already wears. */
export const OUTFITS = Object.freeze({
  street: { colors: null, pieces: [] },
  courier: { colors: { coat: 0xff7a1a, legs: 0x2b2f3a, shirt: 0xffffff }, pieces: [...beanie(0x1f2937), ...backpack(0x2f6fed, 0x1f4fb8)] },
  aviator: { colors: { coat: 0x6b4226, legs: 0x3b3f2f, shirt: 0xefe6d2 }, pieces: [...goggles(0x3a2a1a, 0x8fd8ff), ...scarf(0xf5f1e6)] },
  ranger: { colors: { coat: 0x4d6b3c, legs: 0x5c4a32, shirt: 0xd9c9a0 }, pieces: [...brimmedHat(0x8a6a42, 0x3e2d1c), ...backpack(0x3e4a2c, 0x2c351f)] },
  racer: { colors: { coat: 0xd11f2f, legs: 0x15161a, shirt: 0xffffff }, pieces: helmet(0xd11f2f, 0x11151c) },
  stealth: { colors: { coat: 0x171a20, legs: 0x101216, shirt: 0x3a404a }, pieces: [...beanie(0x171a20), ...mask(0x23272f)] },
  frost: { colors: { coat: 0x9fd8ff, legs: 0x2e4a7a, shirt: 0xf4fbff }, pieces: [...beanie(0xf4fbff, 0x2f6fed), ...scarf(0x2f6fed)] }
});
