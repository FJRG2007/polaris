// The chests, ammo boxes and supply drop as they stand in the city: the ones around the player are built from their
// cells (combat/loot.js), the rest do not exist. Opening one hands back what it holds.

import * as THREE from 'three/webgpu';
import { AMMO_BOXES, CELL, cellContent, rollAmmoBox, rollChest } from '../combat/loot.js';
import { createDropSchedule, pickDropSpot, takeDrop, updateDrop } from './supply-drop.js';

const RANGE = 2;       // cells each way around the player
const REACH = 2.4;     // metres from which something opens

const CHEST_LOOKS = {
  common: { body: 0x8a5a2b, trim: 0xd9a441, glow: 0x000000, scale: 1 },
  rare: { body: 0x23407a, trim: 0x8fd6ff, glow: 0x123a66, scale: 1.2 }
};

export class LootField {
  /**
   * @param {object} deps
   * @param {THREE.Object3D} deps.root
   * @param {Record<string, object>} deps.weapons
   * @param {(x: number, z: number) => boolean} deps.blocked
   * @param {(x: number, z: number) => number} deps.ground
   */
  constructor({ root, weapons, blocked, ground }) {
    this.weapons = weapons;
    this.blocked = blocked;
    this.ground = ground;
    this.group = new THREE.Group();
    this.group.name = 'Loot';
    root.add(this.group);
    this.materials = new Map();
    this.box = new THREE.BoxGeometry(1, 1, 1);
    this.balloon = new THREE.SphereGeometry(2.4, 16, 12);
    // A shaft of light over the drop, to be seen from across the map
    this.beam = new THREE.CylinderGeometry(0.5, 0.5, 60, 10, 1, true);
    this.beamMaterial = new THREE.MeshBasicNodeMaterial({ color: 0xffb020, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    this.reset();
  }

  /** The same chests as the host's, with what has been opened already gone. */
  mirror(now, seed, opened) {
    this.reset(now, seed);
    for (const key of opened) this.opened.add(key);
  }

  /** Where a chest, box or drop of this key stands, whether or not it is built here, or null. */
  spot(key) {
    if (key === 'drop') return this.schedule.drop;
    const [i, j] = key.split(',').map(Number);
    if (!Number.isInteger(i) || !Number.isInteger(j) || this.opened.has(key)) return null;
    return cellContent(i, j, this.seed);
  }

  /** Somebody opened it: gone from here too. */
  markOpened(key) {
    if (key === 'drop') {
      this.dropGone(this.schedule.now ?? 0);
      return;
    }
    const cell = this.cells.get(key);
    if (cell) this.group.remove(cell.mesh);
    this.cells.set(key, null);
    this.opened.add(key);
  }

  /** The host's supply drop, falling here as there. */
  dropAt({ x, z, height }) {
    this.schedule.drop = { x, z, height, landedAt: null };
    if (!this.dropMesh) {
      this.dropMesh = this.buildDrop();
      this.group.add(this.dropMesh);
      this.announced = true;
    }
  }

  dropGone(now) {
    if (!this.schedule.drop) return;
    takeDrop(this.schedule, now);
    if (this.dropMesh) this.group.remove(this.dropMesh);
    this.dropMesh = null;
  }

  /** A new match: everything closed again, in new places. */
  reset(now = 0, seed = 1 + Math.floor(Math.random() * 100000)) {
    this.seed = seed;
    this.cells = new Map(); // key -> { item, mesh } | null
    this.opened = new Set();
    this.at = null;
    this.group.clear();
    this.schedule = createDropSchedule(now);
    this.dropMesh = null;
  }

  material(color, emissive = 0x000000) {
    const key = `${color}:${emissive}`;
    if (!this.materials.has(key)) this.materials.set(key, new THREE.MeshStandardNodeMaterial({ color, emissive, roughness: 0.7, metalness: 0.1 }));
    return this.materials.get(key);
  }

  part(parent, material, [w, h, d], [x, y, z]) {
    const mesh = new THREE.Mesh(this.box, material);
    mesh.scale.set(w, h, d);
    mesh.position.set(x, y, z);
    parent.add(mesh);
  }

  buildChest(type) {
    const look = CHEST_LOOKS[type];
    const chest = new THREE.Group();
    const body = this.material(look.body, look.glow);
    const trim = this.material(look.trim, look.glow);
    this.part(chest, body, [1, 0.45, 0.6], [0, 0.23, 0]);
    this.part(chest, body, [1, 0.22, 0.6], [0, 0.57, 0]);
    this.part(chest, trim, [1.04, 0.07, 0.64], [0, 0.46, 0]);
    for (const x of [-0.34, 0.34]) this.part(chest, trim, [0.08, 0.7, 0.64], [x, 0.35, 0]);
    this.part(chest, trim, [0.14, 0.16, 0.06], [0, 0.43, 0.32]);
    chest.scale.setScalar(look.scale);
    return chest;
  }

  buildAmmoBox(kind) {
    const box = new THREE.Group();
    this.part(box, this.material(AMMO_BOXES[kind].color), [0.55, 0.32, 0.34], [0, 0.16, 0]);
    this.part(box, this.material(0x1c2025), [0.58, 0.07, 0.37], [0, 0.34, 0]);
    this.part(box, this.material(0x1c2025), [0.2, 0.05, 0.08], [0, 0.4, 0]);
    return box;
  }

  buildDrop() {
    const drop = new THREE.Group();
    const gold = this.material(0xffb020, 0x5a3600);
    this.part(drop, this.material(0x9a6b34), [1.6, 1.3, 1.6], [0, 0.65, 0]);
    for (const y of [0.1, 1.2]) this.part(drop, gold, [1.68, 0.14, 1.68], [0, y, 0]);
    // The balloon and its cords, gone once the crate is down
    const rig = new THREE.Group();
    const balloon = new THREE.Mesh(this.balloon, this.material(0xd8362a, 0x3a0a05));
    balloon.position.y = 6;
    rig.add(balloon);
    for (const [x, z] of [[-0.7, -0.7], [0.7, -0.7], [-0.7, 0.7], [0.7, 0.7]]) this.part(rig, this.material(0x2a2a2a), [0.04, 3, 0.04], [x, 2.8, z]);
    const beam = new THREE.Mesh(this.beam, this.beamMaterial);
    beam.position.y = 38;
    drop.add(rig, beam);
    drop.userData.rig = rig;
    return drop;
  }

  /**
   * One frame: builds what the player has come near, drops what they left, and lets the supply drop fall. Returns the
   * drop's event ('announce', 'landed', 'gone') or null.
   */
  update(now, dt, player, inside) {
    const ci = Math.floor(player.x / CELL), cj = Math.floor(player.z / CELL);
    if (this.at !== `${ci},${cj}`) {
      this.at = `${ci},${cj}`;
      for (const [key, cell] of this.cells) {
        const [i, j] = key.split(',').map(Number);
        if (Math.abs(i - ci) <= RANGE && Math.abs(j - cj) <= RANGE) continue;
        if (cell) this.group.remove(cell.mesh);
        this.cells.delete(key);
      }
      for (let i = ci - RANGE; i <= ci + RANGE; i++) {
        for (let j = cj - RANGE; j <= cj + RANGE; j++) this.build(i, j);
      }
    }
    // A follower schedules no drop of its own: the host's is put here (dropAt) and only falls
    const waiting = this.remote && !this.schedule.drop;
    let event = waiting ? null : updateDrop(this.schedule, now, dt, () => pickDropSpot({ center: player, blocked: this.blocked, inside }));
    if (this.announced) {
      this.announced = false;
      event = 'announce';
    }
    this.schedule.now = now;
    const drop = this.schedule.drop;
    if (event === 'announce' && !this.dropMesh) {
      this.dropMesh = this.buildDrop();
      this.group.add(this.dropMesh);
    }
    if (drop && this.dropMesh) {
      this.dropMesh.position.set(drop.x, this.ground(drop.x, drop.z) + drop.height, drop.z);
      // Turning slowly on the way down
      this.dropMesh.rotation.y = drop.landedAt === null ? now * 0.3 : 0;
      this.dropMesh.userData.rig.visible = drop.landedAt === null;
    } else if (this.dropMesh) {
      this.group.remove(this.dropMesh);
      this.dropMesh = null;
    }
    return event;
  }

  build(i, j) {
    const key = `${i},${j}`;
    if (this.cells.has(key)) return;
    const item = this.opened.has(key) ? null : cellContent(i, j, this.seed);
    if (!item || this.blocked(item.x, item.z)) {
      this.cells.set(key, null);
      return;
    }
    const mesh = CHEST_LOOKS[item.type] ? this.buildChest(item.type) : this.buildAmmoBox(item.type);
    mesh.position.set(item.x, this.ground(item.x, item.z), item.z);
    mesh.rotation.y = item.heading;
    this.group.add(mesh);
    this.cells.set(key, { item, mesh });
  }

  /** What can be opened from `position`: { key, type, x, z } or null. */
  find(position) {
    const drop = this.schedule.drop;
    if (drop && drop.landedAt !== null && Math.hypot(drop.x - position.x, drop.z - position.z) < REACH + 0.8) {
      return { key: 'drop', type: 'drop', x: drop.x, z: drop.z };
    }
    for (const [key, cell] of this.cells) {
      if (cell && Math.hypot(cell.item.x - position.x, cell.item.z - position.z) < REACH) return { key, ...cell.item };
    }
    return null;
  }

  /** Opens a found thing: the items it holds, or an empty list when it is already gone. */
  open(found, now) {
    // A chest the host is asked for may stand too far from the host to be built there
    if (found.key !== 'drop' && !this.cells.get(found.key)) {
      const item = this.spot(found.key);
      if (!item) return [];
      this.opened.add(found.key);
      this.cells.set(found.key, null);
      return CHEST_LOOKS[item.type] ? rollChest(item.type, this.weapons) : [rollAmmoBox(item.type)];
    }
    if (found.key === 'drop') {
      if (!this.schedule.drop) return [];
      takeDrop(this.schedule, now);
      this.group.remove(this.dropMesh);
      this.dropMesh = null;
      return rollChest('drop', this.weapons);
    }
    const cell = this.cells.get(found.key);
    if (!cell) return [];
    this.group.remove(cell.mesh);
    this.cells.set(found.key, null);
    this.opened.add(found.key);
    return CHEST_LOOKS[cell.item.type] ? rollChest(cell.item.type, this.weapons) : [rollAmmoBox(cell.item.type)];
  }
}
