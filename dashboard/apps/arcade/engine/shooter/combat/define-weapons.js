// Weapons and themes as data. A weapon says how it behaves (weapons.js), which model and grip points it uses
// (`model`, weapon-models.js) and which of the synthesized gunshots it makes (`sound`, shooter.js).

const NUMBERS = [
  'magazine', 'reserve', 'rate', 'reload', 'damage', 'pellets', 'range', 'spread', 'aimSpread', 'moveSpread', 'bloom',
  'bloomRecovery', 'recoil', 'recovery', 'aimFov'
];
const MODELS = new Set(['pistol', 'smg', 'rifle', 'shotgun', 'sniper']);

// The character rig's skins (characters/pedestrians.js). A crew member's `scale` gains up to `scaleRange` at random
const CHARACTERS = Object.freeze({
  player: Object.freeze({ seed: 4.2, scale: 1, girth: 1.02, hair: 0.18, armSwing: 1 }),
  crew: Object.freeze({ scale: 0.98, scaleRange: 0.08, girth: 1.08 })
});
const HUD = Object.freeze({ text: '#fff', health: '#4ade80', stars: '#ffd24a' });
// The band (Hz) each synthesized gunshot rings at
const GUN_TONES = Object.freeze({ pistol: 1800, smg: 2400, rifle: 1200, shotgun: 1200, sniper: 950 });

/** @param {Record<string, object>} weapons by id */
export function defineWeapons(weapons) {
  for (const [id, weapon] of Object.entries(weapons)) {
    if (weapon.id !== id) throw new Error(`weapon ${id}: its id must match its key`);
    for (const key of NUMBERS) {
      if (!Number.isFinite(weapon[key]) || weapon[key] < 0) throw new Error(`weapon ${id}: ${key} must be a number`);
    }
    const { falloff, multipliers, kick } = weapon;
    if (falloff && !(falloff.start >= 0 && falloff.end > falloff.start && falloff.min >= 0 && falloff.min <= 1)) {
      throw new Error(`weapon ${id}: falloff needs start < end and min between 0 and 1`);
    }
    if (multipliers && !['head', 'body', 'limb'].every((part) => multipliers[part] >= 0)) {
      throw new Error(`weapon ${id}: multipliers need head, body and limb`);
    }
    if (kick !== undefined && !(kick >= 0)) throw new Error(`weapon ${id}: kick must be a number`);
    const { drop } = weapon;
    if (drop && !(drop.from >= 0 && drop.speed > 0)) throw new Error(`weapon ${id}: drop needs from and speed`);
    if (!MODELS.has(weapon.model)) throw new Error(`weapon ${id}: unknown model ${weapon.model}`);
    if (!MODELS.has(weapon.sound)) throw new Error(`weapon ${id}: unknown sound ${weapon.sound}`);
  }
  return Object.freeze({ ...weapons });
}

export { CHARACTERS };

/**
 * @param {{ weapons: object, order: string[], crewWeapons?: string[], pickups?: string[],
 *   characters?: { player?: object, crew?: object }, hud?: { text?: string, health?: string, stars?: string },
 *   gunTones?: Record<string, number> }} theme
 *   `order` is the number keys' order, its first weapon the one carried at the start; `pickups` are the weapons left
 *   lying about the map. `characters`, `hud` and `gunTones` override the engine's skins, HUD colors and gunshot tones.
 */
export function defineTheme(theme) {
  if (!theme?.order?.length) throw new Error('theme.order needs at least one weapon');
  for (const id of [...theme.order, ...(theme.crewWeapons ?? [])]) {
    if (!theme.weapons?.[id]) throw new Error(`theme names an unknown weapon ${id}`);
  }
  return Object.freeze({
    crewWeapons: [theme.order[0]],
    pickups: theme.order.slice(1),
    ...theme,
    characters: { player: { ...CHARACTERS.player, ...theme.characters?.player }, crew: { ...CHARACTERS.crew, ...theme.characters?.crew } },
    hud: { ...HUD, ...theme.hud },
    gunTones: { ...GUN_TONES, ...theme.gunTones }
  });
}
