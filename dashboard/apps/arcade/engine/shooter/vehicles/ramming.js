// What a vehicle does to somebody standing in its way, kept free of the scene so it can be checked on its own.

// Slower than this (m/s) a vehicle only nudges: people step aside
const RAM_SPEED = 3;
// Share of the vehicle's speed somebody leaves with, and the push out to the side they were caught on
const CARRY = 0.9;
const SIDE_PUSH = 2.5;
// A body's own half width on top of the vehicle's footprint
const BODY = 0.3;
// Metres a vehicle may have come since the last look and still have gone through everything between
const MOST_TRAVEL = 4;
// Half width and half length of what is ridden
const HITBOX = Object.freeze({
  car: Object.freeze({ halfWidth: 0.86, halfLength: 2.18 }),
  cyclist: Object.freeze({ halfWidth: 0.3, halfLength: 0.85 })
});

/** Where `point` is in the vehicle's own frame, and how far it came along its heading since (`px`, `pz`). */
function inFrame(vehicle, point) {
  const fx = Math.sin(vehicle.heading), fz = Math.cos(vehicle.heading);
  const dx = point.x - vehicle.x, dz = point.z - vehicle.z;
  const travel = vehicle.px === undefined ? 0 : (vehicle.x - vehicle.px) * fx + (vehicle.z - vehicle.pz) * fz;
  return { fx, fz, ahead: dx * fx + dz * fz, aside: dx * fz - dz * fx, travel: Math.abs(travel) > MOST_TRAVEL ? 0 : travel };
}

/** Whether `point` is within `tolerance` metres of the ground the vehicle's box covered on its last move. */
function sweptNear(vehicle, point, { halfWidth, halfLength }, tolerance = 0) {
  const { ahead, aside, travel } = inFrame(vehicle, point);
  const margin = BODY + tolerance;
  return Math.abs(aside) <= halfWidth + margin
    && ahead <= halfLength + margin + Math.max(0, -travel) && ahead >= -halfLength - margin - Math.max(0, travel);
}

/**
 * Whether the vehicle `{ x, z, heading, speed, px?, pz? }` runs into somebody at `point` (which may move, `vx`, `vz`),
 * and what that does to them: `{ vx, vz, speed }` in metres a second, or null for a miss. Its box is tried over the
 * whole way from (`px`, `pz`), so nobody is skipped between two frames. `size` is its half width and half length.
 */
function ramHit(vehicle, point, { halfWidth, halfLength }) {
  const speed = Math.abs(vehicle.speed ?? 0);
  if (speed < RAM_SPEED) return null;
  const { fx, fz, ahead, aside, travel } = inFrame(vehicle, point);
  const lead = Math.sign(vehicle.speed);
  // Running from it at its own pace is not being run over
  if (speed - ((point.vx ?? 0) * fx + (point.vz ?? 0) * fz) * lead < RAM_SPEED) return null;
  // Only the end that leads: at it now, or passed by it on this move
  const along = ahead * lead;
  if (Math.abs(aside) > halfWidth + BODY || along > halfLength + BODY || along + Math.abs(travel) < 0) return null;
  const side = (aside < 0 ? -1 : 1) * SIDE_PUSH;
  const carried = vehicle.speed * CARRY;
  return { vx: fx * carried + fz * side, vz: fz * carried - fx * side, speed };
}

export { HITBOX, RAM_SPEED, ramHit, sweptNear };
