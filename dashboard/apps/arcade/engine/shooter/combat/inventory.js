// What the player carries beyond the gun in hand: one pool of rounds per ammo type (every weapon that takes it draws
// from the same pile), the shield cells waiting to be used, and the numbers a weapon is compared by. Pure.

import { RARITIES, ammoOf } from './loot.js';
import { createWeaponState } from './weapons.js';

export const MOST_CELLS = 5;

/** The most rounds of a type that can be carried: what the weapons taking it start with, plus three magazines each. */
export function ammoCap(weapons, type) {
  return Object.values(weapons).filter((w) => ammoOf(w) === type).reduce((sum, w) => sum + w.reserve + w.magazine * 3, 0);
}

/**
 * A carried weapon whose `reserve` is the pool of its ammo type. `fresh` brings the weapon's own starting rounds into
 * the pool; one taken off the ground brings only what is in its magazine.
 */
export function carriedWeapon(weapon, pool, { magazine, rarity, fresh = true } = {}) {
  const state = createWeaponState(weapon, { magazine });
  const type = ammoOf(weapon);
  Object.defineProperty(state, 'reserve', {
    enumerable: true,
    get: () => pool[type] ?? 0,
    set: (rounds) => { pool[type] = rounds; }
  });
  if (fresh) pool[type] = (pool[type] ?? 0) + weapon.reserve;
  if (rarity) state.rarity = rarity;
  return state;
}

/** Takes `rounds` out of a pool, never more than it has; returns how many came out. */
export function takeRounds(pool, type, rounds) {
  const out = Math.max(0, Math.min(pool[type] ?? 0, Math.floor(rounds)));
  pool[type] = (pool[type] ?? 0) - out;
  return out;
}

/** The half of a stack that is split off: the larger one, so a single round can still be handed over. */
export const half = (count) => Math.ceil(count / 2);

/** The slots with `id` moved one place towards `step`, which stops at the ends. */
export function moveSlot(slots, id, step) {
  const from = slots.indexOf(id);
  const to = from + step;
  if (from < 0 || to < 0 || to >= slots.length) return slots;
  const next = [...slots];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

/** What a weapon is judged by: damage per shot (every pellet), shots a second, reach, magazine and reload. */
export function weaponStats(weapon, rarity = 'common') {
  return {
    damage: Math.round(weapon.damage * weapon.pellets * (RARITIES[rarity]?.damage ?? 1)),
    rate: weapon.rate,
    range: weapon.range,
    magazine: weapon.magazine,
    reload: weapon.reload
  };
}

/** For each stat, 1 when `found` is better than `held`, -1 when worse, 0 when the same. A shorter reload is better. */
export function compareStats(found, held) {
  return Object.fromEntries(Object.keys(found).map((key) => {
    const diff = Math.sign(found[key] - held[key]);
    return [key, key === 'reload' && diff ? -diff : diff];
  }));
}

/** How many shield cells are held, in `{ [amount restored]: how many }`. */
export const cellCount = (cells) => Object.values(cells).reduce((sum, n) => sum + n, 0);

/** Stows a cell; false when no more fit. */
export function addCell(cells, amount) {
  if (cellCount(cells) >= MOST_CELLS) return false;
  cells[amount] = (cells[amount] ?? 0) + 1;
  return true;
}

export function removeCell(cells, amount) {
  if (!cells[amount]) return false;
  if (--cells[amount] === 0) delete cells[amount];
  return true;
}
