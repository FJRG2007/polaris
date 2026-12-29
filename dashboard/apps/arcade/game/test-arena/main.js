// A second game on the shooter engine, as small as one gets: a flat square with walls. Not listed in the library and
// not built; the tests boot it to keep the engine honest about what a game has to supply.
import * as THREE from 'three/webgpu';
import english from './messages.json';
import { configureShooter } from '../../engine/shooter/config.js';
import { createShooterGame } from '../../engine/shooter/game.js';
import { setFallbackCatalog } from '../../engine/shooter/i18n.js';
import { practiceMode } from '../../engine/shooter/modes/wanted.js';
import { defineWorld } from '../../engine/shooter/world/define-world.js';
import { ARENA_THEME } from './theme.js';

const HALF = 40;
const wall = (minX, maxX, minZ, maxZ) => ({ minX, maxX, minY: 0, maxY: 3, minZ, maxZ });
const WALLS = [
  wall(-HALF - 1, HALF + 1, -HALF - 1, -HALF), wall(-HALF - 1, HALF + 1, HALF, HALF + 1),
  wall(-HALF - 1, -HALF, -HALF, HALF), wall(HALF, HALF + 1, -HALF, HALF)
];

export function startArena({ scene = new THREE.Scene(), canvas, mode = practiceMode, onImpact } = {}) {
  configureShooter({ storagePrefix: 'arena' });
  setFallbackCatalog(english);
  const world = defineWorld({
    bounds: { minX: -HALF, maxX: HALF, minZ: -HALF, maxZ: HALF },
    groundHeight: () => 0,
    spawns: { person: { x: 0, z: 10 } },
    surfaceAt: () => 'sand'
  });
  return createShooterGame({ scene, canvas, world, theme: ARENA_THEME, mode, colliders: WALLS, onImpact });
}
