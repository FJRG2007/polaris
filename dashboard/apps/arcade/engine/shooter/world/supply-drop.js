// The supply drop's clock and fall: a crate under a balloon comes down now and then, at a spot that can be walked to.

export const DROP = Object.freeze({
  first: 45,        // seconds into play
  interval: 120,    // between one drop's end and the next
  height: 90,       // metres it appears at
  speed: 6,         // metres a second on the way down
  minDistance: 40,
  maxDistance: 120,
  lifetime: 90      // seconds it waits on the ground
});

export function createDropSchedule(now = 0) {
  return { nextAt: now + DROP.first, drop: null };
}

/** A spot on open ground around `center`, or null. */
export function pickDropSpot({ center, blocked, inside = () => true, random = Math.random, attempts = 20 }) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const angle = random() * Math.PI * 2;
    const distance = DROP.minDistance + random() * (DROP.maxDistance - DROP.minDistance);
    const x = center.x + Math.sin(angle) * distance;
    const z = center.z + Math.cos(angle) * distance;
    // A few metres clear all round, so it never lands against a wall it cannot be opened from
    if (inside(x, z) && [[0, 0], [2, 0], [-2, 0], [0, 2], [0, -2]].every(([dx, dz]) => !blocked(x + dx, z + dz))) return { x, z };
  }
  return null;
}

/** Opened or expired: the next one is scheduled. */
export function takeDrop(schedule, now) {
  schedule.drop = null;
  schedule.nextAt = now + DROP.interval;
}

/**
 * One frame. Returns 'announce' when a new drop appears, 'landed' when it touches down, 'gone' when nobody took it.
 * `spot()` says where the next one goes.
 */
export function updateDrop(schedule, now, dt, spot) {
  const drop = schedule.drop;
  if (!drop) {
    if (now < schedule.nextAt) return null;
    const at = spot();
    if (!at) {
      schedule.nextAt = now + 5;
      return null;
    }
    schedule.drop = { x: at.x, z: at.z, height: DROP.height, landedAt: null };
    return 'announce';
  }
  if (drop.landedAt === null) {
    drop.height = Math.max(0, drop.height - DROP.speed * dt);
    if (drop.height > 0) return null;
    drop.landedAt = now;
    return 'landed';
  }
  if (now - drop.landedAt <= DROP.lifetime) return null;
  takeDrop(schedule, now);
  return 'gone';
}
