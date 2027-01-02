// What the combat HUD says, worked out from the game's state and nothing else.

import { isReloading } from '../combat/weapons.js';

const SLOTS = 5;

function bar(value, max) {
  const shown = Math.ceil(Math.max(0, Math.min(max, value)));
  return { value: shown, max, ratio: max > 0 ? shown / max : 0 };
}

/**
 * The health and shield bars and the five weapon slots: `order` is the number keys' order, `inventory` what is carried
 * (by id) and `current` the one in hand.
 */
function hudState({ vitals, order, inventory, current, time }) {
  const slots = Array.from({ length: SLOTS }, (_, i) => {
    const id = order[i];
    const state = id ? inventory[id] : null;
    if (!state) return { id: null, rarity: null, selected: false, magazine: 0, reserve: 0, reloading: false };
    return { id, rarity: state.rarity ?? 'common', selected: id === current, magazine: state.magazine, reserve: state.reserve, reloading: isReloading(state, time) };
  });
  return { health: bar(vitals.health, vitals.rules.health), shield: bar(vitals.shield, vitals.rules.shield), slots };
}

export { SLOTS, hudState };
