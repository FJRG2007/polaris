// What a game tells the engine about its map. Everything the player controller needs to stand, move and arrive on.
import * as THREE from 'three/webgpu';

/**
 * @typedef {object} World
 * @property {{ minX: number, maxX: number, minZ: number, maxZ: number, sidewalkHeight?: number }} bounds
 * @property {(x: number, z: number) => number} groundHeight  the surface a body stands on at (x, z)
 * @property {{ person: { x: number, z: number } }} spawns     where the player on foot starts
 * @property {Record<string, { create: Function, handling?: object }>} [vehicles]  by mode: car, cyclist, helicopter
 * @property {string} [startMode]                             'person' unless a vehicle is given
 * @property {((z: number) => { minX: number, maxX: number }) | null} [shoreAt]  a ground edge that varies along z
 * @property {(x: number, z: number) => string} [surfaceAt]   what a shot hits at (x, z), for the impact effects
 * @property {() => object} [shadowMaterial]                  the soft shadow under a body
 * @property {() => number} [glow]                            how lit the map's lamps are, 0 to 1
 * @property {number} [groundMinZ]                            how far inside minZ the ground stops
 * @property {number} [airMinZ]                               how far beyond minZ aircraft may go (negative)
 */

const plainShadow = () => new THREE.MeshBasicNodeMaterial({ color: 0x000000, transparent: true, opacity: 0.3, depthWrite: false });

/** Checks a world and fills in what a small one may leave out. */
export function defineWorld(world) {
  for (const key of ['minX', 'maxX', 'minZ', 'maxZ']) {
    if (!Number.isFinite(world?.bounds?.[key])) throw new Error(`world.bounds.${key} must be a number`);
  }
  if (typeof world.groundHeight !== 'function') throw new Error('world.groundHeight must be a function');
  if (!Number.isFinite(world.spawns?.person?.x) || !Number.isFinite(world.spawns.person.z)) {
    throw new Error('world.spawns.person needs x and z');
  }
  const startMode = world.startMode ?? 'person';
  const vehicles = world.vehicles ?? {};
  if (startMode !== 'person' && !vehicles[startMode]) throw new Error(`world.startMode ${startMode} has no vehicle`);
  return Object.freeze({
    shoreAt: null,
    surfaceAt: () => 'concrete',
    shadowMaterial: plainShadow,
    glow: () => 0,
    groundMinZ: 0,
    airMinZ: 0,
    ...world,
    startMode,
    vehicles
  });
}
