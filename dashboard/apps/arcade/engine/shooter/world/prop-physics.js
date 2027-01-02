// Loose street things a vehicle shoves about: simple physics on the ground plane, free of the scene so it can be checked.

export const PROP_KINDS = Object.freeze({
  bin: Object.freeze({ radius: 0.34, mass: 1, height: 1 }),
  cone: Object.freeze({ radius: 0.24, mass: 0.6, height: 0.75 }),
  bench: Object.freeze({ radius: 0.7, mass: 2.5, height: 0.9 })
});

const GRAVITY = 14.5;
const FRICTION = 2.4;  // 1/s the slide dies away on the ground
const TIP_SPEED = 4;   // m/s of knock that puts a thing over
const REST = 0.05;

export function createProp(kind, x, z, rot = 0) {
  return { kind, x, z, rot, y: 0, vx: 0, vz: 0, vy: 0, spin: 0, tilt: 0, tiltTo: 0, fallTo: 0, moving: false };
}

/**
 * A vehicle `{ x, z, heading, speed, halfWidth, halfLength }` against a prop: moves it clear of the body and sends it
 * off. Returns whether they touched.
 */
export function pushProp(prop, vehicle) {
  const { radius, mass } = PROP_KINDS[prop.kind];
  const fx = Math.sin(vehicle.heading), fz = Math.cos(vehicle.heading);
  const dx = prop.x - vehicle.x, dz = prop.z - vehicle.z;
  const ahead = dx * fx + dz * fz;
  const aside = dx * fz - dz * fx;
  const deepAlong = vehicle.halfLength + radius - Math.abs(ahead);
  const deepAcross = vehicle.halfWidth + radius - Math.abs(aside);
  if (deepAlong <= 0 || deepAcross <= 0) return false;
  // Out the shortest way
  const along = deepAlong < deepAcross;
  const sign = (along ? ahead : aside) < 0 ? -1 : 1;
  const nx = (along ? fx : fz) * sign, nz = (along ? fz : -fx) * sign;
  const depth = along ? deepAlong : deepAcross;
  prop.x += nx * depth;
  prop.z += nz * depth;
  const speed = vehicle.speed ?? 0;
  const closing = (fx * nx + fz * nz) * speed;
  const knock = Math.max(0.6, closing) / Math.max(1, mass * 0.7);
  prop.vx = nx * knock + fx * speed * 0.3 / mass;
  prop.vz = nz * knock + fz * speed * 0.3 / mass;
  prop.spin = (aside < 0 ? -1 : 1) * Math.min(6, Math.abs(speed) * 0.5 / mass);
  prop.moving = true;
  if (knock > TIP_SPEED) {
    prop.vy = Math.min(3.5, knock * 0.2);
    prop.tiltTo = Math.PI / 2;
    prop.fallTo = Math.atan2(nx, nz);
  }
  return true;
}

/** One frame of a thing in motion. `ground(x, z)` is the height it rests at and `blocked(x, z)` a wall in its way. */
export function stepProp(prop, dt, ground, blocked) {
  if (!prop.moving) return;
  const x = prop.x + prop.vx * dt, z = prop.z + prop.vz * dt;
  if (blocked(x, z)) {
    prop.vx *= -0.3;
    prop.vz *= -0.3;
  } else {
    prop.x = x;
    prop.z = z;
  }
  const floor = ground(prop.x, prop.z);
  prop.vy -= GRAVITY * dt;
  prop.y += prop.vy * dt;
  const landed = prop.y <= floor;
  if (landed) {
    prop.y = floor;
    prop.vy = 0;
    const left = Math.exp(-FRICTION * dt);
    prop.vx *= left;
    prop.vz *= left;
    prop.spin *= left;
  }
  prop.rot += prop.spin * dt;
  prop.tilt += (prop.tiltTo - prop.tilt) * Math.min(1, dt * 7);
  prop.moving = !landed || Math.hypot(prop.vx, prop.vz) > REST || Math.abs(prop.tiltTo - prop.tilt) > 0.01;
}
