// Skyline Roam's map as the engine asks for it (engine/shooter/world/define-world.js).
import { defineWorld } from '../../../engine/shooter/world/define-world.js';
import { defineVehicles } from '../../../engine/shooter/vehicles/define-vehicle.js';
import { ISLAND_BOUNDS, blockAt, getIslandBoundsAtZ } from './city-config.js';
import { cityUniforms, createContactShadowMaterial } from './tsl-materials.js';
import { bryantParkLawn } from './landmarks.js';
import { streetGround } from './ground-surfaces.js';
import {
  BICYCLE_HANDLING, CAR_HANDLING, SPAWN_Z, createCarEntity, createCyclistEntity, createHelicopterEntity, carHull,
  createParkedBike, createParkedCar, createParkedHelicopter
} from './vehicle-entities.js';

const vehicles = defineVehicles({
  car: { kind: 'car', seats: 4, handling: CAR_HANDLING, spawnTags: ['street'], create: createCarEntity, createParked: createParkedCar, hull: carHull },
  cyclist: { kind: 'bike', seats: 1, handling: BICYCLE_HANDLING, spawnTags: ['street'], create: createCyclistEntity, createParked: createParkedBike },
  helicopter: { kind: 'heli', seats: 2, handling: {}, spawnTags: ['rooftop'], create: createHelicopterEntity, createParked: createParkedHelicopter }
});

/**
 * What every body stands on, on foot or on wheels: the surface drawn under it (lawn, plaza, median), else the raised
 * city block, else the road. The same answer for the player, the crews and the landing helicopter.
 */
function groundHeight(x, z) {
  // Bryant Park's Great Lawn (west of the New York Public Library, 40th-42nd St) is a landmark's own mesh
  const lawn = bryantParkLawn;
  if (lawn && x > lawn.minX && x < lawn.maxX && z > lawn.minZ && z < lawn.maxZ) return lawn.top;
  return streetGround.at(x, z) ?? (blockAt(x, z) ? ISLAND_BOUNDS.sidewalkHeight : 0.0);
}

export const NEW_YORK_WORLD = defineWorld({
  bounds: ISLAND_BOUNDS,
  groundHeight,
  shoreAt: getIslandBoundsAtZ ?? null,
  spawns: { person: { x: -11.6, z: SPAWN_Z + 12 } },
  vehicles,
  startMode: 'person',
  shadowMaterial: createContactShadowMaterial,
  glow: () => cityUniforms?.uInteriorGlow?.value ?? 0.48,
  groundMinZ: 30,
  airMinZ: -6000
});
