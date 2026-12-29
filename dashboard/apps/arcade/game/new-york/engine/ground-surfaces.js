// The flat surfaces drawn above the street that something can stand on (park
// lawns, paved plazas, medians), indexed by cell so that every body on foot can
// ask for the one under it every frame.

const CELL = 64;
const key = (ix, iz) => `${ix},${iz}`;

function inside(poly, x, z) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) hit = !hit;
  }
  return hit;
}

function createSurfaceIndex() {
  const cells = new Map();
  return {
    add(poly, height) {
      const xs = poly.map((p) => p.x), zs = poly.map((p) => p.z);
      const surface = { poly, height };
      for (let ix = Math.floor(Math.min(...xs) / CELL); ix <= Math.floor(Math.max(...xs) / CELL); ix++) {
        for (let iz = Math.floor(Math.min(...zs) / CELL); iz <= Math.floor(Math.max(...zs) / CELL); iz++) {
          let list = cells.get(key(ix, iz));
          if (!list) cells.set(key(ix, iz), (list = []));
          list.push(surface);
        }
      }
    },
    /** The highest surface under (x, z), or null where none was registered. */
    at(x, z) {
      let height = null;
      for (const s of cells.get(key(Math.floor(x / CELL), Math.floor(z / CELL))) ?? []) {
        if ((height === null || s.height > height) && inside(s.poly, x, z)) height = s.height;
      }
      return height;
    },
    clear() {
      cells.clear();
    }
  };
}

// The city's own, written by city-grid.js as it draws and read by every body that stands on it
const streetGround = createSurfaceIndex();

export { createSurfaceIndex, streetGround };
