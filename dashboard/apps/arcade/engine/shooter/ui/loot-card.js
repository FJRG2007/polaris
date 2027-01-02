// What a thing on the ground is, said over it: its name, rarity, what it does and how it compares with what is held.
import { formatNumber, t } from '../i18n.js';
import { RARITIES } from '../combat/loot.js';
import { compareStats, weaponStats } from '../combat/inventory.js';

const UNITS = { damage: '', rate: '/s', range: ' m', magazine: '', reload: ' s' };

/** The lines of a pickup's card; `held` is the carried weapon to measure it against, `key` what takes it from here. */
export function lootLines(pickup, weapons, held, key) {
  const { kind, weapon, rarity = 'common', ammo, rounds, amount } = pickup;
  const take = key ? [t('shooter.card.take', { key })] : [];
  if (kind === 'ammo') return [t(`shooter.ammo.${ammo}`, { rounds }), ...take];
  if (kind === 'shield') return [t('shooter.inventory.cell', { amount }), ...take];
  const found = weaponStats(weapons[weapon], rarity);
  const now = held ? weaponStats(held.weapon, held.rarity ?? 'common') : found;
  const better = compareStats(found, now);
  const stats = Object.entries(found).map(([stat, value]) => {
    const arrow = better[stat] > 0 ? ' ▲' : better[stat] < 0 ? ' ▼' : '';
    const was = better[stat] ? ` (${formatNumber(now[stat])})` : '';
    return `${t(`shooter.inventory.${stat}`)} ${formatNumber(value)}${UNITS[stat]}${arrow}${was}`;
  });
  return [`${t(`shooter.weapons.${weapon}`)} · ${t(`shooter.rarity.${rarity}`)}`, ...stats, ...take];
}

export function createLootCard(parent) {
  const root = document.createElement('div');
  root.style.cssText = 'position:absolute;left:0;top:0;display:none;max-width:min(320px,90vw);padding:6px 10px;'
    + 'border-radius:8px;border:2px solid;background:rgba(10,12,16,.82);text-align:center;font-size:14px';
  parent.append(root);
  let shown = '';
  return {
    /** `at` is the point on screen over the thing; the card is kept inside the screen. */
    show(lines, at, rarity) {
      root.style.display = lines ? '' : 'none';
      if (!lines) return;
      const text = lines.join('\n');
      if (text !== shown) {
        shown = text;
        root.replaceChildren(...lines.map((line) => Object.assign(document.createElement('div'), { textContent: line })));
        root.style.borderColor = RARITIES[rarity]?.color ?? '#b8c0c8';
      }
      const half = root.offsetWidth / 2;
      const x = Math.max(half + 8, Math.min(window.innerWidth - half - 8, at.x));
      const y = Math.max(root.offsetHeight + 8, Math.min(window.innerHeight - 8, at.y));
      root.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
    }
  };
}
