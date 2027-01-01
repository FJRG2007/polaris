// What a vehicle can take: knocks by how fast it was going, rounds, and the fire that finishes it off.

export const VEHICLE_HEALTH = 100;
// Metres a second a knock has to be over to leave a mark
const SAFE_SPEED = 6;
const PER_SPEED = 3;
const SMOKE_AT = 60;
const FIRE_AT = 25;
const BURN = 4; // a second, once alight

export const conditionOf = (vehicle) => vehicle.condition ?? VEHICLE_HEALTH;

export const impactDamage = (speed) => Math.max(0, Math.round((speed - SAFE_SPEED) * PER_SPEED));

export function hurtVehicle(vehicle, amount) {
  if (amount > 0) vehicle.condition = Math.max(0, conditionOf(vehicle) - amount);
}

/** 'ok', 'smoke', 'fire' or 'wreck'. */
export function stageOf(vehicle) {
  const left = conditionOf(vehicle);
  return left <= 0 ? 'wreck' : left <= FIRE_AT ? 'fire' : left <= SMOKE_AT ? 'smoke' : 'ok';
}

/** A burning vehicle burns on; true when it is time for it to blow up. */
export function burn(vehicle, dt) {
  if (stageOf(vehicle) === 'fire') hurtVehicle(vehicle, BURN * dt);
  return stageOf(vehicle) === 'wreck';
}
