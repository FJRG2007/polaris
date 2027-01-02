import { paneAt } from './glass.js';

// A car as two convex solids in its own frame (+Z ahead): the body up to the belt, and the glasshouse with its raked
// windshield and rear glass and leaning sides, so a round lands on the metal or the glass it would really meet.
const CAR_HULL = Object.freeze({
  halfWidth: 0.93, front: 2.2, rear: -2.25, floor: 0.25, belt: 0.95, roof: 1.45, rail: 0.62,
  cowl: 0.82, roofFront: -0.02, roofRear: -1.12, deck: -1.86
});

const _solids = new WeakMap();

// Each plane is [nx, ny, nz, k], unit normal: inside where n . p <= k. `at` is a point on it, as (x, y, z).
function plane(nx, ny, nz, x, y, z) {
  const length = Math.hypot(nx, ny, nz);
  return [nx / length, ny / length, nz / length, (nx * x + ny * y + nz * z) / length];
}

function hullSolids(h) {
  let solids = _solids.get(h);
  if (solids) return solids;
  solids = [{
    surface: 'metal',
    planes: [
      plane(1, 0, 0, h.halfWidth, 0, 0), plane(-1, 0, 0, -h.halfWidth, 0, 0),
      plane(0, 0, 1, 0, 0, h.front), plane(0, 0, -1, 0, 0, h.rear),
      plane(0, 1, 0, 0, h.belt, 0), plane(0, -1, 0, 0, h.floor, 0)
    ]
  }];
  if (h.roof > h.belt) {
    const rise = h.roof - h.belt;
    const side = h.halfWidth - 0.05;
    solids.push({
      surface: 'glass',
      planes: [
        plane(0, 1, 0, 0, h.roof, 0), plane(0, -1, 0, 0, h.belt, 0),
        plane(0, h.cowl - h.roofFront, rise, 0, h.belt, h.cowl), plane(0, h.roofRear - h.deck, -rise, 0, h.belt, h.deck),
        plane(rise, side - h.rail, 0, side, h.belt, 0), plane(-rise, side - h.rail, 0, -side, h.belt, 0)
      ]
    });
  }
  _solids.set(h, solids);
  return solids;
}

/** Where a ray enters a convex solid nearer than `max`: { distance, plane } or null (also when it starts inside). */
function rayConvex(ox, oy, oz, dx, dy, dz, planes, max) {
  let near = 0, far = max, entry = null;
  for (const side of planes) {
    const [nx, ny, nz, k] = side;
    const towards = nx * dx + ny * dy + nz * dz;
    const room = k - (nx * ox + ny * oy + nz * oz);
    if (Math.abs(towards) < 1e-9) {
      if (room < 0) return null;
      continue;
    }
    const t = room / towards;
    if (towards > 0) far = Math.min(far, t);
    else if (t > near) {
      near = t;
      entry = side;
    }
    if (near > far) return null;
  }
  return entry && near < max ? { distance: near, plane: entry } : null;
}

/**
 * The nearest vehicle along the ray: { distance, normal, surface, hole, vehicle } or null. `vehicles`:
 * [{ x, y?, z, heading, hull? }].
 */
function castVehicles(origin, dir, maxDistance, vehicles) {
  let best = maxDistance;
  let found = null;
  for (const vehicle of vehicles) {
    const cos = Math.cos(vehicle.heading), sin = Math.sin(vehicle.heading);
    const rx = origin.x - vehicle.x, rz = origin.z - vehicle.z;
    const ox = cos * rx - sin * rz, oz = sin * rx + cos * rz, oy = origin.y - (vehicle.y ?? 0);
    const dx = cos * dir.x - sin * dir.z, dz = sin * dir.x + cos * dir.z;
    const hull = vehicle.hull ?? CAR_HULL;
    for (const { planes, surface } of hullSolids(hull)) {
      const hit = rayConvex(ox, oy, oz, dx, dir.y, dz, planes, best);
      if (!hit) continue;
      best = hit.distance;
      const [nx, ny, nz] = hit.plane;
      // Holes stay on glass and the flanks; the nose and tail are raked away from their flat stand-ins
      found = {
        distance: best, surface, vehicle, hole: surface === 'glass' || Math.abs(nx) > 0.9,
        normal: { x: cos * nx + sin * nz, y: ny, z: -sin * nx + cos * nz }
      };
      if (surface === 'glass') found.pane = paneAt(ox + dx * best, oz + dz * best, nx, hull);
    }
  }
  return found;
}

export { CAR_HULL, castVehicles };
