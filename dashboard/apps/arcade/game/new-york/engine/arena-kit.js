// The arenas built of the city's own things (engine/shooter/world/arena-scenery.js): its facades on the buildings and
// walls, its sidewalk and road underfoot, its food carts where a map has a kiosk.
import * as THREE from 'three/webgpu';
import { createFoodCartParts } from './street-props.js';
import {
  createCurtainWallMaterial, createFacadeBoxes, createPreWarBuildingMaterial, createRoadSurfaceMaterial, createSidewalkMaterial
} from './tsl-materials.js';

const STONES = [
  { stoneColor: 0xd8ceb8, trimColor: 0x9e937f, seed: 11 },
  { stoneColor: 0x96553f, trimColor: 0x6b4132, seed: 23 },
  { stoneColor: 0xb3a48c, trimColor: 0x7d715c, seed: 37 }
];
// The maps walled in by glass rather than stone
const GLASS_EDGES = new Set(['court']);

export function createArenaKit() {
  let facades = 0;
  const stone = () => createPreWarBuildingMaterial({ ...STONES[facades % STONES.length], boxLocal: true });
  const glass = () => createCurtainWallMaterial({ boxLocal: true });
  return {
    /** A building of the city's, `y` its middle; `edge` says it walls the map `id` in. */
    building({ x, y, z, w, h, d }, { id, edge = false } = {}) {
      const glazed = edge ? GLASS_EDGES.has(id) : facades % 4 === 3;
      const material = glazed ? glass() : stone();
      facades++;
      return createFacadeBoxes(material, [{ x, y, z, w, h, d }]);
    },
    ground(id) {
      return id === 'yard' || id === 'docks' ? createRoadSurfaceMaterial() : createSidewalkMaterial();
    },
    /** A prop standing in an obstacle's footprint, or null to have it drawn plainly. */
    prop(kind, { w, d }) {
      if (kind !== 'kiosk') return null;
      const cart = new THREE.Group();
      for (const part of createFoodCartParts()) cart.add(new THREE.Mesh(part.geometry, part.material));
      // The cart is about 1.5 by 2.2, its umbrella wider
      cart.scale.set(w / 1.6, 1.15, d / 2.3);
      return cart;
    }
  };
}
