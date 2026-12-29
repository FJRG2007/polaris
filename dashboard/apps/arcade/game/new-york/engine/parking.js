// Where Skyline Roam's vehicles stand: cars along the curbs the traffic's lanes leave free, bicycles at racks on the
// sidewalk, and the helicopter on its pad. The same places every visit, worked out from the road network.
import * as THREE from 'three/webgpu';

/** Room a parked car's centre keeps from the curb, and its side from the nearest lane's traffic (m). */
const FROM_CURB = 1.1;
const CAR_HALF_WIDTH = 0.86;
const LANE_HALF_WIDTH = 0.85;
/** Clear of the corners, where the traffic turns. */
const FROM_CORNER = 11;
const CAR_EVERY = 14;
const CAR_CHANCE = 0.32;
const RACK_EVERY = 6;
const RACK_BIKES = 3;

// The curb is mostly private cars, in the colors New York's are
const PARKED_LOOKS = [
  ['sedan', 0x15171b], ['sedan', 0xe8e9ea], ['sedan', 0x8d939b], ['sedan', 0x1d4f8c], ['sedan', 0x8e1f24],
  ['suv', 0x15171b], ['suv', 0xe8e9ea], ['suv', 0x5b6168], ['suv', 0x1f4d37], ['minivan', 0x8d939b],
  ['pickup', 0x8e1f24], ['van', 0xe8e9ea], ['taxi', 0xffbe14]
].map(([body, color]) => Object.freeze({ body, color }));

/** A steady value in [0, 1) for a pair of whole numbers. */
function chance(a, b) {
  const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return v - Math.floor(v);
}

/**
 * @param {object[]} edges  the road network's directed edges (road-network.js)
 * @param {(x: number, z: number, radius: number, sidewalk: boolean) => boolean} clear  whether a place is free
 * @returns {{ mode: 'car'|'cyclist', x: number, z: number, heading: number, look?: object }[]}
 */
function parkingSpots(edges, clear) {
  const spots = [];
  const add = (mode, edge, s, offset, look) => {
    const x = edge.sx + edge.dx * s + edge.rx * offset, z = edge.sz + edge.dz * s + edge.rz * offset;
    const heading = Math.atan2(edge.dx, edge.dz);
    const half = mode === 'car' ? 2.3 : 0.9;
    const sidewalk = mode !== 'car';
    // Both ends and the middle: a footprint may cut across either
    for (const along of [-half, 0, half]) {
      if (!clear(x + edge.dx * along, z + edge.dz * along, mode === 'car' ? 0.9 : 0.35, sidewalk)) return;
    }
    spots.push(look ? { mode, x, z, heading, look } : { mode, x, z, heading });
  };
  edges.forEach((edge, i) => {
    if (!edge.lanes?.length || !Number.isFinite(edge.len) || edge.len < 2 * FROM_CORNER) return;
    // Only the right-hand curb: the other one is the edge running the other way
    const outer = Math.max(...edge.lanes);
    const curb = edge.half - FROM_CURB;
    if (curb - CAR_HALF_WIDTH >= outer + LANE_HALF_WIDTH) {
      for (let k = 0, s = FROM_CORNER; s <= edge.len - FROM_CORNER; k++, s += CAR_EVERY) {
        if (chance(i, k) < CAR_CHANCE) add('car', edge, s, curb, PARKED_LOOKS[Math.floor(chance(k, i) * PARKED_LOOKS.length)]);
      }
    }
    if (i % RACK_EVERY === 0) {
      for (let k = 0; k < RACK_BIKES; k++) {
        const s = edge.len / 2 + (k - (RACK_BIKES - 1) / 2) * 2.3;
        add('cyclist', edge, s, edge.half + 1.1);
      }
    }
  });
  return spots;
}

/** The helicopter's pad: a dark disc with a yellow ring and an H. */
function createHelipad(x, y, z) {
  const pad = new THREE.Group();
  pad.name = 'Helipad';
  const deck = new THREE.MeshStandardNodeMaterial({ color: 0x2b2f35, roughness: 0.9 });
  const paint = new THREE.MeshStandardNodeMaterial({ color: 0xffd21e, roughness: 0.6 });
  const disc = new THREE.Mesh(new THREE.CircleGeometry(5.6, 40).rotateX(-Math.PI / 2), deck);
  const ring = new THREE.Mesh(new THREE.RingGeometry(4.6, 5, 48).rotateX(-Math.PI / 2), paint);
  disc.position.y = 0.02;
  ring.position.y = 0.035;
  pad.add(disc, ring);
  for (const [px, width, depth] of [[-1.3, 0.55, 3.6], [1.3, 0.55, 3.6], [0, 2.1, 0.55]]) {
    const bar = new THREE.Mesh(new THREE.PlaneGeometry(width, depth).rotateX(-Math.PI / 2), paint);
    bar.position.set(px, 0.035, 0);
    pad.add(bar);
  }
  for (const mesh of pad.children) mesh.receiveShadow = true;
  pad.position.set(x, y, z);
  return pad;
}

export { PARKED_LOOKS, createHelipad, parkingSpots };
