// A vehicle as data. `create(controller)` builds its entity (meshes and state); how it drives is `handling`.

const KINDS = new Set(['car', 'bike', 'heli']);

/**
 * @param {Record<string, { kind: 'car'|'bike'|'heli', seats: number, handling: object, spawnTags: string[],
 *   create: (controller: object) => object }>} vehicles by player mode
 */
export function defineVehicles(vehicles) {
  for (const [mode, vehicle] of Object.entries(vehicles)) {
    if (!KINDS.has(vehicle.kind)) throw new Error(`${mode}: unknown vehicle kind ${vehicle.kind}`);
    if (!Number.isInteger(vehicle.seats) || vehicle.seats < 1) throw new Error(`${mode}: seats must be a whole number`);
    if (typeof vehicle.create !== 'function') throw new Error(`${mode}: create must be a function`);
    if (!Array.isArray(vehicle.spawnTags)) throw new Error(`${mode}: spawnTags must be a list`);
  }
  return Object.freeze({ ...vehicles });
}
