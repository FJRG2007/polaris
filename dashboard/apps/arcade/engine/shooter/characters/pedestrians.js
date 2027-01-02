import * as THREE from 'three/webgpu';
import {
  Fn,
  If,
  float,
  int,
  vec2,
  vec3,
  vec4,
  color,
  attribute,
  instanceIndex,
  attributeArray,
  normalLocal,
  varying,
  vertexStage,
  cross,
  normalize,
  sin,
  abs,
  fract,
  max,
  clamp,
  mix,
  step,
  smoothstep,
  dot,
  pow,
  length,
  normalView,
  positionViewDirection
} from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PERSON_MOVE } from '../player/player-rules.js';
import { WEAPON_POINTS } from '../combat/weapon-models.js';
import { punchReach } from '../combat/melee.js';
import { AIR_POSES, HOLDS, LAND_SECONDS, jumpPhase, landingSquash, reloadHand } from './animation.js';

// Skinned characters for pedestrian-system.js and the player controllers, drawn stylized: a larger head with painted
// eyes, broad shoulders, big hands and shoes, bright two-tone clothes, caps and backpacks, and a rim of sky light.
// Each crowd level uses one instanced draw, with 15-bone poses in a storage buffer and seeded appearance.
// PersonRig plants footsteps in world space and uses two-bone IK to place the legs; it also handles
// turns, curb steps, running, jumping, evasive dives, cycling and weight shifts while standing.

// ============================================================================
// 1. SKELETON
// ============================================================================
const BONE = {
  PELVIS: 0,
  CHEST: 1,
  HEAD: 2,
  UPPER_ARM_L: 3,
  FOREARM_L: 4,
  UPPER_ARM_R: 5,
  FOREARM_R: 6,
  THIGH_L: 7,
  SHIN_L: 8,
  FOOT_L: 9,
  TOE_L: 10,
  THIGH_R: 11,
  SHIN_R: 12,
  FOOT_R: 13,
  TOE_R: 14
};
const BONE_COUNT = 15;
// vec4s per person in the pose buffer: (quaternion) and (translation, scale) per bone, then (seed, female, girth, hair)
const INFO = BONE_COUNT * 2; // then what an outfit dresses them in: coat (w: 1 while worn), legs, shirt
const STRIDE = INFO + 4;

// Bind pose (metres, a 1.75 m person standing at the origin facing +Z, +X on their left): legs straight down, arms
// hanging 8 degrees out from the body
const THIGH = 0.42;
const SHIN = 0.42;
const ANKLE_H = 0.08;
const HIP_X = 0.09;
const UPPER_ARM = 0.3;
const FOREARM = 0.255;
const ARM_BIND_ABDUCTION = 0.14;
const PELVIS_Y = 0.96;
const HIP_Y = ANKLE_H + SHIN + THIGH;
const SIDES = [1, -1]; // left (+X), right (-X)
const LIMB = {
  upperArm: [BONE.UPPER_ARM_L, BONE.UPPER_ARM_R],
  forearm: [BONE.FOREARM_L, BONE.FOREARM_R],
  thigh: [BONE.THIGH_L, BONE.THIGH_R],
  shin: [BONE.SHIN_L, BONE.SHIN_R],
  foot: [BONE.FOOT_L, BONE.FOOT_R],
  toe: [BONE.TOE_L, BONE.TOE_R]
};

function shoulderJoint(female) {
  return female ? [0.176, 1.415, -0.015] : [0.202, 1.43, -0.015];
}

// The stylized head: everything on it grows about the top of the neck, and the shaders paint it in the unscaled space
const HEAD_SCALE = 1.17;
const HEAD_PIVOT = [0, 1.5, -0.012];
const headShape = (v) => v.set(
  v.x * HEAD_SCALE,
  HEAD_PIVOT[1] + (v.y - HEAD_PIVOT[1]) * HEAD_SCALE,
  HEAD_PIVOT[2] + (v.z - HEAD_PIVOT[2]) * HEAD_SCALE
);
const LIMB_GIRTH = { arm: 1.16, leg: 1.08, hand: 1.3 };
// Chest and shoulders out, waist in
const torsoWidth = (y) => (y > 1.19 && y < 1.485 ? 1.11 : y > 0.98 && y < 1.15 ? 0.93 : 1);

function bindJoints(female) {
  const sh = shoulderJoint(female);
  const ax = Math.sin(ARM_BIND_ABDUCTION) * UPPER_ARM;
  const ay = -Math.cos(ARM_BIND_ABDUCTION) * UPPER_ARM;
  const j = [];
  j[BONE.PELVIS] = new THREE.Vector3(0, PELVIS_Y, 0);
  j[BONE.CHEST] = new THREE.Vector3(0, 1.12, -0.01);
  j[BONE.HEAD] = new THREE.Vector3(0, 1.52, -0.012);
  SIDES.forEach((side, k) => {
    j[LIMB.upperArm[k]] = new THREE.Vector3(side * sh[0], sh[1], sh[2]);
    j[LIMB.forearm[k]] = new THREE.Vector3(side * (sh[0] + ax), sh[1] + ay, sh[2]);
    j[LIMB.thigh[k]] = new THREE.Vector3(side * HIP_X, HIP_Y, 0);
    j[LIMB.shin[k]] = new THREE.Vector3(side * HIP_X, ANKLE_H + SHIN, 0);
    j[LIMB.foot[k]] = new THREE.Vector3(side * HIP_X, ANKLE_H, 0);
    j[LIMB.toe[k]] = new THREE.Vector3(side * HIP_X, 0.02, 0.135);
  });
  return j;
}
const BIND = [bindJoints(false), bindJoints(true)];

// ============================================================================
// 2. SKINNED LOFTED BODY GEOMETRY
// ============================================================================
const PART = { BODY: 0, LEG: 1, SHOE: 2, ARM: 3, HAND: 4, HEAD: 5, HAIR: 6, LONG_HAIR: 7, CAP: 8, PACK: 9 };

// Superellipse ring around a vertical axis (x across, z to the front `rzF` or back `rzB`); `bump(a)` pushes points out
function ringY(y, rx, rzF, rzB, cz, n, ex = 2, bump = null, cx = 0) {
  const e = 2 / ex;
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    let x = Math.sign(c) * Math.abs(c) ** e * rx;
    let z = Math.sign(s) * Math.abs(s) ** e * (s >= 0 ? rzF : rzB);
    const b = bump ? bump(a) : 0;
    if (b) {
      const r = Math.hypot(x, z) || 1;
      x += (x / r) * b;
      z += (z / r) * b;
    }
    out.push(new THREE.Vector3(cx + x, y, cz + z));
  }
  return out;
}

const _down = new THREE.Vector3(0, -1, 0);
const _yAxis = new THREE.Vector3(0, 1, 0);
// Ring around a limb axis `dir` (rows run along it): x stays roughly across the body, z to the front; `twist` turns
// the ring about the axis
function limbRing(center, dir, rx, rz, n, ex = 2, twist = 0) {
  const q = new THREE.Quaternion().setFromUnitVectors(_down, dir);
  return ringY(0, rx, rz, rz, 0, n, ex).map((p) => p.applyAxisAngle(_yAxis, twist).applyQuaternion(q).add(center));
}

// Gaussian bump around angle a0 (wrapping)
function lobe(a, a0, width) {
  let d = a - a0;
  d -= Math.round(d / (Math.PI * 2)) * Math.PI * 2;
  return Math.exp(-(d * d) / (width * width));
}

// Closed loft through rings of equal size (rows of the surface), with optional flat caps (centroid fans). Returns
// positions, uvs (u along the rows, v around), indices and the row each vertex belongs to; rings with the same layout
// give vertex-for-vertex matching positions, which the morph targets rely on.
function loftRings(sections, capStart, capEnd) {
  const rows = sections.length;
  const columns = sections[0].length;
  const per = columns + 1;
  const positions = [];
  const uvs = [];
  const indices = [];
  const rowOf = [];
  const rowU = [0];
  for (let i = 1; i < rows; i++) {
    let d = 0;
    for (let j = 0; j < columns; j++) d += sections[i][j].distanceTo(sections[i - 1][j]);
    rowU.push(rowU[i - 1] + d / columns);
  }
  const totalU = rowU[rows - 1] || 1;
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < per; j++) {
      const p = sections[i][j % columns];
      positions.push(p.x, p.y, p.z);
      uvs.push(rowU[i] / totalU, j / columns);
      rowOf.push(i);
    }
  }
  for (let i = 0; i < rows - 1; i++) {
    for (let j = 0; j < columns; j++) {
      const a = i * per + j;
      const b = a + 1;
      const c = a + per + 1;
      const d = a + per;
      indices.push(a, b, d, b, c, d);
    }
  }
  const cap = (row, flip) => {
    const start = positions.length / 3;
    const centre = new THREE.Vector3();
    for (let j = 0; j < columns; j++) {
      const p = sections[row][j];
      centre.add(p);
      positions.push(p.x, p.y, p.z);
      uvs.push(row === 0 ? 0 : 1, j / columns);
      rowOf.push(row);
    }
    centre.divideScalar(columns);
    positions.push(centre.x, centre.y, centre.z);
    uvs.push(row === 0 ? 0 : 1, 0.5);
    rowOf.push(row);
    const c = start + columns;
    for (let j = 0; j < columns; j++) {
      const a = start + j;
      const b = start + ((j + 1) % columns);
      if (flip) indices.push(c, b, a);
      else indices.push(c, a, b);
    }
  };
  // rings run counter-clockwise looking back along the rows: the first cap faces back, the last one forward
  if (capStart) cap(0, true);
  if (capEnd) cap(rows - 1, false);
  return { positions, uvs, indices, rowOf, rows, per };
}

class BodyBuilder {
  constructor() {
    this.geometries = [];
  }

  // rows: { pts, ptsF (female), ptsH (more hair volume), ptsL (long hair), skin: [boneA, boneB, weightB], axis }
  // flattenBelow: normals of vertices lower than this face less downwards (the crotch of the trousers reads as cloth,
  // not as a dark gap between the legs)
  loft(rows, part, { capStart = false, capEnd = false, flattenBelow = -1, shape = null } = {}) {
    if (shape) {
      for (const row of rows) {
        for (const key of ['pts', 'ptsF', 'ptsH', 'ptsL']) row[key] = row[key]?.map((p) => shape(p.clone()));
      }
    }
    const lo = loftRings(rows.map((r) => r.pts), capStart, capEnd);
    const variant = (key) => (rows.some((r) => r[key]) ? loftRings(rows.map((r) => r[key] || r.pts), capStart, capEnd).positions : null);
    const fem = variant('ptsF');
    const vol = variant('ptsH');
    const long = variant('ptsL');

    const geo = new THREE.BufferGeometry();
    geo.setIndex(lo.indices);
    // normals of the shape as seen: the long hair's hanging down, not its bind pose folded away inside the head
    geo.setAttribute('position', new THREE.Float32BufferAttribute(long || lo.positions, 3));
    geo.computeVertexNormals();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(lo.positions, 3));
    // weld the normals along the seam of every ring
    const normals = geo.attributes.normal;
    for (let i = 0; i < lo.rows; i++) {
      const a = i * lo.per;
      const b = a + lo.per - 1;
      _seam.set(normals.getX(a) + normals.getX(b), normals.getY(a) + normals.getY(b), normals.getZ(a) + normals.getZ(b)).normalize();
      normals.setXYZ(a, _seam.x, _seam.y, _seam.z);
      normals.setXYZ(b, _seam.x, _seam.y, _seam.z);
    }
    for (let v = 0; v < normals.count; v++) {
      if (lo.positions[v * 3 + 1] >= flattenBelow || normals.getY(v) >= 0) continue;
      _seam.set(normals.getX(v), normals.getY(v) * 0.3, normals.getZ(v)).normalize();
      normals.setXYZ(v, _seam.x, _seam.y, _seam.z);
    }

    // Packed (WebGPU allows 8 vertex buffers): skin = (bone A, bone B, weight of B, part), extra = (girth direction
    // x & z, u along the loft), femaleDelta, hairDelta (hair volume on the shell, hair length on the long hair)
    const pos = lo.positions;
    const count = pos.length / 3;
    const skin = new Float32Array(count * 4);
    const extra = new Float32Array(count * 3);
    const femaleDelta = new Float32Array(count * 3);
    const hairDelta = new Float32Array(count * 3);
    const hair = vol || long;
    for (let v = 0; v < count; v++) {
      const row = rows[lo.rowOf[v]];
      skin[v * 4] = row.skin[0];
      skin[v * 4 + 1] = row.skin[1];
      skin[v * 4 + 2] = row.skin[2];
      skin[v * 4 + 3] = part;
      if (row.axis) {
        extra[v * 3] = pos[v * 3] - row.axis.x;
        extra[v * 3 + 1] = pos[v * 3 + 2] - row.axis.z;
      }
      extra[v * 3 + 2] = lo.uvs[v * 2];
      for (let k = 0; k < 3; k++) {
        if (fem) femaleDelta[v * 3 + k] = fem[v * 3 + k] - pos[v * 3 + k];
        if (hair) hairDelta[v * 3 + k] = hair[v * 3 + k] - pos[v * 3 + k];
      }
    }
    geo.setAttribute('skin', new THREE.BufferAttribute(skin, 4));
    geo.setAttribute('extra', new THREE.BufferAttribute(extra, 3));
    geo.setAttribute('femaleDelta', new THREE.BufferAttribute(femaleDelta, 3));
    geo.setAttribute('hairDelta', new THREE.BufferAttribute(hairDelta, 3));
    this.geometries.push(geo);
  }

  build() {
    const geo = mergeGeometries(this.geometries);
    geo.computeBoundingSphere();
    return geo;
  }
}
const _seam = new THREE.Vector3();

// Profiles: [y, rx, rzFront, rzBack, centreZ, keepInFarLod] for the male base and the female morph target
const TORSO = {
  m: [
    [1.615, 0.046, 0.044, 0.048, -0.004, 1],
    [1.575, 0.051, 0.049, 0.053, -0.008, 0],
    [1.53, 0.058, 0.053, 0.057, -0.013, 1],
    [1.5, 0.1, 0.064, 0.07, -0.018, 0],
    [1.47, 0.163, 0.08, 0.082, -0.02, 1],
    [1.44, 0.188, 0.095, 0.089, -0.018, 1],
    [1.4, 0.186, 0.108, 0.093, -0.014, 0],
    [1.34, 0.177, 0.118, 0.096, -0.01, 1],
    [1.27, 0.167, 0.117, 0.093, -0.006, 0],
    [1.2, 0.157, 0.11, 0.089, -0.002, 1],
    [1.13, 0.15, 0.104, 0.086, 0, 0],
    [1.06, 0.154, 0.101, 0.089, 0, 1],
    [0.99, 0.163, 0.099, 0.099, 0, 0],
    [0.935, 0.166, 0.095, 0.106, 0, 1],
    [0.885, 0.152, 0.078, 0.1, 0, 0],
    [0.845, 0.1, 0.055, 0.075, 0, 1]
  ],
  f: [
    [1.615, 0.042, 0.04, 0.044, -0.004],
    [1.575, 0.045, 0.043, 0.047, -0.008],
    [1.53, 0.051, 0.047, 0.051, -0.012],
    [1.5, 0.086, 0.056, 0.062, -0.016],
    [1.47, 0.142, 0.072, 0.074, -0.018],
    [1.44, 0.164, 0.085, 0.081, -0.016],
    [1.4, 0.163, 0.1, 0.084, -0.012],
    [1.34, 0.157, 0.122, 0.087, -0.006],
    [1.27, 0.148, 0.118, 0.084, -0.002],
    [1.2, 0.136, 0.097, 0.08, 0],
    [1.13, 0.127, 0.09, 0.078, 0],
    [1.06, 0.144, 0.094, 0.086, 0],
    [0.99, 0.165, 0.098, 0.103, 0],
    [0.935, 0.174, 0.096, 0.112, 0],
    [0.885, 0.16, 0.08, 0.106, 0],
    [0.845, 0.104, 0.056, 0.078, 0]
  ]
};

function torsoSkin(y) {
  if (y > 1.6) return [BONE.CHEST, BONE.HEAD, 1];
  if (y > 1.56) return [BONE.CHEST, BONE.HEAD, 0.65];
  if (y > 1.52) return [BONE.CHEST, BONE.HEAD, 0.2];
  if (y > 1.15) return [BONE.CHEST, BONE.CHEST, 0];
  if (y > 1.1) return [BONE.PELVIS, BONE.CHEST, 0.5];
  if (y > 1.03) return [BONE.PELVIS, BONE.CHEST, 0.15];
  return [BONE.PELVIS, BONE.PELVIS, 0];
}

// [y, rx, rzFront, rzBack, centreZ, keepInFarLod] around each leg's axis (x = +-HIP_X)
const LEG = {
  m: [
    [0.975, 0.054, 0.054, 0.054, 0, 1],
    [0.925, 0.062, 0.072, 0.075, 0, 0],
    [0.865, 0.083, 0.088, 0.091, 0.003, 1],
    [0.77, 0.078, 0.083, 0.083, 0.006, 0],
    [0.67, 0.071, 0.075, 0.073, 0.008, 1],
    [0.59, 0.064, 0.067, 0.064, 0.008, 0],
    [0.535, 0.058, 0.062, 0.058, 0.008, 1],
    [0.5, 0.056, 0.061, 0.056, 0.008, 1],
    [0.465, 0.054, 0.058, 0.056, 0.004, 1],
    [0.415, 0.054, 0.056, 0.06, 0, 0],
    [0.335, 0.053, 0.054, 0.061, -0.004, 1],
    [0.245, 0.051, 0.052, 0.054, -0.003, 0],
    [0.17, 0.051, 0.053, 0.053, 0, 1],
    [0.13, 0.052, 0.055, 0.053, 0.004, 0],
    [0.1, 0.044, 0.046, 0.044, 0.004, 1]
  ],
  f: [
    [0.975, 0.056, 0.056, 0.056, 0],
    [0.925, 0.066, 0.074, 0.08, 0],
    [0.865, 0.087, 0.087, 0.094, 0.003],
    [0.77, 0.078, 0.079, 0.08, 0.006],
    [0.67, 0.067, 0.069, 0.067, 0.008],
    [0.59, 0.057, 0.059, 0.057, 0.008],
    [0.535, 0.051, 0.055, 0.051, 0.008],
    [0.5, 0.049, 0.053, 0.049, 0.008],
    [0.465, 0.047, 0.051, 0.049, 0.004],
    [0.415, 0.047, 0.049, 0.054, 0],
    [0.335, 0.046, 0.047, 0.056, -0.004],
    [0.245, 0.04, 0.042, 0.045, -0.003],
    [0.17, 0.035, 0.037, 0.037, 0],
    [0.13, 0.034, 0.036, 0.035, 0.003],
    [0.1, 0.031, 0.033, 0.032, 0.003]
  ]
};

function legSkin(y, k) {
  const thigh = LIMB.thigh[k];
  const shin = LIMB.shin[k];
  const foot = LIMB.foot[k];
  // the hip bends over 0.75-0.95 m, below the jacket's hem, so the thigh tops stay inside the pelvis
  if (y > 0.95) return [BONE.PELVIS, thigh, 0.05];
  if (y > 0.9) return [BONE.PELVIS, thigh, 0.3];
  if (y > 0.84) return [BONE.PELVIS, thigh, 0.72];
  if (y > 0.74) return [BONE.PELVIS, thigh, 0.93];
  if (y > 0.55) return [thigh, thigh, 0];
  if (y > 0.52) return [thigh, shin, 0.12];
  if (y > 0.48) return [thigh, shin, 0.5];
  if (y > 0.44) return [thigh, shin, 0.88];
  if (y > 0.15) return [shin, shin, 0];
  if (y > 0.115) return [shin, foot, 0.25];
  return [shin, foot, 0.5];
}

// [distance along the arm from the shoulder, rx, rz, offset towards the body's side, offset forward, keepInFarLod]
const ARM = [
  [-0.022, 0.026, 0.032, -0.024, 0, 1],
  [-0.008, 0.042, 0.05, -0.014, 0, 0],
  [0.012, 0.052, 0.057, -0.006, 0, 1],
  [0.05, 0.055, 0.057, 0.001, 0, 0],
  [0.1, 0.052, 0.052, 0.003, 0, 1],
  [0.16, 0.048, 0.049, 0.001, 0.003, 0],
  [0.23, 0.044, 0.046, 0, 0, 1],
  [0.272, 0.042, 0.043, 0, -0.003, 0],
  [0.3, 0.041, 0.042, 0, -0.005, 1],
  [0.328, 0.042, 0.043, 0, -0.003, 0],
  [0.39, 0.043, 0.042, 0, 0, 1],
  [0.465, 0.038, 0.035, 0, 0, 0],
  [0.525, 0.034, 0.031, 0, 0, 1],
  [0.542, 0.036, 0.033, 0, 0, 1],
  [0.55, 0.028, 0.026, 0, 0, 1]
];
// [distance along the arm, thickness (across), width (front-back), offset forward, keepInFarLod]
const HAND = [
  [0.525, 0.023, 0.026, 0, 1],
  [0.555, 0.021, 0.03, 0.002, 0],
  [0.595, 0.023, 0.04, 0.004, 1],
  [0.64, 0.021, 0.042, 0.004, 0],
  [0.68, 0.017, 0.037, 0.002, 1],
  [0.712, 0.013, 0.028, 0, 0],
  [0.728, 0.008, 0.015, 0, 1]
];
const HAND_TWIST = 0.45; // relaxed hands: palms turned from facing the thighs towards the back

function armSkin(d, k) {
  const ua = LIMB.upperArm[k];
  const fa = LIMB.forearm[k];
  if (d < -0.03) return [BONE.CHEST, ua, 0.32];
  if (d < 0) return [BONE.CHEST, ua, 0.6];
  if (d < 0.06) return [BONE.CHEST, ua, 0.88];
  if (d < 0.26) return [ua, ua, 0];
  if (d < 0.29) return [ua, fa, 0.15];
  if (d < 0.315) return [ua, fa, 0.5];
  if (d < 0.36) return [ua, fa, 0.85];
  return [fa, fa, 0];
}

// [y, rx, rzFront, rzBack, centreZ, keepInFarLod]
const HEAD = {
  m: [
    [1.752, 0.018, 0.018, 0.02, -0.012, 1],
    [1.738, 0.056, 0.058, 0.064, -0.013, 0],
    [1.712, 0.078, 0.082, 0.092, -0.013, 1],
    [1.682, 0.087, 0.09, 0.102, -0.011, 0],
    [1.652, 0.088, 0.093, 0.103, -0.009, 1],
    [1.622, 0.084, 0.094, 0.098, -0.007, 0],
    [1.592, 0.078, 0.095, 0.09, -0.005, 1],
    [1.562, 0.071, 0.091, 0.078, -0.002, 0],
    [1.537, 0.063, 0.085, 0.066, 0.002, 1],
    [1.514, 0.052, 0.074, 0.054, 0.008, 0],
    [1.497, 0.03, 0.048, 0.032, 0.016, 1]
  ],
  f: [
    [1.748, 0.017, 0.017, 0.019, -0.012],
    [1.734, 0.053, 0.055, 0.061, -0.013],
    [1.709, 0.074, 0.078, 0.088, -0.013],
    [1.68, 0.083, 0.086, 0.097, -0.011],
    [1.651, 0.083, 0.089, 0.098, -0.009],
    [1.622, 0.079, 0.09, 0.093, -0.007],
    [1.594, 0.073, 0.09, 0.085, -0.005],
    [1.566, 0.066, 0.086, 0.073, -0.002],
    [1.543, 0.058, 0.08, 0.061, 0.002],
    [1.522, 0.046, 0.068, 0.049, 0.008],
    [1.507, 0.026, 0.042, 0.028, 0.014]
  ]
};

// Nose, brow, cheekbones, chin & ears pushed out of the head's rings
function headBump(y) {
  const front = Math.PI / 2;
  return (a) => {
    let b = 0;
    if (Math.abs(y - 1.592) < 0.02) b += 0.017 * lobe(a, front, 0.16); // nose tip
    if (Math.abs(y - 1.622) < 0.02) b += 0.007 * lobe(a, front, 0.14); // bridge
    if (Math.abs(y - 1.652) < 0.02) b += 0.004 * lobe(a, front, 0.6); // brow ridge
    if (Math.abs(y - 1.562) < 0.02) b += 0.004 * lobe(a, front, 0.2) + 0.004 * (lobe(a, front - 0.75, 0.3) + lobe(a, front + 0.75, 0.3));
    if (Math.abs(y - 1.514) < 0.012) b += 0.006 * lobe(a, front, 0.35); // chin
    if (y < 1.64 && y > 1.575) b += 0.011 * (lobe(a, -0.12, 0.22) + lobe(a, Math.PI + 0.12, 0.22)); // ears
    return b;
  };
}

// Head profile at any height (for the hair shell)
function headAt(table, y) {
  if (y >= table[0][0]) return table[0];
  for (let i = 0; i < table.length - 1; i++) {
    const a = table[i];
    const b = table[i + 1];
    if (y <= a[0] && y >= b[0]) {
      const t = (a[0] - y) / (a[0] - b[0]);
      return a.map((v, k) => v + (b[k] - v) * t);
    }
  }
  return table[table.length - 1];
}

const hairlineY = (a) => 1.62 + 0.055 * Math.sin(a) - 0.005 * Math.cos(2 * a);

// Hair shell over the scalp, from the crown to the hairline, `t` thick (thinning to a soft edge at the hairline)
function hairShellRing(table, f, t, n) {
  const crown = table[0][0];
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const y = crown + (hairlineY(a) - crown) * f;
    const [, rx, rzF, rzB, cz] = headAt(table, y);
    const p = new THREE.Vector3(Math.cos(a) * rx, y, cz + Math.sin(a) * (Math.sin(a) >= 0 ? rzF : rzB));
    const k = t * (1 - 0.75 * f * f);
    const c = new THREE.Vector3(0, 1.635, -0.012);
    out.push(p.sub(c).multiplyScalar(1 + k / Math.max(0.05, p.length())).add(c));
  }
  return out;
}

// Long hair falling behind the shoulders: [y, rx, rzFront, rzBack, centreZ]
const LONG_HAIR = [
  [1.635, 0.094, 0.045, 0.108, -0.01],
  [1.59, 0.098, 0.034, 0.107, -0.015],
  [1.55, 0.097, 0.03, 0.101, -0.022],
  [1.5, 0.093, 0.028, 0.09, -0.036],
  [1.45, 0.096, 0.028, 0.08, -0.05],
  [1.4, 0.091, 0.026, 0.07, -0.06],
  [1.36, 0.066, 0.02, 0.052, -0.068]
];

// [z from the ankle, half width, top, sole, keepInFarLod] (relative to the ankle joint)
const SHOE = [
  [-0.088, 0.02, -0.02, -0.066, 1],
  [-0.078, 0.034, 0.016, -0.08, 0],
  [-0.05, 0.042, 0.036, -0.08, 1],
  [-0.01, 0.045, 0.032, -0.08, 0],
  [0.04, 0.048, 0.006, -0.08, 1],
  [0.09, 0.05, -0.022, -0.08, 0],
  [0.13, 0.051, -0.035, -0.08, 1],
  [0.165, 0.048, -0.044, -0.08, 0],
  [0.192, 0.039, -0.05, -0.079, 1],
  [0.208, 0.022, -0.056, -0.075, 1]
];

function shoeRing(cx, z, hw, top, sole, n) {
  const out = [];
  const mid = sole + (top - sole) * 0.38;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const x = Math.sign(c) * Math.abs(c) ** 0.6 * hw;
    const y = s >= 0 ? mid + (top - mid) * s ** 0.85 : mid - (mid - sole) * Math.abs(s) ** 0.35;
    out.push(new THREE.Vector3(cx + x, ANKLE_H + y, z));
  }
  return out;
}

function shoeSkin(z, k) {
  const foot = LIMB.foot[k];
  const toe = LIMB.toe[k];
  if (z < 0.07) return [foot, foot, 0];
  if (z < 0.11) return [foot, toe, 0.12];
  if (z < 0.15) return [foot, toe, 0.55];
  return [toe, toe, 0];
}

const _geometryCache = new Map();

/**
 * The skinned person: detail 1 near (~2000 vertices), 0 far (~600 vertices). Attributes: position & normal (male bind
 * pose), skin (two bones & the weight of the second, part id), extra (girth direction, u along the loft) and the
 * femaleDelta & hairDelta morph targets.
 */
function buildPersonGeometry(detail = 1) {
  if (_geometryCache.has(detail)) return _geometryCache.get(detail);
  const hi = detail > 0;
  const keep = (row, flagIndex) => hi || row[flagIndex] === 1;
  const B = new BodyBuilder();
  const nTorso = hi ? 16 : 8;
  const nLeg = hi ? 12 : 6;
  const nArm = hi ? 10 : 6;
  const nHand = hi ? 8 : 4;
  const nHead = hi ? 20 : 8;
  const nShoe = hi ? 12 : 6;

  // Torso & neck: a soft-cornered chest (superellipse), with a hint of bust on the female target
  const bust = (a) => 0.011 * (lobe(a, Math.PI / 2 - 0.5, 0.38) + lobe(a, Math.PI / 2 + 0.5, 0.38));
  const torsoRows = [];
  TORSO.m.forEach((m, i) => {
    if (!keep(m, 5)) return;
    const f = TORSO.f[i];
    const ex = m[0] > 1.5 ? 2 : m[0] > 1.0 ? 2.35 : 2.15;
    const fBump = m[0] < 1.37 && m[0] > 1.25 ? bust : null;
    torsoRows.push({
      pts: ringY(m[0], m[1] * torsoWidth(m[0]), m[2], m[3], m[4], nTorso, ex),
      ptsF: ringY(f[0], f[1] * torsoWidth(f[0]), f[2], f[3], f[4], nTorso, ex, fBump),
      skin: torsoSkin(m[0]),
      axis: new THREE.Vector3(0, m[0], m[4])
    });
  });
  B.loft(torsoRows, PART.BODY, { capEnd: true, flattenBelow: 0.95 });

  // Trouser legs
  SIDES.forEach((side, k) => {
    const rows = [];
    LEG.m.forEach((m, i) => {
      if (!keep(m, 5)) return;
      const f = LEG.f[i];
      const cx = side * HIP_X;
      const g = LIMB_GIRTH.leg;
      rows.push({
        pts: ringY(m[0], m[1] * g, m[2] * g, m[3] * g, m[4], nLeg, 2, null, cx),
        ptsF: ringY(f[0], f[1] * g, f[2] * g, f[3] * g, f[4], nLeg, 2, null, cx),
        skin: legSkin(m[0], k),
        axis: new THREE.Vector3(cx, m[0], m[4])
      });
    });
    B.loft(rows, PART.LEG, { capStart: true, capEnd: true });
  });

  // Sleeves & hands, along each arm's bind direction (female arms: slimmer & from narrower shoulders)
  SIDES.forEach((side, k) => {
    const dir = new THREE.Vector3(side * Math.sin(ARM_BIND_ABDUCTION), -Math.cos(ARM_BIND_ABDUCTION), 0);
    const shM = new THREE.Vector3(...shoulderJoint(false));
    const shF = new THREE.Vector3(...shoulderJoint(true));
    shM.x *= side;
    shF.x *= side;
    const at = (sh, d, ox, oz) => sh.clone().addScaledVector(dir, d).add(new THREE.Vector3(side * ox, 0, oz));
    const sleeve = [];
    for (const r of ARM) {
      if (!keep(r, 5)) continue;
      const [d, rx, rz, ox, oz] = r;
      const c = at(shM, d, ox, oz);
      sleeve.push({
        pts: limbRing(c, dir, rx * LIMB_GIRTH.arm, rz * LIMB_GIRTH.arm, nArm),
        ptsF: limbRing(at(shF, d, ox * 0.9, oz), dir, rx * 0.95, rz * 0.95, nArm),
        skin: armSkin(d, k),
        axis: c
      });
    }
    B.loft(sleeve, PART.ARM, { capStart: true, capEnd: true });

    const hand = [];
    const twist = -side * HAND_TWIST;
    for (const r of HAND) {
      if (!keep(r, 4)) continue;
      const [d0, rx0, rz0, oz] = r;
      const d = HAND[0][0] + (d0 - HAND[0][0]) * 1.14;
      const rx = rx0 * LIMB_GIRTH.hand;
      const rz = rz0 * LIMB_GIRTH.hand;
      hand.push({
        pts: limbRing(at(shM, d, 0, oz), dir, rx, rz, nHand, 2, twist),
        ptsF: limbRing(at(shF, d * 0.985, 0, oz), dir, rx * 0.88, rz * 0.88, nHand, 2, twist),
        skin: [LIMB.forearm[k], LIMB.forearm[k], 0],
        axis: null
      });
    }
    B.loft(hand, PART.HAND, { capStart: true, capEnd: true });

    if (hi) {
      // Thumb, along the front edge of the (turned) palm
      const thumb = [
        [0.565, 0.026, 0.011],
        [0.605, 0.038, 0.0105],
        [0.64, 0.044, 0.008]
      ].map(([d, oz, r]) => {
        const off = new THREE.Vector3(side * -0.006, 0, oz).applyAxisAngle(_yAxis, twist);
        return {
          pts: limbRing(shM.clone().addScaledVector(dir, d).add(off), dir, r, r, 6),
          ptsF: limbRing(shF.clone().addScaledVector(dir, d * 0.985).addScaledVector(off, 0.9), dir, r * 0.88, r * 0.88, 6),
          skin: [LIMB.forearm[k], LIMB.forearm[k], 0],
          axis: null
        };
      });
      B.loft(thumb, PART.HAND, { capStart: true, capEnd: true });
    }
  });

  // Head (nose, brow, cheekbones, chin & ears sculpted into the rings)
  const headRows = [];
  HEAD.m.forEach((m, i) => {
    if (!keep(m, 5)) return;
    const f = HEAD.f[i];
    headRows.push({
      pts: ringY(m[0], m[1], m[2], m[3], m[4], nHead, 2, hi ? headBump(m[0]) : null),
      ptsF: ringY(f[0], f[1], f[2], f[3], f[4], nHead, 2, hi ? headBump(m[0]) : null),
      skin: [BONE.HEAD, BONE.HEAD, 0],
      axis: null
    });
  });
  B.loft(headRows, PART.HEAD, { capStart: true, capEnd: true, shape: headShape });

  // Hair shell (volume morph) & long hair (length morph, folded away inside the head when short)
  const shell = (hi ? [0.04, 0.22, 0.45, 0.68, 0.86, 1] : [0.04, 0.45, 1]).map((f) => ({
    pts: hairShellRing(HEAD.m, f, 0.006, nHead),
    ptsF: hairShellRing(HEAD.f, f, 0.006, nHead),
    ptsH: hairShellRing(HEAD.m, f, 0.022, nHead),
    skin: [BONE.HEAD, BONE.HEAD, 0],
    axis: null
  }));
  B.loft(shell, PART.HAIR, { capStart: true, shape: headShape });

  // A cap: its crown over the hair and a brim out in front, folded away on those who wear none (skinPerson)
  const crown = (hi ? [0.02, 0.22, 0.4, 0.52] : [0.02, 0.52]).map((f) => ({
    pts: hairShellRing(HEAD.m, f, 0.03, nHead),
    ptsF: hairShellRing(HEAD.f, f, 0.03, nHead),
    skin: [BONE.HEAD, BONE.HEAD, 0],
    axis: null
  }));
  B.loft(crown, PART.CAP, { capStart: true, shape: headShape });
  const brim = [[1.689, 0.096, 0.168], [1.676, 0.09, 0.158]].map(([y, rx, rz]) => ({
    pts: ringY(y, rx, rz, 0.07, -0.012, nHead),
    skin: [BONE.HEAD, BONE.HEAD, 0],
    axis: null
  }));
  B.loft(brim, PART.CAP, { capStart: true, capEnd: true, shape: headShape });

  // A backpack, likewise
  const pack = [[1.45, 0.07, 0.05], [1.4, 0.125, 0.115], [1.24, 0.135, 0.13], [1.12, 0.12, 0.11], [1.08, 0.07, 0.05]]
    .map(([y, rx, depth]) => ({
      pts: ringY(y, rx, 0.02, depth, -0.085, hi ? 12 : 6, 3),
      skin: [BONE.CHEST, BONE.CHEST, 0],
      axis: null
    }));
  B.loft(pack, PART.PACK, { capStart: true, capEnd: true });
  const nLong = hi ? 14 : 6;
  const longRows = (hi ? LONG_HAIR : LONG_HAIR.filter((r, i) => i % 2 === 0)).map(([y, rx, rzF, rzB, cz]) => ({
    pts: ringY(1.64, 0.02, 0.02, 0.02, -0.03, nLong),
    ptsL: ringY(y, rx, rzF, rzB, cz, nLong, 2.2),
    skin: y > 1.56 ? [BONE.HEAD, BONE.HEAD, 0] : y > 1.47 ? [BONE.HEAD, BONE.CHEST, 0.4] : [BONE.HEAD, BONE.CHEST, 0.8],
    axis: null
  }));
  B.loft(longRows, PART.LONG_HAIR, { capEnd: true, shape: headShape });

  // Shoes, heel to toe (the toes bend at the ball of the foot)
  SIDES.forEach((side, k) => {
    const rows = SHOE.filter((r) => keep(r, 4)).map(([z, hw, top, sole]) => ({
      pts: shoeRing(side * HIP_X, z, hw, top, sole, nShoe),
      ptsF: shoeRing(side * HIP_X, z * 0.93, hw * 0.88, top * 0.92, sole, nShoe),
      skin: shoeSkin(z, k),
      axis: null
    }));
    // Chunky shoes, grown about the sole so the feet still stand on the ground
    const cx = side * HIP_X;
    const chunky = (v) => v.set(cx + (v.x - cx) * 1.22, v.y * 1.18, v.z * 1.1);
    B.loft(rows, PART.SHOE, { capStart: true, capEnd: true, shape: chunky });
  });

  const geo = B.build();
  _geometryCache.set(detail, geo);
  return geo;
}

// ============================================================================
// 3. TSL MATERIAL: GPU SKINNING + PROCEDURAL CLOTHES
// ============================================================================
const COAT_COLORS = [0x2563d9, 0xc8394e, 0x1f8f82, 0xe8863a, 0x5b3fa8, 0x23414f, 0xd9ad3a, 0x262833];
const COAT_COLORS_F = [0xd93a6a, 0x2f7ae5, 0x7a35d6, 0x22ad9f, 0xf08c14, 0xe8e0d0, 0x2b2d48, 0x74a84e];
const ACCENT_COLORS = [0xfff1d0, 0xffbe0b, 0x191a22, 0xff5d5d, 0x3fd0a5, 0x4d9de0];
const SHIRT_COLORS = [0xf2f0ea, 0xbcd0f0, 0xf6dfae, 0x9fd8cf];
const LEG_COLORS = [0x1f2430, 0x2f5d8c, 0x6b5436, 0xa8956d, 0x3d4a32];
const LEG_COLORS_F = [0x1c1c24, 0x3a6ea8, 0x54453c, 0xd8cfbd, 0x6e2c3c];
const SKIN_COLORS = [0xe0a27a, 0xb97a53, 0x96603c, 0x70422a, 0xefbd96];
const HAIR_COLORS = [0x1a1512, 0x46301c, 0xd9a648, 0xb8432c, 0x2a2624, 0xa86b35, 0x3c5fa8];
// Who wears what, as a share of the crowd
const CAP_SHARE = 0.3;
const PACK_SHARE = 0.24;
const OUTLINE = { width: 0.011, color: 0x0a0c14 };

// -1 left of the middle, +1 right of it
const sign2 = (x) => step(0.0, x).mul(2.0).sub(1.0);

// Branchless TSL palette selector from an array of hex colors and a [0..1) hash value
function pickColorFromPalette(hexArray, tNode) {
  const n = hexArray.length;
  const scaled = tNode.mul(n);
  let acc = color(hexArray[0]);
  for (let i = 1; i < n; i++) {
    acc = mix(acc, color(hexArray[i]), step(float(i), scaled));
  }
  return acc;
}

// v rotated by unit quaternion q
const qrot = (q, v) => v.add(cross(q.xyz, cross(q.xyz, v).add(v.mul(q.w))).mul(2.0));

// Per-person hash in [0, 1)
const personLane = (info, salt) => fract(sin(info.x.add(salt).mul(12.9898)).mul(43758.5453));

/**
 * The vertex stage both materials share: morphs the bind pose (girth, female, hair), folds away the cap and backpack
 * of those without one, and skins with two bones. `inflate` pushes the surface out along its normal (the outline).
 */
function skinPerson(pose, inflate = 0) {
  const base = int(instanceIndex).mul(STRIDE);
  const info = pose.element(base.add(INFO)); // seed, female, girth, hair
  const worn = pose.element(base.add(INFO + 1)).w;
  return Fn(() => {
    const skin = attribute('skin', 'vec4');
    const extra = attribute('extra', 'vec3');
    const isCap = step(abs(skin.w.sub(PART.CAP)), 0.25);
    const isPack = step(abs(skin.w.sub(PART.PACK)), 0.25);
    // An outfit brings its own hat and bag (cosmetics/wardrobe.js)
    const hasCap = step(personLane(info, 53.0), CAP_SHARE).mul(float(1.0).sub(worn));
    const hasPack = step(personLane(info, 67.0), PACK_SHARE).mul(float(1.0).sub(worn));
    const shown = float(1.0).sub(isCap.mul(float(1.0).sub(hasCap))).sub(isPack.mul(float(1.0).sub(hasPack)));
    // hair volume on the shell (part 6, flattened under a cap), hair length on the long hair (part 7)
    const hairAmount = mix(
      clamp(info.w.mul(2.0), 0.0, 1.0).mul(float(1.0).sub(hasCap)),
      clamp(info.w.mul(2.0).sub(1.0), 0.0, 1.0),
      step(PART.LONG_HAIR - 0.5, skin.w)
    );
    const n = attribute('normal', 'vec3');
    const morphed = attribute('position', 'vec3')
      .add(vec3(extra.x, 0.0, extra.y).mul(info.z.sub(1.0)))
      .add(attribute('femaleDelta', 'vec3').mul(info.y))
      .add(attribute('hairDelta', 'vec3').mul(hairAmount))
      .add(n.mul(inflate));
    const p = mix(vec3(0.0, 1.2, 0.0), morphed, shown);
    const w = skin.z;
    const ia = base.add(int(skin.x).mul(2));
    const ib = base.add(int(skin.y).mul(2));
    const qa = pose.element(ia);
    const ta = pose.element(ia.add(1));
    const qb = pose.element(ib);
    const tb = pose.element(ib.add(1));
    normalLocal.assign(normalize(mix(qrot(qa, n), qrot(qb, n), w)));
    return mix(qrot(qa, p).mul(ta.w).add(ta.xyz), qrot(qb, p).mul(tb.w).add(tb.xyz), w);
  })();
}

/** A dark line around a person, so they read against the city: their back faces, pushed out. */
function createOutlineMaterial(pose) {
  const mat = new THREE.MeshBasicNodeMaterial({ color: OUTLINE.color, side: THREE.BackSide });
  mat.positionNode = skinPerson(pose, OUTLINE.width);
  return mat;
}

// A little of the colour lit from within, so nobody turns into a silhouette in shade, and sky light on the edges
function dressLight(mat, albedo) {
  const rim = pow(clamp(float(1.0).sub(abs(dot(normalView, positionViewDirection))), 0.0, 1.0), 3.0);
  mat.emissiveNode = albedo.mul(0.07).add(albedo.add(0.1).mul(color(0x8fb4ff)).mul(rim).mul(0.55));
}

/**
 * Material for one crowd mesh. `pose` is its storage buffer (STRIDE vec4s per instance). The vertex stage morphs the
 * bind pose (girth, female, hair), skins it with two bones and resolves per-instance palette colours & style flags;
 * the near LOD (`detail = 1`) adds fine procedural facial/jacket/shoe detail per body part in the fragment stage,
 * while the far LOD (`detail = 0`) shades its part colours directly in the vertex stage.
 */
function createPersonMaterial(pose, detail = 1) {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0 });
  const base = int(instanceIndex).mul(STRIDE);
  const info = pose.element(base.add(INFO)); // seed, female, girth, hair
  const wearCoat = pose.element(base.add(INFO + 1));
  const wearLegs = pose.element(base.add(INFO + 2));
  const wearShirt = pose.element(base.add(INFO + 3));
  const dressed = (own, outfit) => mix(own, outfit.xyz, wearCoat.w);

  mat.positionNode = skinPerson(pose);

  const skinAttr = attribute('skin', 'vec4');
  const posAttr = attribute('position', 'vec3');
  const extraAttr = attribute('extra', 'vec3');
  const partId = skinAttr.w;
  const isPart = (id) => step(abs(partId.sub(id)), 0.25);
  const isLeg = isPart(PART.LEG);
  const isShoe = isPart(PART.SHOE);
  const isArm = isPart(PART.ARM);
  const isHand = isPart(PART.HAND);
  const isHead = isPart(PART.HEAD);
  const isCap = isPart(PART.CAP);
  const isPack = isPart(PART.PACK);
  const isHairPart = max(isPart(PART.HAIR), isPart(PART.LONG_HAIR));

  const female = info.y;
  const lane = (salt) => personLane(info, salt);
  const accentCol = vertexStage(dressed(pickColorFromPalette(ACCENT_COLORS, lane(97.0)), wearShirt)).toVar();
  const style = vertexStage(lane(13.0)).toVar();
  // A position in the head's own unscaled space, where its features are painted
  const headSpace = (q) => q.sub(vec3(...HEAD_PIVOT)).div(HEAD_SCALE).add(vec3(...HEAD_PIVOT));
  const skinCol = vertexStage(pickColorFromPalette(SKIN_COLORS, lane(17.0))).toVar();
  const hairCol = vertexStage(pickColorFromPalette(HAIR_COLORS, lane(3.0))).toVar();
  const coatCol = vertexStage(
    dressed(mix(pickColorFromPalette(COAT_COLORS, lane(29.0)), pickColorFromPalette(COAT_COLORS_F, lane(29.0)), female), wearCoat)
  ).toVar();
  const shirtCol = vertexStage(dressed(pickColorFromPalette(SHIRT_COLORS, lane(71.0)), wearShirt)).toVar();
  const legsCol = vertexStage(
    dressed(mix(pickColorFromPalette(LEG_COLORS, lane(47.0)), pickColorFromPalette(LEG_COLORS_F, lane(47.0)), female), wearLegs)
  ).toVar();
  const bald = vertexStage(step(lane(41.0), 0.08).mul(float(1.0).sub(female))).toVar();
  const tailored = vertexStage(step(0.42, lane(89.0))).toVar();
  const hemY = vertexStage(mix(mix(0.955, 0.88, female), 1.0, lane(61.0))).toVar();
  const sneaker = vertexStage(step(0.4, lane(5.0))).toVar();
  const upperCol = vertexStage(
    mix(
      mix(color(0x201e1c), color(0x4a3524), lane(23.0)),
      mix(color(0x252b32), color(0xc8c3b8), step(0.55, lane(31.0))),
      sneaker
    )
  ).toVar();
  const soleCol = vertexStage(mix(color(0x191816), color(0xd5d1c8), sneaker)).toVar();
  const cuffCol = vertexStage(mix(coatCol.mul(0.72), shirtCol, tailored)).toVar();
  const roughnessVal = vertexStage(
    mix(
      mix(mix(float(0.86), float(0.55), max(isHand, isHead)), float(0.74), isHairPart),
      float(0.38),
      isShoe.mul(float(1.0).sub(sneaker))
    )
  );

  if (!detail) {
    const vFarSurface = varying(
      vertexStage(
        Fn(() => {
          const q = posAttr;
          const h = headSpace(q);
          const hd = normalize(vec2(h.x, h.z.add(0.01)));
          const hairline = hd.y.mul(0.055).add(1.62).sub(hd.x.mul(hd.x).sub(hd.y.mul(hd.y)).mul(0.005)).add(bald.mul(0.3));
          const headCol = mix(skinCol, hairCol, smoothstep(hairline.sub(0.015), hairline.add(0.015), h.y));
          const hairPartCol = mix(hairCol.mul(0.97), skinCol, bald.mul(step(h.y, 1.755)));
          const opening = q.y.sub(1.33).mul(0.42);
          const shirtV = smoothstep(1.33, 1.36, q.y)
            .mul(step(abs(q.x), opening.add(0.01)))
            .mul(smoothstep(0.035, 0.075, q.z))
            .mul(tailored);
          const neckLine = mix(1.5, 1.49, tailored);
          const torsoCol = mix(mix(legsCol, mix(coatCol, shirtCol, shirtV), step(hemY, q.y)), skinCol, step(neckLine, q.y));
          const sleeveCol = mix(coatCol, cuffCol, smoothstep(0.92, 0.96, extraAttr.z));
          const shoeCol = mix(upperCol, soleCol, step(q.y, 0.022));
          const farCol = mix(
            mix(
              mix(mix(mix(mix(torsoCol, legsCol, isLeg), shoeCol, isShoe), sleeveCol, isArm), skinCol, isHand),
              headCol,
              isHead
            ),
            hairPartCol,
            isHairPart
          );
          return vec4(mix(mix(farCol, accentCol, isCap), accentCol.mul(0.8), isPack), roughnessVal);
        })()
      ),
      'vPersonFarSurface'
    );
    mat.colorNode = vFarSurface.xyz;
    mat.roughnessNode = vFarSurface.w;
    dressLight(mat, vFarSurface.xyz);
    return mat;
  }

  // Every lofted sub-mesh has a constant `partId` across its triangles, so each triangle only needs the colours &
  // style flags of its own body part.
  const vPartA = varying(
    vertexStage(
      vec4(
        mix(mix(mix(mix(coatCol, legsCol, isLeg), upperCol, isShoe), skinCol, max(isHand, isHead)), hairCol, isHairPart),
        mix(mix(tailored, sneaker, isShoe), bald, max(isHead, isHairPart))
      )
    ),
    'vPersonPartA'
  );
  const vPartB = varying(
    vertexStage(
      vec4(mix(mix(mix(mix(shirtCol, soleCol, isShoe), cuffCol, isArm), hairCol, isHead), skinCol, isHairPart), hemY)
    ),
    'vPersonPartB'
  );
  const vPartC = varying(vertexStage(vec4(mix(legsCol, skinCol, step(1.18, posAttr.y)), partId)), 'vPersonPartC');
  const vPartD = varying(vertexStage(vec4(accentCol, style)), 'vPersonPartD');
  const vLocal = varying(
    vertexStage(vec4(mix(posAttr.x, extraAttr.z, isArm), posAttr.y, posAttr.z, roughnessVal)),
    'vPersonLocal'
  );

  const albedo = Fn(() => {
    const pId = vPartC.w;
    const colA = vPartA.xyz;
    const colB = vPartB.xyz;
    const param0 = vPartA.w;
    const q = vLocal.xyz;
    const outCol = vec3(colA).toVar();

    If(pId.lessThan(0.5), () => {
      // Torso: collar & neck, tailored jacket (lapels, shirt V) or casual coat (zip, collar band), hem, trousers below
      const isTailored = param0;
      const coatHemY = vPartB.w;
      const chestFront = smoothstep(0.035, 0.075, q.z);
      const opening = q.y.sub(1.33).mul(0.42);
      const shirtV = smoothstep(1.33, 1.35, q.y)
        .mul(smoothstep(0.004, 0.0, abs(q.x).sub(opening)))
        .mul(chestFront)
        .mul(isTailored);
      const lapel = smoothstep(0.024, 0.009, abs(abs(q.x).sub(opening)))
        .mul(smoothstep(1.32, 1.37, q.y))
        .mul(chestFront)
        .mul(isTailored)
        .mul(float(1.0).sub(shirtV));
      const zip = smoothstep(0.006, 0.0025, abs(q.x)).mul(chestFront).mul(float(1.0).sub(isTailored));
      const collarBand = smoothstep(1.455, 1.48, q.y).mul(float(1.0).sub(isTailored));
      const neckLine = mix(1.5, 1.49, isTailored);
      const neck = smoothstep(neckLine.sub(0.004), neckLine.add(0.004), q.y);
      const hem = smoothstep(coatHemY.sub(0.004), coatHemY.add(0.004), q.y);
      const hemShade = smoothstep(coatHemY.add(0.035), coatHemY, q.y).mul(0.12);
      const jacketCol = mix(
        colA.mul(float(1.0).sub(lapel.mul(0.25)).sub(zip.mul(0.4)).sub(collarBand.mul(0.15)).sub(hemShade)),
        colB,
        shirtV
      );
      // Casual coats are two-tone: a yoke over the shoulders or a band across the chest; everybody has a belt line
      const casual = float(1.0).sub(isTailored);
      const yoke = step(1.385, q.y).mul(step(vPartD.w, 0.4));
      const band = smoothstep(0.034, 0.028, abs(q.y.sub(1.265))).mul(step(0.4, vPartD.w)).mul(step(vPartD.w, 0.75));
      const toned = mix(jacketCol, vPartD.xyz, max(yoke, band).mul(casual));
      const belt = smoothstep(0.022, 0.016, abs(q.y.sub(coatHemY.sub(0.02))));
      outCol.assign(mix(mix(mix(vPartC.xyz, toned, hem), color(0x1a1512), belt), vPartC.xyz, neck));
    })
      .ElseIf(pId.lessThan(1.5), () => {
        // Trousers: subtle front crease
        const crease = smoothstep(0.004, 0.0, abs(abs(q.x).sub(HIP_X))).mul(step(0.0, q.z)).mul(0.08);
        outCol.assign(colA.mul(float(1.0).sub(crease)));
      })
      .ElseIf(pId.lessThan(2.5), () => {
        // Shoes: sneakers or leather, soles, laces over the instep
        const isSneaker = param0;
        const sole = smoothstep(0.024, 0.016, q.y);
        const laces = smoothstep(0.6, 0.75, fract(q.z.mul(80.0)))
          .mul(step(abs(abs(q.x).sub(HIP_X)), 0.016))
          .mul(step(0.0, q.z))
          .mul(step(q.z, 0.09))
          .mul(step(0.075, q.y))
          .mul(isSneaker);
        outCol.assign(mix(mix(colA, colB, sole), color(0xb8b4aa), laces.mul(0.6)));
      })
      .ElseIf(pId.lessThan(3.5), () => {
        // Sleeves: cuffs (shirt cuff under a tailored jacket; q.x carries `along`)
        outCol.assign(mix(colA, colB, smoothstep(0.93, 0.96, q.x)));
      })
      .ElseIf(pId.greaterThan(8.5), () => {
        // Backpack, with a darker flap
        outCol.assign(mix(vPartD.xyz.mul(0.8), vPartD.xyz.mul(0.45), smoothstep(1.3, 1.31, q.y)));
      })
      .ElseIf(pId.greaterThan(7.5), () => {
        outCol.assign(vPartD.xyz);
      })
      .ElseIf(pId.greaterThan(5.5), () => {
        // Hair & long hair: subtle strand variation or bald scalp
        const h = headSpace(q);
        const hairStrands = colA.mul(sin(h.x.mul(170.0).add(h.z.mul(130.0))).mul(0.08).add(1.0));
        outCol.assign(mix(hairStrands, colB, param0.mul(step(h.y, 1.755))));
      })
      .ElseIf(pId.greaterThan(4.5), () => {
        // Head: skin, hairline (none for the bald), large eyes with a catch light, brows, a smile and warm cheeks
        const isBald = param0;
        const h = headSpace(q);
        const hd = normalize(vec2(h.x, h.z.add(0.01)));
        const hairline = hd.y.mul(0.055).add(1.625).sub(hd.x.mul(hd.x).sub(hd.y.mul(hd.y)).mul(0.005)).add(isBald.mul(0.3));
        const hairMask = smoothstep(hairline.sub(0.003), hairline.add(0.003), h.y);
        const front = smoothstep(0.055, 0.07, h.z);
        const ax = abs(h.x);
        const oval = (cx, cy, rx, ry) => smoothstep(1.0, 0.82, length(vec2(ax.sub(cx).div(rx), h.y.sub(cy).div(ry))));
        const white = oval(0.032, 1.624, 0.0165, 0.0115);
        const iris = oval(0.0305, 1.6235, 0.0085, 0.0095);
        const glint = smoothstep(0.0032, 0.0018, length(vec2(h.x.sub(sign2(h.x).mul(0.0305)).sub(0.003), h.y.sub(1.627))));
        const brows = smoothstep(0.022, 0.016, abs(ax.sub(0.034)))
          .mul(smoothstep(0.0052, 0.0028, abs(h.y.sub(1.6445).sub(ax.sub(0.034).mul(0.12)))));
        const smile = smoothstep(0.025, 0.018, ax).mul(smoothstep(0.0045, 0.002, abs(h.y.sub(1.554).sub(h.x.mul(h.x).mul(9.0)))));
        const cheeks = oval(0.05, 1.588, 0.02, 0.013).mul(0.22);
        const skinTone = mix(colA, colA.mul(color(0xff9d90)), cheeks.mul(front));
        const lined = mix(mix(skinTone, color(0x6e2f2a), smile.mul(front)), colB.mul(0.55), brows.mul(front));
        const eyed = mix(mix(lined, color(0xf7f5ef), white.mul(front)), color(0x1d1410), iris.mul(front));
        outCol.assign(mix(mix(eyed, color(0xffffff), glint.mul(front)), colB, hairMask));
      });
    return outCol;
  })();

  mat.colorNode = albedo;
  mat.roughnessNode = vLocal.w;
  dressLight(mat, albedo);

  return mat;
}

// ============================================================================
// 4. CROWD: ONE INSTANCED, SKINNED DRAW PER LEVEL OF DETAIL
// ============================================================================
class PersonCrowd {
  /**
   * @param {number} maxCount - most people drawn at once
   * @param {{ farDistance?: number, castShadow?: boolean, outline?: boolean }} options - beyond farDistance (m) people
   *   use the far LOD; `outline` draws a dark line round the near ones (one draw more, for the few who matter)
   */
  constructor(maxCount, { farDistance = 34, castShadow = true, outline = false } = {}) {
    this.farDistance = farDistance;
    this.updates = 0;
    const levels = Number.isFinite(farDistance) ? [1, 0] : [1];
    this.lods = levels.map((detail) => {
      // As a texture on WebGL 2, which has no storage buffers: without it nobody is drawn on a TV or an older browser
      const pose = attributeArray(maxCount * STRIDE, 'vec4').setPBO(true).toReadOnly();
      const mesh = new THREE.Mesh(buildPersonGeometry(detail), createPersonMaterial(pose, detail));
      mesh.name = detail ? 'PeopleNear' : 'PeopleFar';
      mesh.count = 1; // one (degenerate) person until warm-up finishes, so the pipelines compile up front
      mesh.frustumCulled = false;
      mesh.castShadow = Boolean(castShadow && detail > 0);
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      let line = null;
      if (outline && detail > 0) {
        line = new THREE.Mesh(mesh.geometry, createOutlineMaterial(pose));
        line.name = 'PeopleOutline';
        line.count = 1;
        line.frustumCulled = false;
        line.matrixAutoUpdate = false;
      }
      return { pose, mesh, line, count: 0, max: maxCount, hasZero: true };
    });
    this.meshes = this.lods.flatMap((l) => (l.line ? [l.mesh, l.line] : [l.mesh]));
  }

  begin() {
    for (const l of this.lods) l.count = 0;
  }

  add(rig, distance = 0) {
    const l = this.lods.length > 1 && distance > this.farDistance ? this.lods[1] : this.lods[0];
    if (l.count >= l.max) return;
    l.pose.value.array.set(rig.pose, l.count * STRIDE * 4);
    l.count++;
  }

  end() {
    const hideEmpty = ++this.updates > 2;
    for (const l of this.lods) {
      if (l.count === 0) {
        if (!hideEmpty) {
          if (!l.hasZero) {
            const attr = l.pose.value;
            attr.array.fill(0, 0, STRIDE * 4);
            attr.clearUpdateRanges();
            attr.addUpdateRange(0, STRIDE * 4);
            attr.needsUpdate = true;
            if (attr.pbo) attr.pbo.needsUpdate = true;
            l.hasZero = true;
          }
          l.mesh.count = 1;
          l.mesh.visible = true;
        } else {
          l.mesh.count = 0;
          l.mesh.visible = false;
        }
        syncOutline(l);
        continue;
      }
      l.hasZero = false;
      l.mesh.count = l.count;
      l.mesh.visible = true;
      const attr = l.pose.value;
      attr.clearUpdateRanges();
      attr.addUpdateRange(0, l.count * STRIDE * 4);
      attr.needsUpdate = true;
      if (attr.pbo) attr.pbo.needsUpdate = true;
      syncOutline(l);
    }
  }
}

function syncOutline({ mesh, line }) {
  if (!line) return;
  line.count = mesh.count;
  line.visible = mesh.visible;
}

// ============================================================================
// 5. PERSON RIG: PLANTED FOOTSTEPS, TWO-BONE IK & A GAIT THAT FOLLOWS THE FEET
// ============================================================================
// Reference walk (% of the gait cycle from heel strike): the knee bends ~15-20 degrees taking the weight, straightens
// by mid-stance, bends ~40 degrees while the heel rises before toe-off at ~60% and peaks near 60 degrees early in the
// swing. The pelvis rides highest over the stance foot and lowest just after each heel strike, ~4 cm apart.
const GAIT = {
  dutyWalk: 0.58, // share of the gait cycle each foot spends on the ground (a walk always has a foot down)
  dutyRun: 0.29, // ...running (both feet off the ground in between)...
  dutySprint: 0.19, // ...and sprinting
  minCadence: 0.95, // gait cycles per second stepping on the spot
  startCadence: 0.72,
  turnRate: 3.4, // rad/s standing, turning on the spot...
  walkTurnRate: 7, // ...and walking (the body faces where it goes within a step)
  spread: 0.074, // each foot's distance from the line of travel
  toeOut: 0.09,
  heelStrike: -0.26, // foot pitch at heel strike (toes up) and toe-off (heel up)
  toeOff: 1.0,
  heelRoll: 0.14, // share of the stance spent rolling onto the sole, and when the heel comes up
  heelOff: 0.55,
  landLead: 0.4, // feet land this share of the stance's travel ahead of the hips
  bob: 0.022, // walking pelvis dip after each heel strike at a 0.72 m step (m, for a 1.75 m person)
  maxDrop: 0.12, // planted feet never pull the pelvis lower than this below standing height (the foot slips instead)
  armLag: 0.07, // s the arm swing trails the legs
  // Turning: quicker, shorter steps the sharper the turn; hurried steps when a planted foot is left out of reach;
  // feet stay on their own side of each other; a lean into the turn
  turnQuicken: 0.4,
  turnShorten: 0.45,
  footGap: 0.1, // closest the ankles pass side by side (m)
  maxBank: 0.1
};
// Standing: weight rests on one leg for a while (hips shifted over it and tilted up on its side, the other knee
// loose), then moves to the other or settles on both
const IDLE = { shift: 0.045, roll: 0.055, drop: 0.008, minHold: 3.5, maxHold: 11 };
const HEEL = new THREE.Vector3(0, -ANKLE_H, -0.07); // heel contact, from the ankle
const TOE_JOINT = new THREE.Vector3(0, 0.02 - ANKLE_H, 0.135);

const PEDESTRIAN_DIVE_DURATION = 2.5;
// Time, pelvis height/pitch, chest/head pitch, hand height/forward/spread, left and right ankle height/forward,
// foot pitch. The hands catch the landing; a short prone pause leads into a push-up, one knee under the body,
// and a staggered rise. Positions are metres in the escape direction, before each person's height scaling.
const DIVE_POSES = [
  [0,    0.957, 0.035, 0.05, 0.05, 0.82, 0.03, 0.23, 0.08, 0,     0.08, 0,     0],
  [0.12, 0.79,  0.38,  0.50, 0.10, 0.76, 0.42, 0.27, 0.08, -0.06, 0.08, 0.10,  0.15],
  [0.30, 1.10,  0.88,  1.05, 0.65, 0.92, 0.76, 0.29, 0.61, -0.55, 0.72, -0.52, 0.9],
  [0.55, 0.50,  1.45,  1.46, 1.05, 0.10, 0.72, 0.32, 0.32, -0.70, 0.41, -0.64, 1.35],
  [0.72, 0.135, 1.49,  1.45, 1.10, 0.08, 0.60, 0.32, 0.16, -0.80, 0.19, -0.76, 1.4],
  [1.15, 0.135, 1.49,  1.45, 1.10, 0.08, 0.60, 0.32, 0.16, -0.80, 0.19, -0.76, 1.4],
  [1.55, 0.40,  1.10,  1.00, 0.25, 0.11, 0.57, 0.30, 0.10, -0.44, 0.12, -0.50, 0.9],
  [1.90, 0.65,  0.55,  0.60, 0.10, 0.62, 0.40, 0.27, 0.08, 0.15,  0.12, -0.35, 0.3],
  [2.20, 0.83,  0.20,  0.30, 0.08, 0.80, 0.20, 0.25, 0.08, 0.03,  0.08, -0.03, 0],
  [PEDESTRIAN_DIVE_DURATION, 0.957, 0.035, 0.05, 0.05, 0.82, 0.03, 0.23, 0.08, 0, 0.08, 0, 0]
];

// Shot from the front: the knees buckle and the body goes over backwards, arms flung out
const FALL_BACK_POSES = [
  [0,    0.957,  0.035,  0.05,  0.05, 0.82,  0.03, 0.23, 0.08, 0,    0.08,  0,     0],
  [0.14, 0.9,   -0.24,  -0.42, -0.55, 1.15,  0.16, 0.42, 0.08, 0.05, 0.08, -0.03,  0],
  [0.38, 0.58,  -0.75,  -0.9,  -0.8,  0.95, -0.06, 0.55, 0.08, 0.34, 0.09,  0.18, -0.2],
  [0.62, 0.15,  -1.46,  -1.5,  -1.35, 0.11, -0.3,  0.55, 0.11, 0.66, 0.1,   0.5,  -0.9],
  [0.9,  0.135, -1.52,  -1.53, -1.5,  0.07, -0.28, 0.6,  0.1,  0.7,  0.1,   0.56, -1],
  [PEDESTRIAN_DIVE_DURATION, 0.135, -1.52, -1.53, -1.5, 0.07, -0.28, 0.6, 0.1, 0.7, 0.1, 0.56, -1]
];
const HIT_SECONDS = 0.4;
// The driver's side of the car, in its own frame: beside the open door, the seat, the wheel and the footwell
const CAR_SEAT = {
  door: 1.3,
  seat: { x: 0.4, y: 0.62, z: -0.1 },
  wheel: { y: 0.98, z: 0.42, half: 0.17 },
  floor: { y: 0.36, z: 0.55 }
};

const wrap = (a) => a - Math.round(a / (Math.PI * 2)) * Math.PI * 2;
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const clampAbs = (x, m) => (x < -m ? -m : x > m ? m : x);
const smooth = (e0, e1, x) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};
const lerp = (a, b, t) => a + (b - a) * t;
const ease = (dt, tau) => 1 - Math.exp(-dt / tau); // share of the way a first-order lag covers in dt
let _easeDt = -1;
let _e03 = 0, _e045 = 0, _e07 = 0, _e10 = 0, _e12 = 0, _e15 = 0, _e22 = 0, _e30 = 0, _e35 = 0;
function syncEase(dt) {
  if (dt === _easeDt) return;
  _easeDt = dt;
  _e03 = ease(dt, 0.03);
  _e045 = ease(dt, 0.045);
  _e07 = ease(dt, GAIT.armLag);
  _e10 = ease(dt, 0.1);
  _e12 = ease(dt, 0.12);
  _e15 = ease(dt, 0.15);
  _e22 = ease(dt, 0.22);
  _e30 = ease(dt, 0.3);
  _e35 = ease(dt, 0.35);
}
const smin = (a, b, k) => {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
};
const hash01 = (x) => {
  const v = Math.sin(x * 12.9898) * 43758.5453;
  return v - Math.floor(v);
};
// Highest a hip at (hx, hz) can be with a leg of length `reach` down to the ankle at (ax, ay, az)
const reachTop = (ax, ay, az, hx, hz, reach) => {
  const dx = ax - hx;
  const dz = az - hz;
  return ay + Math.sqrt(Math.max(0, reach * reach - (dx * dx + dz * dz)));
};

const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _qa = new THREE.Quaternion();
const _qPelvis = new THREE.Quaternion();
const _qChest = new THREE.Quaternion();
const _qUpper = new THREE.Quaternion();
const _qRoot = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _pelvis = new THREE.Vector3();
const _chest = new THREE.Vector3();
const _shoulder = new THREE.Vector3();
const _hip = new THREE.Vector3();
const _knee = new THREE.Vector3();
const _ankle = new THREE.Vector3();
const _target = new THREE.Vector3();
const _pole = new THREE.Vector3();
const _bend = new THREE.Vector3();
const _front = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _bx = new THREE.Vector3();
const _by = new THREE.Vector3();
const _bz = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _rootPos = new THREE.Vector3();
const _natural = new THREE.Vector3();
const _gunQ = new THREE.Quaternion();
const _euler = new THREE.Euler();
const _color = new THREE.Color();
const _anchor = new THREE.Vector3();
const _gripT = new THREE.Vector3();
const _support = new THREE.Vector3();
const _mag = new THREE.Vector3();
const _hold = [0, 0, 0, 0, 0];
const AX = new THREE.Vector3(1, 0, 0);
const AY = new THREE.Vector3(0, 1, 0);
const AZ = new THREE.Vector3(0, 0, 1);
const qX = (out, a) => out.setFromAxisAngle(AX, a);
const qY = (out, a) => out.setFromAxisAngle(AY, a);
const qZ = (out, a) => out.setFromAxisAngle(AZ, a);

function makeFoot(side) {
  return {
    side,
    swing: false,
    // planted: ground point under the ankle (foot flat), heading
    px: 0, py: 0, pz: 0, yaw: 0,
    // current ankle, foot pitch (+ heel up), toe bend (relative), heading while swinging, ground contact 0..1,
    // stance progress (0 at the ends, 1 at mid-stance)
    ax: 0, ay: 0, az: 0, pitch: 0, toe: 0, swingYaw: 0, contact: 1, stance: 0,
    // swing progress, lift-off state, landing target and the ankle at heel strike
    w: 0, from: 0, lx: 0, ly: 0, lz: 0, lyaw: 0, lpitch: 0, ltoe: 0, lground: 0,
    tx: 0, ty: 0, tz: 0, tyaw: 0, ex: 0, ey: 0, ez: 0
  };
}

// Ankle of a foot standing at ground point (px, py, pz) heading `yaw`, pitched by `pitch` about `pivot` (heel or toe
// joint, from the ankle) for a person of scale s
function ankleAt(px, py, pz, yaw, pitch, pivot, s, out) {
  const pyl = pivot.y * s;
  const pzl = pivot.z * s;
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const forward = pzl - pyl * sp - pzl * cp;
  return out.set(px + Math.sin(yaw) * forward, py + pyl + ANKLE_H * s - pyl * cp + pzl * sp, pz + Math.cos(yaw) * forward);
}

class PersonRig {
  /**
   * @param {object} o - seed (dresses them), scale (height / 1.75 m), female, girth (build, ~0.9-1.15),
   *   hair (0 short .. 0.5 voluminous .. 1 long), armSwing & stride (gait personality, ~1)
   */
  constructor({ seed = 0, scale = 1, female = false, girth = 1, hair = 0.2, armSwing = 1, stride = 1 } = {}) {
    this.seed = seed;
    this.s = scale;
    this.female = female ? 1 : 0;
    this.girth = girth;
    this.armSwing = armSwing;
    this.stride = stride;
    this.bind = BIND[this.female];
    this.placed = false;
    this.x = 0;
    this.z = 0;
    this.yaw = 0;
    this.vx = 0;
    this.vz = 0;
    this.tvx = 0; // velocity as footsteps plan with it: it follows the path round corners at once
    this.tvz = 0;
    this.speed = 0;
    this.gait = 0; // how much of the walking motion shows (0 standing .. 1 walking)
    this.run = 0;
    this.phase = 0.05; // gait cycle: the left heel strikes at 0, the right at 0.5
    this.pelvisY = 0;
    this.standY = 0; // pelvis height standing straight on the ground under the feet (eased)
    this.pelvisYaw = 0;
    this.pelvisRoll = 0;
    this.pelvisTilt = 0.035;
    this.sway = 0; // pelvis shift to the left of the line of travel
    this.spreadF = 0; // how far the left foot is ahead of the right (per metre of height)
    this.arm = 0; // spreadF as the arms follow it
    this.headTurn = 0; // the head leads into turns
    this.bank = 0; // lean into the turn (rad, + to the right)
    this.lean = 0; // standing weight: +1 on the left leg .. -1 on the right
    this.leanTarget = 0;
    this.leanCount = 0;
    this.time = seed * 7.3;
    this.leanAt = this.time + IDLE.minHold * hash01(seed + 0.5);
    this.diving = false;
    this.diveGround = 0;
    this.fallBack = false; // a take-down from the front throws the body onto its back instead
    this.slide = 0; // 1 while sliding along the ground
    this.slideWeight = 0; // how much of the sliding pose shows
    this.aim = 0; // 0 hands free .. 1 weapon up, at aimPitch (rad, + up)
    this.aimPitch = 0;
    this.longGun = false; // held in both hands, ready across the body when not aiming
    this.weapon = null; // model in the hands (weapon-models.js), or null with the hands free
    this.reload = -1; // share of a reload done, or -1
    this.kick = 0; // recoil, 1 a round
    this.draw = 0; // 1 just switched to the weapon .. 0 out
    this.punch = -1; // share of a punch thrown, or -1
    this.punchHand = 1; // index into SIDES: 1 the right
    this.gunRoll = 0;
    this.gunPos = new THREE.Vector3(); // the weapon's origin, placed so that its grip is in the palm
    this.moveAngle = 0; // where it goes relative to where it faces (rad, + to its left)
    this.hipYaw = 0; // the hips turned part of the way there (strafing)
    this.sprint = 0;
    // In the air (updateAirborne) and landing
    this.airborne = false;
    this.airTime = 0;
    this.sinceLanding = Infinity;
    this.squash = 0;
    this.airWeight = 0; // how much of the jumping pose shows
    this.vy = 0;
    this.height = null;
    this.phaseName = 'ground';
    this.leadFoot = 0;
    this.airPose = { lead: [0, 1], trail: [0, 1], spread: 0.1, armOut: 0, armUp: 0 };
    this.hitAt = -10;
    this.hitSide = 1; // +1 struck from the front, -1 from behind
    this.gripPos = new THREE.Vector3(); // the right hand, and how a weapon in it lies
    this.gunYaw = 0;
    this.gunPitch = 0;
    this.feet = [makeFoot(1), makeFoot(-1)];
    this.pose = new Float32Array(STRIDE * 4);
    this.pose.set([seed, this.female, girth, hair], INFO * 4);
  }

  /** Dresses them in an outfit's colours ({ coat, legs, shirt } as hex), or back in their own with null. */
  setOutfit(colors) {
    const parts = colors ? [colors.coat, colors.legs, colors.shirt] : [0, 0, 0];
    parts.forEach((hex, i) => {
      _color.set(hex);
      this.pose.set([_color.r, _color.g, _color.b, colors ? 1 : 0], (INFO + 1 + i) * 4);
    });
  }

  /** Feet on the ground again after a drop: the knees take it. */
  touchDown() {
    this.sinceLanding = 0;
    this.squash = 1;
  }

  /**
   * In the air under a drop: feet nominally at (x, y, z), facing `heading`. `mode` 'fall' spreads the limbs, and
   * with `dive` (0..1) folds them back head first; 'glide' hangs upright with the hands on `hands`, two points
   * [x, y, z] from the feet in the body's own frame (left first). `bank` leans into a turn.
   */
  fly(x, y, z, heading, { mode, dive = 0, bank = 0, hands = null, time = 0 }) {
    const s = this.s;
    const gliding = mode === 'glide';
    this.x = x;
    this.z = z;
    this.yaw = heading;
    this.placed = false;
    this.airborne = false;
    qY(_qRoot, heading).multiply(qZ(_q, bank));
    const pitch = gliding ? 0.12 : lerp(1.35, 2.6, dive);
    const flutter = gliding ? 0 : Math.sin(time * 11 + this.seed) * 0.035;
    _qPelvis.copy(_qRoot).multiply(qX(_q, pitch));
    _pelvis.set(x, y + PELVIS_Y * s, z);
    this.pelvisY = _pelvis.y;
    this.writeBone(BONE.PELVIS, _qPelvis, _pelvis);
    _qChest.copy(_qRoot).multiply(qX(_q, gliding ? 0.06 : pitch - 0.18 * (1 - dive)));
    this.writeBone(BONE.CHEST, _qChest, this.jointFrom(BONE.PELVIS, BONE.CHEST, _qPelvis, _pelvis, _chest));
    _qa.copy(_qRoot).multiply(qX(_q, gliding ? 0.05 : pitch - lerp(1.15, 0.8, dive)));
    this.writeBone(BONE.HEAD, _qa, this.jointFrom(BONE.CHEST, BONE.HEAD, _qChest, _chest, _v));
    for (let i = 0; i < 2; i++) {
      const side = SIDES[i];
      this.jointFrom(BONE.CHEST, LIMB.upperArm[i], _qChest, _chest, _shoulder);
      const hold = gliding && hands?.[i];
      if (hold) {
        _target.set(hold[0], hold[1], hold[2]).multiplyScalar(s).applyQuaternion(_qRoot);
        _target.x += x;
        _target.y += y;
        _target.z += z;
      } else {
        _target.set(side * lerp(0.46, 0.1, dive), lerp(0.22 + flutter, -0.52, dive), lerp(-0.1, -0.06, dive))
          .multiplyScalar(s).applyQuaternion(_qChest).add(_shoulder);
      }
      _pole.set(side, gliding ? -0.4 : 0, -0.7).applyQuaternion(_qChest);
      _front.set(0, 0, 1).applyQuaternion(_qChest);
      this.limb(LIMB.upperArm[i], LIMB.forearm[i], _shoulder, _target, UPPER_ARM * s, (FOREARM + 0.07) * s, _pole, _front, side * ARM_BIND_ABDUCTION);

      this.jointFrom(BONE.PELVIS, LIMB.thigh[i], _qPelvis, _pelvis, _hip);
      const swing = gliding ? Math.sin(time * 1.8 + side) * 0.07 : side * flutter;
      _target.set(
        side * (gliding ? 0.03 : lerp(0.2, 0.01, dive)),
        gliding ? -0.79 : lerp(-0.68, -0.83, dive),
        gliding ? 0.14 + swing : lerp(-0.38, -0.04, dive) + swing
      ).multiplyScalar(s).applyQuaternion(_qPelvis).add(_hip);
      _pole.set(side * 0.15, 0, 1).applyQuaternion(_qPelvis);
      _front.set(0, 0, 1).applyQuaternion(_qPelvis);
      const ankle = this.limb(LIMB.thigh[i], LIMB.shin[i], _hip, _target, THIGH * s, SHIN * s, _pole, _front);
      this.writeFoot(i, ankle, _qa.copy(_qPelvis).multiply(qX(_q, gliding ? 0.3 : 0.6)), 0);
    }
  }

  /** A flinch away from something coming along `fromYaw` (the way the blow travels). */
  hit(fromYaw) {
    this.hitAt = this.time;
    this.hitSide = Math.cos(fromYaw - this.yaw) < 0 ? 1 : -1;
  }

  get legLength() {
    return (THIGH + SHIN) * this.s;
  }

  // Pelvis height standing straight over feet at ground height y
  standingHeight(y) {
    return y + ANKLE_H * this.s + this.legLength * 0.997 + (PELVIS_Y - HIP_Y) * this.s;
  }

  // Standing still at (x, z) facing yaw, feet side by side on the ground
  reset(x, z, yaw, ground, owner = null) {
    this.x = x;
    this.z = z;
    this.yaw = yaw;
    this.vx = this.vz = this.tvx = this.tvz = this.speed = 0;
    this.gait = this.run = this.sway = 0;
    this.pelvisYaw = this.pelvisRoll = this.spreadF = this.arm = this.headTurn = this.bank = this.lean = 0;
    this.pelvisTilt = 0.035;
    this.diving = false;
    this.phase = 0.05;
    this.airborne = false;
    this.sinceLanding = Infinity;
    this.airWeight = this.squash = this.vy = this.sprint = this.moveAngle = this.hipYaw = 0;
    this.height = null;
    for (const foot of this.feet) {
      this.restPoint(foot, x, z, yaw, _v);
      foot.px = _v.x;
      foot.pz = _v.z;
      foot.py = ground(owner, _v.x, _v.z);
      foot.yaw = foot.swingYaw = yaw + foot.side * GAIT.toeOut;
      foot.swing = false;
      foot.pitch = foot.toe = foot.stance = 0;
      foot.contact = 1;
      this.plant(foot, 0, HEEL);
    }
    this.pelvisY = this.standY = this.standingHeight((this.feet[0].py + this.feet[1].py) * 0.5);
    this.placed = true;
    this.solve();
  }

  // Where a foot rests: beside the hips, wider and one ahead of the other crouched
  restPoint(foot, x, z, yaw, out) {
    const crouch = this.crouch || 0;
    const d = foot.side * (GAIT.spread + 0.045 * crouch) * this.s;
    const ahead = foot.side * 0.17 * crouch * this.s;
    return out.set(x + Math.cos(yaw) * d + Math.sin(yaw) * ahead, 0, z - Math.sin(yaw) * d + Math.cos(yaw) * ahead);
  }

  // Ankle of the planted foot, pitched by `pitch` about `pivot`
  plant(foot, pitch, pivot) {
    ankleAt(foot.px, foot.py, foot.pz, foot.yaw, pitch, pivot, this.s, _v);
    foot.ax = _v.x;
    foot.ay = _v.y;
    foot.az = _v.z;
    foot.pitch = pitch;
  }

  /**
   * Walk the body to ground position (x, z), turning towards `heading`. `ground(owner, x, z)` gives the walking
   * surface's height anywhere around. `air` lifts the body off the ground (jumps). Set `updatePose` false for hidden
   * pedestrians: their gait and planted feet still advance, while bone transforms wait until they are drawn.
   * `diveTime` is elapsed seconds in an evasive dive, or -1 for ordinary locomotion.
   */
  update(dt, x, z, heading, ground, owner = null, air = 0, updatePose = true, diveTime = -1) {
    const dx = x - this.x;
    const dz = z - this.z;
    if (!this.placed || dx * dx + dz * dz > 9) {
      this.reset(x, z, heading, ground, owner);
      if (diveTime < 0) return;
    }
    dt = Math.min(Math.max(dt, 1e-4), 0.1);
    this.time += dt;

    if (diveTime >= 0) {
      if (!this.diving) this.diveGround = ground(owner, this.x, this.z);
      // Crossing a curb in flight changes the landing surface, without stepping the whole airborne body.
      // Travel ends before .55 s; settle exactly onto the surface by the prone pose at .72 s.
      this.diveGround += (ground(owner, x, z) - this.diveGround) * (diveTime >= 0.72 ? 1 : ease(dt, 0.06));
      this.diving = true;
      this.x = x;
      this.z = z;
      this.yaw = wrap(this.yaw + clampAbs(wrap(heading - this.yaw), 10 * dt));
      this.vx = this.vz = this.tvx = this.tvz = this.speed = this.gait = this.run = 0;
      if (updatePose) this.solveDive(diveTime, this.diveGround);
      return;
    }
    if (this.diving) {
      this.reset(x, z, this.yaw, ground, owner);
      return;
    }

    syncEase(dt);
    // Body velocity (smoothed), heading and how much walking & running show; the body leans into turns
    const rvx = (x - this.x) / dt;
    const rvz = (z - this.z) / dt;
    this.vx += (rvx - this.vx) * _e10;
    this.vz += (rvz - this.vz) * _e10;
    this.tvx += (rvx - this.tvx) * _e03;
    this.tvz += (rvz - this.tvz) * _e03;
    this.x = x;
    this.z = z;
    const speed = (this.speed = Math.sqrt(this.vx * this.vx + this.vz * this.vz));
    const yawErr = wrap(heading - this.yaw);
    const yawStep = clampAbs(yawErr, lerp(GAIT.turnRate, GAIT.walkTurnRate, this.gait) * dt);
    this.yaw = wrap(this.yaw + yawStep);
    this.headTurn += (0.6 * clampAbs(wrap(heading - this.yaw), 0.9) - this.headTurn) * _e15;
    this.bank += (clampAbs(-0.5 * speed * yawStep / dt / 9.81, GAIT.maxBank) - this.bank) * _e15;
    this.gait += (Math.min(1, speed / 0.9) - this.gait) * _e22;
    this.run += (smooth(2.6, 4, speed) * (1 - (this.crouch || 0)) - this.run) * _e30;
    this.sprint += (smooth(6.2, 8, speed) - this.sprint) * _e15;
    // Which way it goes, facing the way it does: the hips turn part of the way there, walking backwards too
    const along = speed > 0.3 ? wrap(Math.atan2(this.tvx, this.tvz) - this.yaw) : 0;
    this.moveAngle = along;
    const folded = Math.abs(along) > Math.PI * 0.55 ? along - Math.sign(along) * Math.PI : along;
    this.hipYaw += (clampAbs(folded, 1.2) * 0.55 * this.gait - this.hipYaw) * _e12;
    this.updateLean();

    // How fast it rises or falls, from the height it is shown at
    const height = air > 0.03 ? ground(owner, x, z) + air : 0;
    const rise = this.airborne ? (height - this.height) / dt : 0;
    if (air > 0.03) {
      // Just off the ground there is no speed to go by yet: going up unless it was walked off something
      if (!this.airborne) this.vy = air > 0.3 ? 0 : 3;
      else this.vy += (rise - this.vy) * _e03;
      this.height = height;
      this.updateAirborne(dt, x, z, ground, owner, air);
    } else {
      if (this.airborne) this.land();
      this.sinceLanding += dt;
      this.phaseName = jumpPhase({ grounded: true, vy: 0, sinceLanding: this.sinceLanding });
      this.airWeight *= Math.exp(-dt / 0.035); // the ground's pose again in about a tenth of a second
      this.updateGait(dt, x, z, heading, yawErr, ground, owner);
    }
    this.slideWeight += ((this.slide ? 1 : 0) - this.slideWeight) * ease(dt, 0.07);
    if (this.slideWeight > 0.01 && !this.airborne) this.poseSlide(x, z, ground, owner);
    if (updatePose) this.solve();
  }

  // Sliding: down on one hip, leaning back, one leg thrown out ahead and the other folded. The planted feet are kept
  // under the body, so the stride picks up from where it ends.
  poseSlide(x, z, ground, owner) {
    const s = this.s;
    const w = this.slideWeight;
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    const floor = ground(owner, x, z);
    for (let i = 0; i < 2; i++) {
      const foot = this.feet[i];
      const lat = foot.side * GAIT.spread * s;
      const ahead = (i === 0 ? 0.82 : 0.42) * s;
      foot.swing = false;
      foot.px = foot.tx = x + cos * lat;
      foot.py = foot.ty = floor;
      foot.pz = foot.tz = z - sin * lat;
      foot.ax += (x + sin * ahead + cos * lat - foot.ax) * w;
      foot.ay += (floor + (i === 0 ? 0.12 : 0.09) * s - foot.ay) * w;
      foot.az += (z + cos * ahead - sin * lat - foot.az) * w;
      foot.pitch += ((i === 0 ? -0.7 : 0) - foot.pitch) * w;
      foot.toe *= 1 - w;
    }
    this.pelvisY += (floor + 0.3 * s - this.pelvisY) * w;
    this.pelvisTilt += (-0.62 - this.pelvisTilt) * w;
    this.pelvisRoll += (0.28 - this.pelvisRoll) * w;
    this.setPelvisRotation();
  }

  // Touching down: the legs give by how fast it came down and the stride carries on from the leading foot
  land() {
    this.airborne = false;
    this.sinceLanding = 0;
    this.squash = landingSquash(-this.vy);
    this.vy = 0;
    this.phase = this.leadFoot === 0 ? 0.02 : 0.52;
    for (const foot of this.feet) foot.swing = false;
  }

  // Airborne: one knee leads and the other leg trails, then both reach for the ground. Feet are posed about the hips,
  // from wherever they left the ground.
  updateAirborne(dt, x, z, ground, owner, air) {
    const s = this.s;
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    if (!this.airborne) {
      this.airborne = true;
      this.airTime = 0;
      // the foot in front leads; standing, the other one than last time
      const spread = (this.feet[0].ax - this.feet[1].ax) * sin + (this.feet[0].az - this.feet[1].az) * cos;
      this.leadFoot = Math.abs(spread) > 0.12 * s ? (spread > 0 ? 0 : 1) : 1 - this.leadFoot;
      // feet as offsets from the body, so they travel with it
      for (const foot of this.feet) {
        foot.ox = (foot.ax - x) * cos - (foot.az - z) * sin;
        foot.oz = (foot.ax - x) * sin + (foot.az - z) * cos;
        foot.oy = this.pelvisY - (PELVIS_Y - HIP_Y) * s - foot.ay;
      }
    }
    this.airTime += dt;
    this.phaseName = jumpPhase({ grounded: false, vy: this.vy, airTime: this.airTime });
    const target = AIR_POSES[this.phaseName];
    const pose = this.airPose;
    const k = this.airTime <= dt ? 1 : _e07;
    for (const leg of ['lead', 'trail']) {
      pose[leg][0] += (target[leg][0] - pose[leg][0]) * k;
      pose[leg][1] += (target[leg][1] - pose[leg][1]) * k;
    }
    for (const key of ['spread', 'armOut', 'armUp']) pose[key] += (target[key] - pose[key]) * k;
    this.airWeight += (1 - this.airWeight) * _e045;

    const groundY = ground(owner, x, z);
    this.standY = this.standingHeight(groundY);
    // the push off the ground starts low and straightens out
    const dip = 0.13 * s * Math.max(0, 1 - this.airTime / 0.14);
    this.pelvisY = groundY + air + ANKLE_H * s + this.legLength * 0.97 + (PELVIS_Y - HIP_Y) * s - dip;
    const hipY = this.pelvisY - (PELVIS_Y - HIP_Y) * s;
    // a running jump keeps its stride; a standing one goes up with the legs nearer under it
    const stride = (0.85 + 0.4 * smooth(1, 6, this.speed)) * (Math.abs(this.moveAngle) > Math.PI * 0.55 ? -1 : 1);
    for (let i = 0; i < 2; i++) {
      const foot = this.feet[i];
      const leg = i === this.leadFoot ? pose.lead : pose.trail;
      foot.ox += (foot.side * pose.spread * s - foot.ox) * _e045;
      foot.oz += (leg[0] * stride * this.legLength - foot.oz) * _e045;
      foot.oy += (leg[1] * this.legLength - foot.oy) * _e045;
      foot.swing = false;
      foot.ax = foot.px = x + cos * foot.ox + sin * foot.oz;
      foot.az = foot.pz = z - sin * foot.ox + cos * foot.oz;
      foot.ay = Math.max(groundY + ANKLE_H * s, hipY - foot.oy);
      foot.py = ground(owner, foot.ax, foot.az);
      foot.yaw = foot.swingYaw = this.yaw + this.hipYaw + foot.side * GAIT.toeOut;
      foot.pitch = i === this.leadFoot ? 0.15 : 0.6;
      foot.contact = foot.stance = foot.toe = 0;
    }
  }

  // Standing weight shifts from leg to leg every few seconds (deterministic per person)
  updateLean() {
    if (this.time >= this.leanAt) {
      const n = ++this.leanCount;
      const r = hash01(this.seed * 3.71 + n * 1.13);
      const side = this.leanTarget ? -Math.sign(this.leanTarget) : r < 0.5 ? 1 : -1;
      this.leanTarget = r < 0.18 ? 0 : side * (0.55 + 0.45 * hash01(this.seed * 5.3 + n * 2.71));
      this.leanAt = this.time + lerp(IDLE.minHold, IDLE.maxHold, hash01(this.seed * 1.9 + n * 0.77));
    }
    this.lean += (this.leanTarget * (1 - this.gait) - this.lean) * _e35;
  }

  updateGait(dt, x, z, heading, yawErr, ground, owner) {
    const s = this.s;
    const g = this.gait;
    const run = this.run;
    const speed = this.speed;
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const duty = lerp(GAIT.dutyWalk, lerp(GAIT.dutyRun, GAIT.dutySprint, smooth(3.6, 8, speed)), run);
    const sideways = Math.abs(Math.sin(this.moveAngle));
    const backwards = Math.max(0, -Math.cos(this.moveAngle));
    const crouch = this.crouch || 0;
    const turning = smooth(0.15, 1.2, Math.abs(yawErr)); // how sharp a turn the body is still making

    // Cadence: the walking gait cycle shortens with speed (step length ~0.61 v^0.57 m); running ~1.5 cycles/s jogging,
    // ~2 sprinting. Standing still, the feet only step to settle under the body or to turn it.
    let f = 0;
    if (speed > 0.08) {
      const walkF = Math.pow(speed, 0.43) / (1.22 * s * this.stride);
      const runF = (1.35 + 0.17 * (speed - 3)) / Math.sqrt(s);
      // Shorter, quicker steps sideways, backwards and crouched
      f = Math.max(GAIT.startCadence, lerp(walkF, runF, run)) * (1 + GAIT.turnQuicken * turning)
        * (1 + 0.28 * sideways + 0.16 * backwards + 0.22 * crouch);
    } else {
      let unsettled = false;
      const settleSq = (0.07 * s) * (0.07 * s);
      for (const foot of this.feet) {
        this.restPoint(foot, x, z, this.yaw, _v);
        const fdx = foot.px - _v.x;
        const fdz = foot.pz - _v.z;
        if (foot.swing
          || fdx * fdx + fdz * fdz > settleSq
          || Math.abs(wrap(foot.yaw - this.yaw - foot.side * GAIT.toeOut)) > 0.25) unsettled = true;
      }
      if (unsettled) f = GAIT.minCadence;
    }
    // turning on the spot in quick steps of ~45-60 degrees
    if (Math.abs(yawErr) > 0.12) f = Math.max(f, GAIT.minCadence * (1 + 0.6 * turning));
    // A planted foot the body has turned or moved away from (round a corner), pulling the hips down further than any
    // stride does, is picked up sooner
    const reach = this.legLength * 0.997;
    for (const foot of this.feet) {
      if (foot.swing || f === 0) continue;
      const hx = x + cosY * foot.side * HIP_X * s;
      const hz = z - sinY * foot.side * HIP_X * s;
      const drop = this.standY - (reachTop(foot.ax, foot.ay, foot.az, hx, hz, reach) + (PELVIS_Y - HIP_Y) * s);
      f *= 1 + 2 * smooth(0.06 * s, 0.12 * s, drop);
    }

    // Advance the cycle: feet lift off when their phase passes the duty factor, land when it wraps
    const prev = this.phase;
    this.phase = (this.phase + f * dt) % 1;
    const tSwing = f > 0 ? (1 - duty) / f : 0.4;
    const tStance = f > 0 ? duty / f : 0.6;
    for (let i = 0; i < 2; i++) {
      const foot = this.feet[i];
      const lp0 = (prev + i * 0.5) % 1;
      const lp = (this.phase + i * 0.5) % 1;
      if (f > 0 && foot.swing && lp < lp0) this.touchDown(foot);
      else if (f > 0 && !foot.swing && lp >= duty && lp >= lp0) {
        this.liftOff(foot);
        foot.from = Math.min(0.8, (lp - duty) / (1 - duty));
      }
      // a swing picked up part way (after a jump) still starts where the foot is
      const through = clamp01((lp - duty) / (1 - duty));
      if (foot.swing) this.swingFoot(foot, this.feet[1 - i], clamp01((through - foot.from) / (1 - foot.from)), tSwing, tStance, x, z, heading, turning, ground, owner);
      else this.stanceFoot(foot, clamp01(lp / duty));
    }

    // Pelvis: sways over the foot carrying the weight (or the leg the person stands on), turns with the stride and
    // drops on the side of the swinging leg
    const left = this.feet[0];
    const right = this.feet[1];
    const idle = 1 - g;
    const zl = (left.ax - x) * sinY + (left.az - z) * cosY;
    const zr = (right.ax - x) * sinY + (right.az - z) * cosY;
    const spreadF = (zl - zr) / s;
    const latL = (left.ax - x) * cosY - (left.az - z) * sinY;
    const latR = (right.ax - x) * cosY - (right.az - z) * sinY;
    const cSum = left.contact + right.contact;
    const weightLat = cSum > 0.01 ? (left.contact * latL + right.contact * latR) / cSum : 0;
    const swayTarget = weightLat * 0.42 * g * (1 - run * 0.6) - this.bank * 0.45 * s
      + (IDLE.shift * this.lean + 0.004 * Math.sin(this.time * 0.7)) * s * idle;
    this.sway += (swayTarget - this.sway) * _e12;
    this.pelvisYaw = clampAbs(-0.13 * spreadF * g * (1 + 0.6 * run), 0.2);
    this.pelvisRoll = 0.045 * g * (left.contact - right.contact) * (1 - run * 0.5) + IDLE.roll * this.lean * idle;
    const facing = Math.cos(this.moveAngle);
    this.pelvisTilt = 0.035 + (0.035 * g + 0.12 * run + 0.12 * this.sprint) * Math.max(-0.35, facing) + 0.3 * crouch;
    this.spreadF = spreadF;
    this.arm += (spreadF - this.arm) * _e07;
    this.setPelvisRotation();

    // Height: walking, an even rise over each stance foot (the legs flex taking the weight and before toe-off);
    // running, the legs give under the landing and the body floats between steps. The standing height follows the
    // ground under the feet with a lag, as a foot's height only changes when it lands (stepping off a curb).
    const groundAvg = cSum > 0.01 ? (left.contact * left.py + right.contact * right.py) / cSum : (left.py + right.py) * 0.5;
    this.standY += (this.standingHeight(groundAvg) - this.standY) * _e045;
    const stepRatio = f > 0 ? Math.min(1.3, speed / (2 * f * 0.72 * s)) : 0;
    const walkDrop = s * g * GAIT.bob * stepRatio * (0.5 - 0.5 * Math.cos(4 * Math.PI * (this.phase - duty * 0.5)));
    const runDrop = this.legLength * 0.032 + s * (0.075 * Math.max(left.stance, right.stance) - 0.015);
    // A crouch lowers the hips and the planted feet bend the knees to meet them (`crouch` 0..1, the player only)
    const landed = this.sinceLanding < LAND_SECONDS ? Math.sin(Math.PI * Math.pow(this.sinceLanding / LAND_SECONDS, 0.6)) : 0;
    let y = this.standY - lerp(walkDrop, runDrop, run) - IDLE.drop * s * Math.abs(this.lean) * idle
      - PERSON_MOVE.crouchDrop * s * crouch - 0.26 * s * this.squash * landed;

    // ...never higher than the legs reach: planted feet hold the hips down (yet they slip rather than pull them below
    // maxDrop); a swinging leg lets go gradually after toe-off and draws them down ahead of its landing
    const lowest = this.standY - GAIT.maxDrop * s;
    const k = s * (0.002 + 0.028 * Math.max(g, run)); // smooth where the constraints hand over in a stride
    for (let i = 0; i < 2; i++) {
      const foot = this.feet[i];
      this.hipOffset(i, _v);
      const hx = x + cosY * this.sway + _v.x;
      const hz = z - sinY * this.sway + _v.z;
      if (foot.swing) {
        const w = foot.w;
        const tRem = (1 - w) * tSwing;
        const fromLiftOff = reachTop(foot.ax, foot.ay, foot.az, hx, hz, reach) + 0.5 * s * w * w;
        const toLanding = reachTop(foot.ex, foot.ey, foot.ez, hx + this.vx * tRem, hz + this.vz * tRem, reach) + 0.25 * s * (1 - w) * (1 - w);
        // a landing far off (a fast strafe) reaches for it rather than dropping to it
        y = smin(y, Math.max(lowest, Math.min(fromLiftOff, toLanding) - _v.y), k);
      } else {
        y = smin(y, Math.max(lowest, reachTop(foot.ax, foot.ay, foot.az, hx, hz, reach) - _v.y), k);
      }
    }
    this.pelvisY = y;
  }

  touchDown(foot) {
    foot.swing = false;
    foot.px = foot.tx;
    foot.py = foot.ty;
    foot.pz = foot.tz;
    foot.yaw = foot.tyaw;
  }

  liftOff(foot) {
    foot.swing = true;
    foot.lx = foot.ax;
    foot.ly = foot.ay;
    foot.lz = foot.az;
    foot.lyaw = foot.yaw;
    foot.lpitch = foot.pitch;
    foot.ltoe = foot.toe;
    foot.lground = foot.py;
  }

  // Stance (u: 0 heel strike .. 1 toe-off): roll onto the sole, then up onto the toes, handing the body's weight over
  // to the other foot
  stanceFoot(foot, u) {
    const g = this.gait;
    const run = this.run;
    let pitch = 0;
    let pivot = HEEL;
    if (u < GAIT.heelRoll) {
      const t = 1 - u / GAIT.heelRoll;
      pitch = GAIT.heelStrike * g * (1 - run * 0.5) * t * t;
    } else if (u > GAIT.heelOff) {
      const t = (u - GAIT.heelOff) / (1 - GAIT.heelOff);
      pitch = GAIT.toeOff * g * Math.pow(t, 1.6);
      pivot = TOE_JOINT;
    }
    this.plant(foot, pitch, pivot);
    foot.toe = pitch > 0 ? -pitch : 0;
    foot.swingYaw = foot.yaw;
    // running, a foot carries the body only until mid-stance; behind the hips the leg just pushes off
    foot.contact = 1 - 0.75 * smooth(lerp(GAIT.heelOff, 0.3, run), lerp(1, 0.62, run), u) * Math.max(g, run);
    foot.stance = Math.sin(Math.PI * u);
  }

  // Swing (w: 0 toe-off .. 1 heel strike) towards a landing beside the hips' future position on the path, ahead by a
  // share of the next stance's travel (less in sharp turns), never across the other foot
  swingFoot(foot, other, w, tSwing, tStance, x, z, heading, turning, ground, owner) {
    const s = this.s;
    const g = this.gait;
    const run = this.run;
    foot.w = w;
    foot.stance = 0;
    const tRem = (1 - w) * tSwing;
    const yawPred = this.yaw + clampAbs(wrap(heading - this.yaw), lerp(GAIT.turnRate, GAIT.walkTurnRate, g) * tRem);
    // the feet straddle the path ahead (not the way the body still faces, half way round a corner), walking forwards
    // or backwards
    const travel = Math.sqrt(this.tvx * this.tvx + this.tvz * this.tvz);
    let pathYaw = travel > 0.3 ? Math.atan2(this.tvx, this.tvz) : yawPred;
    let lead = travel * tStance * GAIT.landLead * (1 - GAIT.turnShorten * turning);
    if (Math.abs(wrap(pathYaw - yawPred)) > Math.PI / 2) {
      pathYaw += Math.PI;
      lead = -lead;
    }
    // ahead along the path, but beside the hips as the body faces, so a strafe steps sideways and not in a line
    const facing = travel > 0.3 ? yawPred : pathYaw;
    const sn = Math.sin(facing);
    const cs = Math.cos(facing);
    const lat = foot.side * (GAIT.spread + 0.045 * (this.crouch || 0)) * s;
    foot.tx = x + this.tvx * tRem + Math.sin(pathYaw) * lead + cs * lat;
    foot.tz = z + this.tvz * tRem + Math.cos(pathYaw) * lead - sn * lat;
    // left of the other foot for the left foot, right for the right
    const gap = GAIT.footGap * s;
    const across = ((foot.tx - other.ax) * cs - (foot.tz - other.az) * sn) * foot.side;
    if (!other.swing && across < gap) {
      foot.tx += cs * foot.side * (gap - across);
      foot.tz -= sn * foot.side * (gap - across);
    }
    foot.ty = ground(owner, foot.tx, foot.tz);
    foot.tyaw = yawPred + this.hipYaw + foot.side * GAIT.toeOut;
    const strike = GAIT.heelStrike * g * (1 - run * 0.5);
    ankleAt(foot.tx, foot.ty, foot.tz, foot.tyaw, strike, HEEL, s, _v);
    foot.ex = _v.x;
    foot.ey = _v.y;
    foot.ez = _v.z;

    // Walking, the ankle rises highest early in the swing (the knee folding up behind) and sinks back to its landing
    // height well before the heel strike; running, the heel flicks up high behind the body
    const e = lerp(w * w * (3 - 2 * w), smooth(0.06, 1, w), run);
    const eY = lerp(smooth(0, 0.75, w), e, run);
    const sdx = foot.ex - foot.lx;
    const sdz = foot.ez - foot.lz;
    const stepLen = Math.sqrt(sdx * sdx + sdz * sdz);
    const clearance = (0.022 + 0.042 * Math.min(1, stepLen / (1.2 * s))) * s * (1 - run) + run * (0.27 + 0.1 * this.sprint) * s * (1 - 0.6 * Math.abs(Math.sin(this.moveAngle / 2)))
      + Math.max(0, foot.ty - foot.lground) * 1.15;
    const bump = lerp(Math.sin(Math.PI * Math.pow(Math.min(1, w / 0.85), 0.75)), Math.sin(Math.PI * Math.pow(w, 0.6)), run);
    foot.ax = lerp(foot.lx, foot.ex, e);
    foot.ay = lerp(foot.ly, foot.ey, eY) + clearance * bump;
    foot.az = lerp(foot.lz, foot.ez, e);
    // swing round the planted foot rather than through it
    const pass = ((foot.ax - other.ax) * cs - (foot.az - other.az) * sn) * foot.side;
    const along = Math.abs((foot.ax - other.ax) * sn + (foot.az - other.az) * cs);
    if (!other.swing && pass < gap) {
      const out = (gap - pass) * Math.sin(Math.PI * w) * (1 - smooth(0.12 * s, 0.3 * s, along));
      foot.ax += cs * foot.side * out;
      foot.az -= sn * foot.side * out;
    }
    // the foot hangs from the shin after toe-off, comes level by mid-swing and lifts its toes for the heel strike
    foot.pitch = foot.lpitch * (1 - smooth(0, 0.7, w)) + strike * smooth(0.45, 1, w) - 0.1 * g * Math.sin(Math.PI * w) * (1 - run);
    foot.toe = foot.ltoe * (1 - smooth(0, 0.3, w));
    foot.swingYaw = foot.lyaw + wrap(foot.tyaw - foot.lyaw) * e;
    foot.contact = Math.max(0.25 * (1 - smooth(0, 0.2, w)), smooth(0.82, 1, w));
  }

  setPelvisRotation() {
    qY(_qPelvis, this.yaw + this.pelvisYaw + this.hipYaw);
    const leap = this.airWeight * 0.22 * smooth(1, 7, this.speed) * Math.cos(this.moveAngle);
    _qPelvis.multiply(qZ(_q, this.pelvisRoll + this.bank)).multiply(qX(_q, this.pelvisTilt + leap));
  }

  // Hip joint relative to the pelvis joint (out.y < 0: the hips are below it)
  hipOffset(i, out) {
    const j = this.bind;
    return out.copy(j[LIMB.thigh[i]]).sub(j[BONE.PELVIS]).multiplyScalar(this.s).applyQuaternion(_qPelvis);
  }

  // Joint `child` of a bone rotated by q whose joint `parent` is at parentPos
  jointFrom(parent, child, q, parentPos, out) {
    const j = this.bind;
    return out.copy(j[child]).sub(j[parent]).multiplyScalar(this.s).applyQuaternion(q).add(parentPos);
  }

  writeBone(b, q, p) {
    const s = this.s;
    _v2.copy(this.bind[b]).applyQuaternion(q).multiplyScalar(s);
    const o = b * 8;
    const a = this.pose;
    a[o] = q.x;
    a[o + 1] = q.y;
    a[o + 2] = q.z;
    a[o + 3] = q.w;
    a[o + 4] = p.x - _v2.x;
    a[o + 5] = p.y - _v2.y;
    a[o + 6] = p.z - _v2.z;
    a[o + 7] = s;
  }

  // Foot at `ankle` rotated by qFoot, toes bent by `toeBend` (+ down) at the ball of the foot
  writeFoot(i, ankle, qFoot, toeBend) {
    this.writeBone(LIMB.foot[i], qFoot, ankle);
    this.jointFrom(LIMB.foot[i], LIMB.toe[i], qFoot, ankle, _v);
    _q2.copy(qFoot).multiply(qX(_q, toeBend));
    this.writeBone(LIMB.toe[i], _q2, _v);
  }

  // Bone rotation whose +Y points `up` (from the child joint to this one) and +Z towards `front`
  basis(up, front, out) {
    _by.copy(up).normalize();
    _bz.copy(front).addScaledVector(_by, -front.dot(_by));
    if (_bz.lengthSq() < 1e-8) _bz.set(0, 0, 1).addScaledVector(_by, -_by.z);
    _bz.normalize();
    _bx.crossVectors(_by, _bz);
    _m.makeBasis(_bx, _by, _bz);
    return out.setFromRotationMatrix(_m);
  }

  /**
   * Two-bone IK from `root` towards `target`, the middle joint bending towards `pole`. Writes both bones (+Z towards
   * `front`, then turned back by the limb's bind-pose tilt about Z) and returns the end joint reached (in _ankle).
   */
  limb(upper, lower, root, target, l1, l2, pole, front, tilt = 0) {
    _dir.subVectors(target, root);
    const length = _dir.length();
    _dir.divideScalar(length || 1);
    const dist = Math.max(Math.abs(l1 - l2) + 1e-3, Math.min((l1 + l2) * 0.9999, length));
    _bend.copy(pole).addScaledVector(_dir, -pole.dot(_dir));
    if (_bend.lengthSq() < 1e-8) _bend.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    _bend.normalize();
    const cosA = (l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist);
    _knee.copy(root).addScaledVector(_dir, l1 * cosA).addScaledVector(_bend, l1 * Math.sqrt(Math.max(0, 1 - cosA * cosA)));
    _ankle.copy(root).addScaledVector(_dir, dist);
    this.basis(_v2.subVectors(root, _knee), front, _qUpper);
    if (tilt) _qUpper.multiply(qZ(_q, -tilt));
    this.writeBone(upper, _qUpper, root);
    this.basis(_v2.subVectors(_knee, _ankle), front, _q2);
    if (tilt) _q2.multiply(qZ(_q, -tilt));
    this.writeBone(lower, _q2, _knee);
    return _ankle;
  }

  // Leg from the hip to the ankle target, knee towards the foot's heading
  solveLeg(i, hip, ankleTarget, footYaw) {
    const s = this.s;
    _pole.set(Math.sin(footYaw) + Math.sin(this.yaw), 0, Math.cos(footYaw) + Math.cos(this.yaw));
    _front.set(Math.sin(footYaw), 0, Math.cos(footYaw)).addScaledVector(_pole, 0.5);
    return this.limb(LIMB.thigh[i], LIMB.shin[i], hip, ankleTarget, THIGH * s, SHIN * s, _pole, _front);
  }

  // Grounded escape animation, independent of the walking gait and evaluated only for visible people.
  solveDive(time, groundY) {
    const s = this.s;
    const poses = this.fallBack ? FALL_BACK_POSES : DIVE_POSES;
    let frame = 0;
    while (frame < poses.length - 2 && time > poses[frame + 1][0]) frame++;
    const a = poses[frame];
    const b = poses[frame + 1];
    const t = smooth(a[0], b[0], time);
    const key = (k) => lerp(a[k], b[k], t);
    const pitch = key(2);
    const footPitch = key(12);
    const footClearance = ANKLE_H * Math.cos(footPitch) + 0.208 * Math.sin(footPitch);
    // a point given in the escape frame (metres before scaling), on the ground under the person
    const local = (out, lx, ly, lz) => {
      out.set(lx, ly, lz).multiplyScalar(s).applyQuaternion(_qRoot);
      out.x += this.x;
      out.y += groundY;
      out.z += this.z;
      return out;
    };
    qY(_qRoot, this.yaw);
    _qPelvis.copy(_qRoot).multiply(qX(_q, pitch));
    _pelvis.set(this.x, groundY + key(1) * s, this.z);
    this.pelvisY = _pelvis.y;
    this.writeBone(BONE.PELVIS, _qPelvis, _pelvis);
    _qChest.copy(_qRoot).multiply(qX(_q, key(3)));
    this.writeBone(BONE.CHEST, _qChest, this.jointFrom(BONE.PELVIS, BONE.CHEST, _qPelvis, _pelvis, _chest));
    _qa.copy(_qRoot).multiply(qX(_q, key(4)));
    this.writeBone(BONE.HEAD, _qa, this.jointFrom(BONE.CHEST, BONE.HEAD, _qChest, _chest, _v));
    _front.set(0, 0, 1).applyQuaternion(_qChest);

    for (let i = 0; i < 2; i++) {
      const side = SIDES[i];
      this.jointFrom(BONE.CHEST, LIMB.upperArm[i], _qChest, _chest, _shoulder);
      local(_target, side * key(7), key(5), key(6));
      _pole.set(side * 0.9, 0.25, -0.5).applyQuaternion(_qRoot);
      this.limb(LIMB.upperArm[i], LIMB.forearm[i], _shoulder, _target, UPPER_ARM * s, (FOREARM + 0.07) * s, _pole, _front, side * ARM_BIND_ABDUCTION);

      this.jointFrom(BONE.PELVIS, LIMB.thigh[i], _qPelvis, _pelvis, _hip);
      local(_target, side * GAIT.spread, Math.max(footClearance, key(8 + i * 2)), key(9 + i * 2));
      // Knees fold towards the chest, then tuck beneath the hips for the rise. A little outward bend keeps
      // the knees clear of the pavement when the body is lying flat.
      _pole.set(side * 0.45 * Math.sin(pitch), -0.2 * Math.sin(pitch), Math.cos(pitch)).applyQuaternion(_qRoot);
      const ankle = this.limb(LIMB.thigh[i], LIMB.shin[i], _hip, _target, THIGH * s, SHIN * s, _pole, _front);
      this.writeFoot(i, ankle, _qa.copy(_qRoot).multiply(qX(_q, footPitch)), 0);
    }
  }

  // Bones of the whole body from the feet, pelvis and gait state (world space)
  solve() {
    const s = this.s;
    const g = this.gait;
    const run = this.run;
    const yaw = this.yaw;
    const idle = 1 - g;
    this.setPelvisRotation();
    _pelvis.set(this.x + Math.cos(yaw) * this.sway, this.pelvisY, this.z - Math.sin(yaw) * this.sway);
    this.writeBone(BONE.PELVIS, _qPelvis, _pelvis);

    // Chest counter-rotates against the pelvis and leans into the walk; the head stays level, looking ahead (and into
    // turns), or around now and then standing
    const breathe = Math.sin(this.time * 1.7) * 0.014 * idle;
    const struck = this.time - this.hitAt;
    const flinch = struck < HIT_SECONDS ? Math.sin((Math.PI * struck) / HIT_SECONDS) * 0.5 * this.hitSide : 0;
    const raise = this.aim * this.aimPitch;
    const blade = this.weapon ? HOLDS[this.longGun ? 'long' : 'pistol'].blade * this.aim : 0;
    const landed = this.sinceLanding < LAND_SECONDS ? this.squash * Math.sin((Math.PI * this.sinceLanding) / LAND_SECONDS) : 0;
    _qChest.copy(_qPelvis)
      .multiply(qY(_q, -1.75 * this.pelvisYaw - this.hipYaw - blade))
      .multiply(qX(_q, 0.015 + 0.03 * g + 0.11 * run + 0.1 * this.sprint + 0.2 * landed + breathe - flinch - 0.35 * raise))
      .multiply(qZ(_q, -0.8 * this.pelvisRoll));
    this.writeBone(BONE.CHEST, _qChest, this.jointFrom(BONE.PELVIS, BONE.CHEST, _qPelvis, _pelvis, _chest));
    const look = Math.sin(this.time * 0.37 + this.seed) * 0.25 * idle * idle;
    qY(_qa, yaw + this.headTurn + look * (1 - this.aim)).multiply(qX(_q, 0.05 - 0.1 * run - 1.3 * flinch - 0.7 * raise));
    this.writeBone(BONE.HEAD, _qa, this.jointFrom(BONE.CHEST, BONE.HEAD, _qChest, _chest, _v));

    // Arms swing against the legs, a little behind them (elbows bend more on the forward swing, ~90 degrees running)
    const swingAmp = this.armSwing * g * (0.45 + 0.5 * run + 0.25 * this.sprint);
    const air = this.airWeight;
    // The right arm first: the left hand goes to what the right one holds
    for (let i = 1; i >= 0; i--) {
      const side = SIDES[i];
      // in the air the arms go out to balance, the one opposite the leading knee forward
      const balance = this.airPose.armUp * (i === this.leadFoot ? -0.5 : 1.2);
      const flex = lerp(0.06 - side * this.arm * swingAmp + idle * 0.02, balance, air);
      const abduction = lerp(0.1 + (this.girth - 1) * 0.35 + run * 0.08, this.airPose.armOut, air);
      this.jointFrom(BONE.CHEST, LIMB.upperArm[i], _qChest, _chest, _shoulder);
      _qUpper.copy(_qChest).multiply(qZ(_q, side * (abduction - ARM_BIND_ABDUCTION))).multiply(qX(_q, -flex));
      this.writeBone(LIMB.upperArm[i], _qUpper, _shoulder);
      const elbow = lerp(0.2 + 0.55 * Math.max(0, flex) + 0.1 * g + run * 1.25, 0.55, air);
      this.jointFrom(LIMB.upperArm[i], LIMB.forearm[i], _qUpper, _shoulder, _v);
      this.writeBone(LIMB.forearm[i], _q2.copy(_qUpper).multiply(qX(_q, -elbow)), _v);
      if (this.punch >= 0 && !this.weapon) this.throwPunch(i);
      else this.holdWeapon(i, _v, _q2);
    }

    // Legs: IK to the ankles, then the feet & toes
    for (let i = 0; i < 2; i++) {
      const foot = this.feet[i];
      const footYaw = foot.swing ? foot.swingYaw : foot.yaw;
      this.jointFrom(BONE.PELVIS, LIMB.thigh[i], _qPelvis, _pelvis, _hip);
      const ankle = this.solveLeg(i, _hip, _target.set(foot.ax, foot.ay, foot.az), footYaw);
      this.writeFoot(i, ankle, qY(_qa, footYaw).multiply(qX(_q, foot.pitch)), foot.toe);
    }
  }

  // The arm of the walk, taken over by the weapon: the right hand carries it (low ready, or raised along the aim) and
  // the left goes to where that leaves the foregrip, or the magazine while reloading. The weapon is then put where the
  // right palm really is. `elbow` and `qFore` are the swinging arm just written.
  holdWeapon(i, elbow, qFore) {
    const s = this.s;
    const side = SIDES[i];
    const hand = (FOREARM + 0.07) * s;
    const right = i === 1;
    _natural.set(side * Math.sin(ARM_BIND_ABDUCTION), -Math.cos(ARM_BIND_ABDUCTION), 0).multiplyScalar(hand).applyQuaternion(qFore).add(elbow);
    const id = this.weapon;
    if (right) {
      this.gunRoll = 0;
      this.gripPos.copy(_natural);
      if (!id) {
        this.gunYaw = this.yaw;
        this.gunPitch = 1.2;
        this.gunPos.copy(_natural);
        return;
      }
    } else if (!id || (!this.longGun && this.aim < 0.01 && this.reload < 0)) return;

    const points = WEAPON_POINTS[id];
    this.jointFrom(BONE.CHEST, LIMB.upperArm[i], _qChest, _chest, _shoulder);
    _pole.set(side * 0.75, -0.75, -0.3).applyQuaternion(_qChest);
    _front.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    if (right) {
      this.weaponTarget(_gripT);
      this.gripPos.copy(this.limb(LIMB.upperArm[i], LIMB.forearm[i], _shoulder, _gripT, UPPER_ARM * s, hand, _pole, _front, side * ARM_BIND_ABDUCTION));
      _gunQ.setFromEuler(_euler.set(this.gunPitch, this.gunYaw, this.gunRoll, 'YXZ'));
      this.gunPos.fromArray(points.grip).applyQuaternion(_gunQ).negate().add(this.gripPos);
      return;
    }
    _gunQ.setFromEuler(_euler.set(this.gunPitch, this.gunYaw, this.gunRoll, 'YXZ'));
    _support.fromArray(points.support).applyQuaternion(_gunQ).add(this.gunPos);
    if (this.reload >= 0) {
      const way = reloadHand(this.reload);
      _support.lerp(_mag.fromArray(points.magazine).applyQuaternion(_gunQ).add(this.gunPos), way.magazine);
      _mag.set(0.08, -0.06, 0.16).multiplyScalar(s).applyQuaternion(_qPelvis).add(_pelvis);
      _support.lerp(_mag, way.belt);
    }
    _target.lerpVectors(_natural, _support, this.longGun || this.reload >= 0 ? 1 : this.aim);
    this.limb(LIMB.upperArm[i], LIMB.forearm[i], _shoulder, _target, UPPER_ARM * s, hand, _pole, _front, side * ARM_BIND_ABDUCTION);
  }

  // Guard up, and the punching arm out along the heading and in towards the middle
  throwPunch(i) {
    const s = this.s;
    const side = SIDES[i];
    const out = i === this.punchHand ? punchReach(this.punch) : 0;
    this.jointFrom(BONE.CHEST, LIMB.upperArm[i], _qChest, _chest, _shoulder);
    _pole.set(side * 0.75, -0.75, -0.3).applyQuaternion(_qChest);
    _front.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    const ahead = (0.24 + 0.32 * out) * s;
    const across = side * 0.14 * out * s;
    _target.set(
      _shoulder.x + Math.sin(this.yaw) * ahead - Math.cos(this.yaw) * across,
      _shoulder.y + (-0.06 + 0.08 * out) * s,
      _shoulder.z + Math.cos(this.yaw) * ahead + Math.sin(this.yaw) * across
    );
    const hand = this.limb(LIMB.upperArm[i], LIMB.forearm[i], _shoulder, _target, UPPER_ARM * s, (FOREARM + 0.07) * s, _pole, _front, side * ARM_BIND_ABDUCTION);
    // A knife goes with the right hand
    if (i === 1) {
      this.gripPos.copy(hand);
      this.gunPos.copy(hand);
      this.gunYaw = this.yaw;
      this.gunPitch = 0;
    }
  }

  // Where the right palm goes with a weapon, and how the weapon lies (gunYaw, gunPitch, gunRoll)
  weaponTarget(out) {
    const s = this.s;
    const hold = HOLDS[this.longGun ? 'long' : 'pistol'];
    const aim = this.aim;
    for (let k = 0; k < 5; k++) _hold[k] = lerp(hold.carry[k], hold.aim[k], aim);
    let ahead = _hold[0];
    let across = _hold[1];
    let up = _hold[2];
    // raised, the whole hold swings about the shoulders with the aim
    const swing = this.aimPitch * aim;
    const cp = Math.cos(swing);
    const sp = Math.sin(swing);
    [ahead, up] = [ahead * cp - up * sp, ahead * sp + up * cp];
    const busy = this.reload >= 0 ? Math.sin(Math.PI * clamp01(this.reload)) : 0;
    const sprinting = this.sprint * (1 - aim);
    ahead -= 0.035 * this.kick + 0.02 * busy;
    up -= 0.22 * this.draw + 0.02 * busy;
    across += 0.02 * sprinting;
    // walking, a low-carried weapon rides with the step; a lone hand swings with the arm
    const stride = this.arm * this.gait * (1 - aim);
    if (!this.longGun) ahead += stride * 0.2;
    else up += 0.012 * Math.abs(stride);
    this.gunYaw = this.yaw + _hold[3] + 0.2 * sprinting;
    this.gunPitch = lerp(hold.carry[4], -this.aimPitch, aim) - 0.1 * this.kick + 0.9 * this.draw - 0.25 * busy;
    this.gunRoll = -0.6 * busy;
    // from the middle of the shoulders, which move with the chest (lean, crouch, bob)
    _anchor.set(0, shoulderJoint(this.female)[1] - this.bind[BONE.CHEST].y, 0).multiplyScalar(s).applyQuaternion(_qChest).add(_chest);
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    return out.set(
      _anchor.x + (sin * ahead - cos * across) * s,
      _anchor.y + up * s,
      _anchor.z + (cos * ahead + sin * across) * s
    );
  }

  /** Puts a weapon model in the right hand, its grip in the palm (weapon-models.js). */
  hold(weapon) {
    weapon.position.copy(this.gunPos);
    weapon.rotation.set(this.gunPitch, this.gunYaw, this.gunRoll, 'YXZ');
  }
  /**
   * Getting into or out of a car: `car` (Object3D) is its frame, `k` 0 standing at the driver's door .. 1 sat at the
   * wheel. The door is on the car's left (+X).
   */
  drive(car, k) {
    const s = this.s;
    this.gait = this.run = 0;
    car.updateWorldMatrix(true, false);
    car.matrixWorld.decompose(_rootPos, _qRoot, _v);
    const toWorld = (local) => local.applyQuaternion(_qRoot).add(_rootPos);
    const t = smooth(0, 1, k);
    const { door, seat, wheel, floor } = CAR_SEAT;
    // Standing faces the car, sat faces the road; the hips dip as they slide in
    qY(_qa, lerp(-Math.PI / 2, 0, t)).premultiply(_qRoot);
    _qPelvis.copy(_qa).multiply(qX(_q, -0.12 * t));
    toWorld(_pelvis.set(lerp(door, seat.x, t), lerp(PELVIS_Y * s, seat.y, t), lerp(seat.z, seat.z - 0.05, t)));
    this.writeBone(BONE.PELVIS, _qPelvis, _pelvis);
    _qChest.copy(_qPelvis).multiply(qX(_q, 0.06 + 0.3 * Math.sin(Math.PI * t)));
    this.writeBone(BONE.CHEST, _qChest, this.jointFrom(BONE.PELVIS, BONE.CHEST, _qPelvis, _pelvis, _chest));
    this.writeBone(BONE.HEAD, _qa, this.jointFrom(BONE.CHEST, BONE.HEAD, _qChest, _chest, _v));
    _fwd.set(0, 0, 1).applyQuaternion(_qa);
    this.yaw = Math.atan2(_fwd.x, _fwd.z);
    for (let i = 0; i < 2; i++) {
      const side = SIDES[i];
      this.jointFrom(BONE.CHEST, LIMB.upperArm[i], _qChest, _chest, _shoulder);
      toWorld(_target.set(
        lerp(door - 0.05, seat.x + side * wheel.half, t),
        lerp(0.82 * s, wheel.y, t),
        lerp(seat.z - side * 0.24, wheel.z, t)
      ));
      _pole.set(side * 0.7, -0.8, -0.3).applyQuaternion(_qa);
      const palm = this.limb(LIMB.upperArm[i], LIMB.forearm[i], _shoulder, _target, UPPER_ARM * s, (FOREARM + 0.07) * s, _pole, _fwd, side * ARM_BIND_ABDUCTION);
      // whatever the right hand holds goes in with it
      if (side < 0) this.gunPos.copy(this.gripPos.copy(palm));
      toWorld(_target.set(
        lerp(door, seat.x + side * 0.12, t),
        lerp(ANKLE_H * s, floor.y, t) + 0.25 * Math.sin(Math.PI * t) * (side > 0 ? 0.3 : 1),
        lerp(seat.z - side * 0.11, floor.z, t)
      ));
      this.jointFrom(BONE.PELVIS, LIMB.thigh[i], _qPelvis, _pelvis, _hip);
      const ankle = this.solveLeg(i, _hip, _target, this.yaw);
      this.writeFoot(i, ankle, _q2.copy(_qa), 0);
    }
    this.placed = false;
  }

  /**
   * Riding a bicycle: `root` (Object3D) is the bike frame (pose in its parent's space, e.g. the scene), `crank` the
   * pedal crank angle. Seat, bars and bottom bracket in the frame's space (metres, +Z forward). `k` under 1 is on the
   * way there from standing beside it on `from` (1: +X): hands to the bars, the near leg over the frame, hips onto the
   * saddle, feet to the pedals.
   */
  ride(root, crank, { seat, bars, gripHalf = 0.22, bracket, crankLength = 0.17 }, k = 1, from = 1) {
    const s = this.s;
    this.gait = 0;
    this.run = 0;
    root.updateWorldMatrix(true, false);
    root.matrixWorld.decompose(_rootPos, _qRoot, _v);
    const toWorld = (local) => local.applyQuaternion(_qRoot).add(_rootPos);
    const hands = smooth(0, 0.3, k), over = smooth(0.15, 0.65, k), hips = smooth(0.35, 0.75, k), feet = smooth(0.7, 1, k);
    const stand = from * 0.7;

    // Pelvis on the saddle, leaning forward; chest further forward, head up looking ahead
    qX(_qPelvis, lerp(0.14 * hands, 0.42, hips)).premultiply(_qRoot);
    toWorld(_pelvis.set(lerp(stand, 0, hips), lerp(PELVIS_Y * s, seat.y + 0.055 * s, hips), lerp(seat.z + 0.12, seat.z + 0.03, hips)));
    this.writeBone(BONE.PELVIS, _qPelvis, _pelvis);
    _qChest.copy(_qPelvis).multiply(qX(_q, 0.2 * hands));
    this.writeBone(BONE.CHEST, _qChest, this.jointFrom(BONE.PELVIS, BONE.CHEST, _qPelvis, _pelvis, _chest));
    _qa.copy(_qRoot).multiply(qX(_q, -0.12));
    this.jointFrom(BONE.CHEST, BONE.HEAD, _qChest, _chest, _v);
    this.writeBone(BONE.HEAD, _qa, _v);
    this.headPosition = (this.headPosition || new THREE.Vector3()).copy(_v);
    this.headQuaternion = (this.headQuaternion || new THREE.Quaternion()).copy(_qa);

    // Hands on the grips (elbows out & down, the arms' front kept towards the bike's front), feet on the pedals
    // (knees over the feet)
    _fwd.set(0, 0, 1).applyQuaternion(_qRoot);
    this.yaw = Math.atan2(_fwd.x, _fwd.z);
    for (let i = 0; i < 2; i++) {
      const side = SIDES[i];
      this.jointFrom(BONE.CHEST, LIMB.upperArm[i], _qChest, _chest, _shoulder);
      toWorld(_target.set(
        lerp(stand + side * 0.24, side * gripHalf, hands),
        lerp(0.82 * s, bars.y + 0.02, hands),
        lerp(seat.z + 0.12, bars.z - 0.07, hands)
      ));
      _pole.set(side * 0.6, -1, -0.4).applyQuaternion(_qRoot);
      this.limb(LIMB.upperArm[i], LIMB.forearm[i], _shoulder, _target, UPPER_ARM * s, (FOREARM + 0.07) * s, _pole, _fwd, side * ARM_BIND_ABDUCTION);

      // pedals go round bottom, back, top, front as `crank` grows (pedalling forwards)
      const a = crank + (i === 0 ? 0 : Math.PI);
      const footPitch = (0.16 + 0.16 * Math.cos(a) - 0.1 * Math.sin(a)) * feet;
      qX(_q2, footPitch);
      // ball of the foot on the pedal: ankle = pedal - R * (ball offset from the ankle)
      _v2.set(0, TOE_JOINT.y * s - 0.012, TOE_JOINT.z * s * 0.85).applyQuaternion(_q2);
      _target.set(side * 0.1, bracket.y - Math.cos(a) * crankLength, bracket.z - Math.sin(a) * crankLength).sub(_v2);
      if (k < 1) {
        // Until then on the ground: the near leg swings up over the back of the frame, the other holds the weight
        const near = side !== from;
        const ground = near ? lerp(stand - from * 0.1, -from * 0.26, over) : lerp(stand + from * 0.1, from * 0.26, hips);
        const swing = near ? Math.sin(Math.PI * over) : 0;
        _target.set(
          lerp(ground, _target.x, feet),
          lerp(ANKLE_H * s + swing * 1.02, _target.y, feet),
          lerp(seat.z + 0.12 - swing * 0.45, _target.z, feet)
        );
      }
      toWorld(_target);
      this.jointFrom(BONE.PELVIS, LIMB.thigh[i], _qPelvis, _pelvis, _hip);
      const ankle = this.solveLeg(i, _hip, _target, this.yaw);
      this.writeFoot(i, ankle, _qa.copy(_qRoot).multiply(qX(_q, footPitch)), 0);
    }
  }
}
export { BONE as PERSON_BONES, CAR_SEAT, buildPersonGeometry, createPersonMaterial, PersonCrowd, PersonRig, PEDESTRIAN_DIVE_DURATION };
