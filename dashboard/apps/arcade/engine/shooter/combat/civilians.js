// Passers-by as targets: what of them a round can strike, what hurts them and what each one does about it.

import { HEALTH } from './balance.js';

export const CIVILIAN_HEALTH = HEALTH.passerby;

// share   how many of the crowd are like that
// range   metres they attack from, and `give` the distance past which they let it go
// damage  what one attack takes from the player; `every` the seconds between two; `chance` that it lands
export const NATURES = Object.freeze({
  flee: Object.freeze({ share: 0.6 }),
  fists: Object.freeze({ share: 0.2, range: 1.1, give: 12, damage: 6, every: 1.2, chance: 1 }),
  knife: Object.freeze({ share: 0.12, range: 1.1, give: 14, damage: 14, every: 1, chance: 1 }),
  pistol: Object.freeze({ share: 0.08, range: 9, give: 30, damage: 9, every: 1.5, chance: 0.4 })
});

/** What somebody whose own number is `roll` (0..1) does when hurt. */
export function natureFor(roll) {
  let left = roll;
  for (const [name, { share }] of Object.entries(NATURES)) {
    left -= share;
    if (left < 0) return name;
  }
  return 'flee';
}

/** The spheres a shot is tried against, around somebody standing at (x, y, z); `into` is reused between shots. */
export function bodySpheres(person, x, y, z, into) {
  const spheres = into ?? {
    alive: true, person,
    parts: [{ part: 'head', radius: 0.17 }, { part: 'body', radius: 0.3 }, { part: 'legs', radius: 0.3 }]
  };
  const heights = [1.64, 1.1, 0.45];
  spheres.parts.forEach((part, i) => {
    part.x = x;
    part.y = y + heights[i];
    part.z = z;
  });
  return spheres;
}

/** Applies damage to `{ health }`; true when it was the last of it. */
export function hurtCivilian(person, amount) {
  if (!(person.health > 0)) return false;
  person.health = Math.max(0, person.health - amount);
  return person.health === 0;
}
