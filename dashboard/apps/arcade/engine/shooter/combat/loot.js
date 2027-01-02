// Every loot table of the game, as data, and the rolls over them. Pure.

/** Worst to best. `damage` multiplies a weapon's own. */
export const RARITIES = Object.freeze({
  common: Object.freeze({ rank: 0, damage: 1, color: '#b8c0c8' }),
  uncommon: Object.freeze({ rank: 1, damage: 1.06, color: '#4ade80' }),
  rare: Object.freeze({ rank: 2, damage: 1.12, color: '#38bdf8' }),
  epic: Object.freeze({ rank: 3, damage: 1.2, color: '#c084fc' }),
  legendary: Object.freeze({ rank: 4, damage: 1.3, color: '#ffb020' })
});

/** What each weapon model is loaded with. */
export const AMMO_OF_MODEL = Object.freeze({ pistol: 'light', smg: 'light', rifle: 'medium', shotgun: 'shells', sniper: 'heavy' });

export const ammoOf = (weapon) => weapon.ammo ?? AMMO_OF_MODEL[weapon.model];

// `weights` pick the rarity, `weapons` how many guns, `ammo` how many boxes' worth, `shield` what is restored
export const CHEST_TABLES = Object.freeze({
  common: Object.freeze({ weights: { common: 50, uncommon: 32, rare: 15, epic: 3 }, weapons: 1, ammo: 1, shield: 0 }),
  rare: Object.freeze({ weights: { rare: 55, epic: 35, legendary: 10 }, weapons: 1, ammo: 2, shield: 50 }),
  drop: Object.freeze({ weights: { epic: 55, legendary: 45 }, weapons: 2, ammo: 4, shield: 100 })
});

export const AMMO_BOXES = Object.freeze({
  light: Object.freeze({ rounds: 45, color: 0xd8c84a }),
  medium: Object.freeze({ rounds: 30, color: 0x5d7a3a }),
  shells: Object.freeze({ rounds: 10, color: 0xc0412f }),
  heavy: Object.freeze({ rounds: 8, color: 0x3a5a8a })
});

export const CELL = 55; // metres of city per chance of a find

// The share of cells holding each thing; the rest hold nothing
const CELL_CONTENT = Object.freeze([['common', 0.3], ['rare', 0.08], ['light', 0.1], ['medium', 0.07], ['shells', 0.05], ['heavy', 0.02]]);

export function weighted(weights, random = Math.random) {
  const entries = Object.entries(weights);
  let at = random() * entries.reduce((sum, [, weight]) => sum + weight, 0);
  for (const [name, weight] of entries) {
    at -= weight;
    if (at < 0) return name;
  }
  return entries.at(-1)[0];
}

const one = (list, random) => list[Math.min(list.length - 1, Math.floor(random() * list.length))];

export function rollAmmoBox(ammo) {
  return { kind: 'ammo', ammo, rounds: AMMO_BOXES[ammo].rounds };
}

/**
 * What a chest of `type` (or the supply drop) holds.
 * @param {Record<string, object>} weapons the game's arsenal
 * @returns {Array<{ kind: 'weapon', weapon: string, rarity: string } | { kind: 'ammo', ammo: string, rounds: number }
 *   | { kind: 'shield', amount: number }>}
 */
export function rollChest(type, weapons, random = Math.random) {
  const table = CHEST_TABLES[type];
  const items = [];
  for (let i = 0; i < table.weapons; i++) {
    const weapon = one(Object.keys(weapons), random);
    items.push({ kind: 'weapon', weapon, rarity: weighted(table.weights, random) });
    for (let box = 0; box < table.ammo / table.weapons; box++) items.push(rollAmmoBox(ammoOf(weapons[weapon])));
  }
  if (table.shield) items.push({ kind: 'shield', amount: table.shield });
  return items;
}

function hash(x, z, seed) {
  let h = Math.imul(x, 374761393) ^ Math.imul(z, 668265263) ^ Math.imul(seed, -2048144777);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * What one cell of city holds in a given match, the same every time it is asked: { type, x, z, heading } or null.
 * `type` is a chest ('common', 'rare') or an ammo box's kind.
 */
export function cellContent(i, j, seed = 1) {
  let roll = hash(i, j, seed) / 4294967296;
  for (const [type, share] of CELL_CONTENT) {
    roll -= share;
    if (roll < 0) {
      const spot = hash(j, i, seed + 7);
      return {
        type,
        x: (i + 0.15 + ((spot & 255) / 255) * 0.7) * CELL,
        z: (j + 0.15 + (((spot >>> 8) & 255) / 255) * 0.7) * CELL,
        heading: (((spot >>> 16) & 255) / 255) * Math.PI * 2
      };
    }
  }
  return null;
}
