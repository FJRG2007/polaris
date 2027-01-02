// The battle royale's drop and safe zone as plain data: a bus flies over the play area, each player jumps when they
// like, falls, opens a parachute and lands, and a circle closes in. Pure, so it is tested without a scene.

export const DROP = Object.freeze({
  height: 180, half: 280, seconds: 18, earliest: 2,
  fall: 32, dive: 18, glide: 7, openAt: 65, steerFall: 18, steerGlide: 13
});

/** Where the bus is `t` seconds in, crossing `center` towards +x. */
export function busAt(center, t) {
  const share = Math.min(1, Math.max(0, t / DROP.seconds));
  return { x: center.x - DROP.half + share * DROP.half * 2, y: DROP.height, z: center.z, done: share >= 1 };
}

export const createDiver = (center) => ({ phase: 'bus', x: center.x - DROP.half, y: DROP.height, z: center.z });

/**
 * One step for somebody dropping. `input`: { jump (pressed this step), x, z (steering, unit length at most),
 * dive (0..1, head down: falls faster) };
 * `ground(x, z, y)` is what is under them. Returns the diver.
 */
export function stepDiver(diver, dt, t, center, input, ground) {
  if (diver.phase === 'landed') return diver;
  if (diver.phase === 'bus') {
    const bus = busAt(center, t);
    Object.assign(diver, { x: bus.x, y: bus.y, z: bus.z });
    if ((input.jump && t >= DROP.earliest) || bus.done) diver.phase = 'fall';
    return diver;
  }
  // The parachute opens by itself near what is below, or sooner on a second press
  if (diver.phase === 'fall' && (input.jump || diver.y - ground(diver.x, diver.z, diver.y) <= DROP.openAt)) diver.phase = 'glide';
  const gliding = diver.phase === 'glide';
  const steer = gliding ? DROP.steerGlide : DROP.steerFall;
  diver.x += (input.x ?? 0) * steer * dt;
  diver.z += (input.z ?? 0) * steer * dt;
  diver.dive = gliding ? 0 : Math.min(1, Math.max(0, input.dive ?? 0));
  diver.y -= (gliding ? DROP.glide : DROP.fall + diver.dive * DROP.dive) * dt;
  const under = ground(diver.x, diver.z, diver.y);
  if (diver.y <= under) Object.assign(diver, { y: under, phase: 'landed' });
  return diver;
}

// Seconds into the match at which each circle is reached, and its radius
export const ZONE_STAGES = Object.freeze([
  Object.freeze({ at: 0, r: 320 }), Object.freeze({ at: 90, r: 320 }), Object.freeze({ at: 140, r: 160 }),
  Object.freeze({ at: 190, r: 160 }), Object.freeze({ at: 230, r: 70 }), Object.freeze({ at: 270, r: 70 }),
  Object.freeze({ at: 320, r: 15 })
]);
/** Health a second lost outside the circle. */
export const ZONE_DAMAGE = 4;

/** The circle `t` seconds in: { r, closing, in } with `in` the seconds until it next moves (or stops). */
export function zoneAt(t) {
  for (let i = 1; i < ZONE_STAGES.length; i++) {
    const from = ZONE_STAGES[i - 1], to = ZONE_STAGES[i];
    if (t >= to.at) continue;
    const share = (t - from.at) / (to.at - from.at);
    return { r: from.r + (to.r - from.r) * share, closing: from.r !== to.r, in: to.at - t };
  }
  return { r: ZONE_STAGES.at(-1).r, closing: false, in: 0 };
}
