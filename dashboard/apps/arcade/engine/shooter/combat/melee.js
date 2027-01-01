// Fist fighting as data and pure functions: who a punch reaches, how a knockdown plays and how a civilian takes one.

export const MELEE = Object.freeze({
  reach: 1.8,        // metres from the player to the middle of whoever is struck
  facing: 0.5,       // cosine of the widest angle off the view a punch still lands at
  cooldown: 0.42,    // seconds between two punches
  thrown: 0.3,       // seconds the arm takes out and back
  combo: 1.2,        // seconds within which the next punch adds to the run
  finisher: 3,       // the punch of a run that puts somebody on the ground
  damage: 20,
  heavyDamage: 35,
  civilianDamage: 6  // what a passer-by's punch takes from the player
});

const FALL = 0.9; // seconds to go down, and to get up again
const LIE = 2.5;

/** The nearest of `candidates` ({ x, z }) a punch thrown from `from` along `forward` (flat, unit) reaches, or null. */
export function meleeTarget(from, forward, candidates) {
  let best = null, near = MELEE.reach;
  for (const c of candidates) {
    const dx = c.x - from.x, dz = c.z - from.z;
    const distance = Math.hypot(dx, dz);
    if (distance > near || (distance > 0.4 && (dx * forward.x + dz * forward.z) / distance < MELEE.facing)) continue;
    best = c;
    near = distance;
  }
  return best;
}

/** The pose time of somebody `elapsed` seconds after being knocked down: falls, lies, gets up; null once on their feet. */
export function knockPose(elapsed) {
  if (elapsed < FALL + LIE) return Math.min(FALL, elapsed);
  const rising = elapsed - FALL - LIE;
  return rising < FALL ? FALL - rising : null;
}

/** How far out the punching arm is, 0..1, `progress` (0..1) of the way through. */
export const punchReach = (progress) => Math.sin(Math.PI * Math.min(1, Math.max(0, progress)));

/** Whether the passer-by whose own number is `roll` (0..1) hits back instead of running. */
export const hitsBack = (roll) => roll < 0.3;
