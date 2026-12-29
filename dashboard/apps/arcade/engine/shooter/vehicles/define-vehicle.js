// A vehicle as data. `create(controller)` builds the body the player drives (meshes and state); how it drives is
// `handling`. `doors` are where a person stands to get in, in the body's own frame ([+x is the driver's side, +z
// ahead]), and `createParked(controller)`, if given, builds a cheap stand-in for one left standing on the map.

const KINDS = new Set(['car', 'bike', 'heli']);
const DOORS = { car: [[1.45, 0], [-1.45, 0]], bike: [[0.75, 0], [-0.75, 0]], heli: [[1.7, 0.9], [-1.7, 0.9]] };

/**
 * @param {Record<string, { kind: 'car'|'bike'|'heli', seats: number, handling: object, spawnTags: string[],
 *   create: (controller: object) => object, doors?: [number, number][],
 *   createParked?: (controller: object) => { mesh: object, set?: (look: object) => void } }>} vehicles by player mode
 */
export function defineVehicles(vehicles) {
  const out = {};
  for (const [mode, vehicle] of Object.entries(vehicles)) {
    if (!KINDS.has(vehicle.kind)) throw new Error(`${mode}: unknown vehicle kind ${vehicle.kind}`);
    if (!Number.isInteger(vehicle.seats) || vehicle.seats < 1) throw new Error(`${mode}: seats must be a whole number`);
    if (typeof vehicle.create !== 'function') throw new Error(`${mode}: create must be a function`);
    if (!Array.isArray(vehicle.spawnTags)) throw new Error(`${mode}: spawnTags must be a list`);
    out[mode] = Object.freeze({ doors: DOORS[vehicle.kind], ...vehicle });
  }
  return Object.freeze(out);
}
