// One pass keeping people out of each other: player, other players, gunmen and passers-by as upright capsules.

export const BODY_RADIUS = 0.34;
const CELL = 1.5; // at least two radii
const SLIDE = 0.25; // share of the overlap each steps aside by, so two walking head on get past

/**
 * Moves overlapping `bodies` ({ x, z, radius, weight }) apart. The lighter one gives way; one with weight 0 (somebody
 * another browser moves) does not move at all.
 */
export function separate(bodies) {
  const cells = new Map();
  for (let i = 0; i < bodies.length; i++) {
    const a = bodies[i];
    const cx = Math.floor(a.x / CELL), cz = Math.floor(a.z / CELL);
    for (let x = cx - 1; x <= cx + 1; x++) {
      for (let z = cz - 1; z <= cz + 1; z++) {
        for (const b of cells.get((x + 32768) * 65536 + z) ?? []) part(b, a);
      }
    }
    const key = (cx + 32768) * 65536 + cz;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(a);
  }
}

function part(a, b) {
  const reach = a.radius + b.radius;
  let dx = b.x - a.x, dz = b.z - a.z;
  let distance = Math.hypot(dx, dz);
  const total = (a.weight > 0 ? 1 / a.weight : 0) + (b.weight > 0 ? 1 / b.weight : 0);
  if (distance >= reach || total === 0) return;
  if (distance < 1e-6) {
    dx = 1;
    dz = 0;
    distance = 1;
  }
  const nx = dx / distance, nz = dz / distance;
  const overlap = reach - Math.hypot(b.x - a.x, b.z - a.z);
  for (const [body, sign] of [[a, -1], [b, 1]]) {
    if (!(body.weight > 0)) continue;
    const share = 1 / body.weight / total;
    body.x += sign * (nx * overlap - nz * overlap * SLIDE) * share;
    body.z += sign * (nz * overlap + nx * overlap * SLIDE) * share;
  }
}
