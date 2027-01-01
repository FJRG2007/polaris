// The colliders by ground cell, so a sight line or a step far from the player costs what is near it, not the whole map.

import { lineOfSight } from '../combat/hit-resolution.js';

const CELL = 40;

function eachCell(minX, minZ, maxX, maxZ, visit) {
  for (let i = Math.floor(minX / CELL); i <= Math.floor(maxX / CELL); i++) {
    for (let j = Math.floor(minZ / CELL); j <= Math.floor(maxZ / CELL); j++) visit(`${i},${j}`);
  }
}

export class ColliderGrid {
  constructor(colliders) {
    this.size = colliders.length;
    this.cells = new Map();
    for (const c of colliders) {
      // A box without a finite footprint would never finish being filed
      if (![c.minX, c.maxX, c.minZ, c.maxZ].every(Number.isFinite)) continue;
      eachCell(c.minX, c.minZ, c.maxX, c.maxZ, (key) => {
        const cell = this.cells.get(key);
        if (cell) cell.push(c);
        else this.cells.set(key, [c]);
      });
    }
  }

  query(minX, minZ, maxX, maxZ) {
    const found = new Set();
    eachCell(minX, minZ, maxX, maxZ, (key) => {
      for (const c of this.cells.get(key) ?? []) found.add(c);
    });
    return [...found];
  }

  /** Whether somebody standing at (x, z) would be inside a building or a wall. */
  blocked(x, z) {
    return this.query(x - 0.3, z - 0.3, x + 0.3, z + 0.3).some((c) => (c.maxY ?? Infinity) > 1 && (c.minY ?? 0) < 1.5
      && x > c.minX - 0.3 && x < c.maxX + 0.3 && z > c.minZ - 0.3 && z < c.maxZ + 0.3);
  }

  sees(a, b) {
    return lineOfSight(a, b, this.query(Math.min(a.x, b.x), Math.min(a.z, b.z), Math.max(a.x, b.x), Math.max(a.z, b.z)));
  }
}
