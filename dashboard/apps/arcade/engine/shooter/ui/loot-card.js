// What a thing on the ground is, said over it: its name, rarity, what it does and how it compares with what is held.
import { t } from '../i18n.js';
import { RARITIES } from '../combat/loot.js';

const damageOf = (weapon, rarity) => Math.round(weapon.damage * weapon.pellets * (RARITIES[rarity]?.damage ?? 1));

/** The lines of a pickup's card; `held` is the weapon in hand, or null. */
export function lootLines(pickup, weapons, held) {
  const { kind, weapon, rarity = 'common', ammo, rounds, amount } = pickup;
  if (kind === 'ammo') return [t(`shooter.ammo.${ammo}`, { rounds }), t('shooter.card.walk')];
  if (kind === 'shield') return [`${t('shooter.shield')} +${amount}`, t('shooter.card.walk')];
  const found = weapons[weapon];
  const damage = damageOf(found, rarity);
  const now = held && held.id !== weapon ? damageOf(held, 'common') : damage;
  const arrow = damage > now ? ' ▲' : damage < now ? ' ▼' : '';
  return [
    `${t(`shooter.weapons.${weapon}`)} · ${t(`shooter.rarity.${rarity}`)}`,
    `${t('shooter.card.damage', { value: damage })}${arrow} · ${t('shooter.card.range', { value: found.range })}`,
    t('shooter.card.walk')
  ];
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
