// Weapons and themes as data. A weapon says how it behaves (weapons.js), which model and grip points it uses
// (`model`, weapon-models.js) and which of the synthesized gunshots it makes (`sound`, shooter.js).

const NUMBERS = [
  'magazine', 'reserve', 'rate', 'reload', 'damage', 'pellets', 'range', 'spread', 'aimSpread', 'moveSpread', 'bloom',
  'bloomRecovery', 'recoil', 'recovery', 'aimFov'
];
const MODELS = new Set(['pistol', 'smg', 'rifle', 'shotgun']);

/** @param {Record<string, object>} weapons by id */
export function defineWeapons(weapons) {
  for (const [id, weapon] of Object.entries(weapons)) {
    if (weapon.id !== id) throw new Error(`weapon ${id}: its id must match its key`);
    for (const key of NUMBERS) {
      if (!Number.isFinite(weapon[key]) || weapon[key] < 0) throw new Error(`weapon ${id}: ${key} must be a number`);
    }
    if (!MODELS.has(weapon.model)) throw new Error(`weapon ${id}: unknown model ${weapon.model}`);
    if (!MODELS.has(weapon.sound)) throw new Error(`weapon ${id}: unknown sound ${weapon.sound}`);
  }
  return Object.freeze({ ...weapons });
}

/**
 * @param {{ weapons: object, order: string[], crewWeapons?: string[], pickups?: string[] }} theme
 *   `order` is the number keys' order, its first weapon the one carried at the start; `pickups` are the weapons left
 *   lying about the map.
 */
export function defineTheme(theme) {
  if (!theme?.order?.length) throw new Error('theme.order needs at least one weapon');
  for (const id of [...theme.order, ...(theme.crewWeapons ?? [])]) {
    if (!theme.weapons?.[id]) throw new Error(`theme names an unknown weapon ${id}`);
  }
  return Object.freeze({ crewWeapons: [theme.order[0]], pickups: theme.order.slice(1), ...theme });
}
