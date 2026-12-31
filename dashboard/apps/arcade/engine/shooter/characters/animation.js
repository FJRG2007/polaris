// What a body does with a weapon and in the air, as data and pure functions; the rig (pedestrians.js) poses it.

/**
 * Where the right hand's grip is and how the weapon lies, from the middle of the shoulders in the body's heading
 * (metres for a 1.75 m person: ahead, right, up) with the weapon's yaw (+ to the left) and pitch (+ muzzle down).
 * `carry` is the low ready, `aim` the weapon raised to the shoulder; `blade` turns the chest behind a long gun.
 */
export const HOLDS = Object.freeze({
  long: Object.freeze({
    carry: Object.freeze([0.18, 0.14, -0.3, 0.75, 0.38]),
    aim: Object.freeze([0.17, 0.07, -0.08, 0, 0]),
    blade: 0.45
  }),
  pistol: Object.freeze({
    carry: Object.freeze([0.2, 0.23, -0.42, 0.05, 0.85]),
    aim: Object.freeze([0.45, 0.05, -0.02, 0, 0]),
    blade: 0.12
  })
});

/** The left hand's way through a reload (`t` 0..1): how far to the magazine, and from there to the belt. */
export function reloadHand(t) {
  const at = (from, to) => {
    const x = Math.min(1, Math.max(0, (t - from) / (to - from)));
    return x * x * (3 - 2 * x);
  };
  return { magazine: at(0, 0.18) * (1 - at(0.78, 0.98)), belt: at(0.24, 0.45) * (1 - at(0.52, 0.72)) };
}

const LONG_FALL_SPEED = 8; // m/s down before a fall flails
const TAKEOFF_SECONDS = 0.12; // the push off the ground
export const LAND_SECONDS = 0.3; // the squash after touching down

/**
 * Which part of a jump a body is in, from whether it is on the ground, its vertical speed (m/s, + up), how long it has
 * been off the ground and how long since it touched down.
 */
export function jumpPhase({ grounded, vy, airTime = 0, sinceLanding = Infinity }) {
  if (grounded) return sinceLanding < LAND_SECONDS ? 'land' : 'ground';
  if (vy < 0) return vy < -LONG_FALL_SPEED ? 'longFall' : 'fall';
  return airTime < TAKEOFF_SECONDS ? 'takeoff' : 'rise';
}

/**
 * The legs in the air. For the leading and the trailing leg: how far ahead of the hip the ankle is and how far below it
 * (shares of the leg's length), then how far apart the feet are held (m), how far the arms go out (rad) and forward.
 */
export const AIR_POSES = Object.freeze({
  takeoff: Object.freeze({ lead: [0.26, 0.6], trail: [-0.18, 0.99], spread: 0.1, armOut: 0.45, armUp: 0.6 }),
  rise: Object.freeze({ lead: [0.34, 0.52], trail: [-0.3, 0.84], spread: 0.11, armOut: 0.75, armUp: 0.4 }),
  fall: Object.freeze({ lead: [0.28, 0.76], trail: [-0.18, 0.93], spread: 0.13, armOut: 0.95, armUp: 0.2 }),
  longFall: Object.freeze({ lead: [0.16, 0.78], trail: [-0.16, 0.86], spread: 0.22, armOut: 1.5, armUp: 0.7 })
});

/** How hard a landing from `speed` m/s down squashes the legs, 0..1. */
export const landingSquash = (speed) => Math.min(1, Math.max(0, (speed - 1.5) / 7));
