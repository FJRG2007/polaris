// What a vehicle does to somebody standing in its way, kept free of the scene so it can be checked on its own.

// Slower than this (m/s) a vehicle only nudges: people step aside
const RAM_SPEED = 3;
// Share of the vehicle's speed somebody leaves with, and the push out to the side they were caught on
const CARRY = 0.9;
const SIDE_PUSH = 2.5;

/**
 * Whether the vehicle `{ x, z, heading, speed }` runs into somebody at `point`, and what that does to them:
 * `{ vx, vz, speed }` in metres a second, or null for a miss. `size` is the vehicle's half width and half length.
 */
function ramHit(vehicle, point, { halfWidth, halfLength }) {
  const speed = Math.abs(vehicle.speed ?? 0);
  if (speed < RAM_SPEED) return null;
  const fx = Math.sin(vehicle.heading), fz = Math.cos(vehicle.heading);
  const dx = point.x - vehicle.x, dz = point.z - vehicle.z;
  const ahead = dx * fx + dz * fz;
  const aside = dx * fz - dz * fx;
  // A body's own width on top of the vehicle's footprint, and only at the end that is leading
  if (Math.abs(aside) > halfWidth + 0.3 || Math.abs(ahead) > halfLength + 0.3 || ahead * vehicle.speed < 0) return null;
  const side = (aside < 0 ? -1 : 1) * SIDE_PUSH;
  const travel = vehicle.speed * CARRY;
  return { vx: fx * travel + fz * side, vz: fz * travel - fx * side, speed };
}

export { RAM_SPEED, ramHit };
