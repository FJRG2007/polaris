// The rules the players of one shared world hold each other to. Pure, so they are tested without a scene.

const swap = (value, a, b) => (value === a ? b : value === b ? a : value);

/**
 * Every browser of a match sees itself as entrant 0 of team 0, which the engine's rules are written for. `me` is this
 * player's place in the host's list and `myTeam` the team of it; ids and teams on the wire are the host's, and `id()`
 * and `team()` turn them into this browser's and back (a swap is its own inverse).
 */
export function perspective(me = 0, myTeam = 0) {
  return { me, myTeam, id: (id) => swap(id, 0, me), team: (team) => swap(team, 0, myTeam) };
}

/** Puts `humans` players in the first places of a match and shows it from the place of the one at `me`. */
export function seatHumans(entrants, humans, me) {
  entrants.forEach((e, i) => {
    if (i < humans.length) Object.assign(e, { human: humans[i], isPlayer: true, state: 'active' });
    else Object.assign(e, { human: null, isPlayer: false, state: 'reserve' });
  });
  const seen = perspective(me, entrants[me]?.team ?? 0);
  const local = entrants.map((e) => Object.assign(e, { id: seen.id(e.id), team: seen.team(e.team) }));
  entrants.splice(0, entrants.length, ...local.sort((a, b) => a.id - b.id));
  return seen;
}

// Metres a hit may be beyond the weapon's range, for how stale the two positions are
const SLACK = 15;

/** The most one message can take: the head, the best rarity, and every pellet at once. */
export const mostDamage = (weapon) => weapon.damage * (weapon.multipliers?.head ?? 2.5) * 1.3 * Math.max(1, weapon.pellets ?? 1);

/**
 * A bucket per shooter and weapon: as many hits a second as the weapon fires rounds, and a second's worth in hand for
 * messages that arrive in a bunch.
 */
export function createHitGate() {
  const buckets = new Map();
  return (key, weapon, now) => {
    const rate = weapon.rate * Math.max(1, weapon.pellets ?? 1);
    const burst = Math.max(2, rate);
    const bucket = buckets.get(key) ?? { left: burst, at: now };
    bucket.left = Math.min(burst, bucket.left + Math.max(0, now - bucket.at) * rate);
    bucket.at = now;
    buckets.set(key, bucket);
    if (bucket.left < 1) return false;
    bucket.left -= 1;
    return true;
  };
}

/** Whether a hit another browser reports is one it could have landed on somebody standing at `victim`. */
export function plausibleHit({ damage, weapon, from, victim }) {
  return Boolean(weapon) && damage > 0 && damage <= mostDamage(weapon)
    && Math.hypot(from.x - victim.x, from.z - victim.z) <= weapon.range + SLACK;
}

/** One more takedown on the board: `victim` down, `killer` (a player's id, or null for a bot or nobody) credited. */
export function score(board, victim, killer = null) {
  const row = (id) => board.get(id) ?? board.set(id, { k: 0, d: 0 }).get(id);
  row(victim).d += 1;
  if (killer && killer !== victim) row(killer).k += 1;
  return board;
}
