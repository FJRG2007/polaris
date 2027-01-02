// How hard a round lands: each weapon's falloff over distance and what it does to the head, the body and a limb. Pure
// data and math, so it is tested without a renderer.

/** Full damage out to 60% of the range, down to 40% at the end of it: a weapon that brings no curve of its own. */
const defaultFalloff = (range) => ({ start: range * 0.6, end: range, min: 0.4 });
const DEFAULT_MULTIPLIERS = Object.freeze({ head: 2.5, body: 1, limb: 0.7 });

/** The share of its damage a round keeps `distance` metres out. */
function falloffAt(distance, { start, end, min }) {
  if (distance <= start) return 1;
  if (distance >= end) return min;
  return 1 - ((distance - start) / (end - start)) * (1 - min);
}

/** The multiplier of the part struck: a leg or an arm is a limb, anything unknown the body. */
function partMultiplier(weapon, part) {
  const table = weapon.multipliers ?? DEFAULT_MULTIPLIERS;
  return table[part === 'head' ? 'head' : part === 'limb' || part === 'legs' ? 'limb' : 'body'];
}

/** What one round (or pellet) does to the part it strikes `distance` metres out. */
function damageAt(weapon, distance, part) {
  return weapon.damage * partMultiplier(weapon, part) * falloffAt(distance, weapon.falloff ?? defaultFalloff(weapon.range));
}

/** A critical: the head, close enough that the round has lost nothing. */
function isCritical(weapon, distance, part) {
  return part === 'head' && distance <= (weapon.falloff ?? defaultFalloff(weapon.range)).start;
}

/**
 * The chance a bot's round finds who it is aimed at: worse the further away, against somebody on the move and while
 * the bot is moving itself.
 */
function botAccuracy({ distance, targetSpeed = 0, moving = false }) {
  const still = Math.min(0.5, Math.max(0.08, 0.55 - distance / 110));
  return (still / (1 + Math.abs(targetSpeed) / 9)) * (moving ? 0.7 : 1);
}

export { botAccuracy, DEFAULT_MULTIPLIERS, damageAt, defaultFalloff, falloffAt, isCritical, partMultiplier };
