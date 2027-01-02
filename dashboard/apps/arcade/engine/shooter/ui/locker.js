// The locker: the outfits and gliders to wear, as rows of choices. The match screen and the game menu both show it.

import { t } from '../i18n.js';
import { GLIDER_IDS, OUTFIT_IDS } from '../../../src/lib/cosmetics/catalog.ts';

const SHELVES = Object.freeze([['outfit', OUTFIT_IDS], ['glider', GLIDER_IDS]]);

/** Draws the shelves into `parent`, with what `look` wears pressed. */
export function drawLocker(parent, look) {
  const focused = document.activeElement?.dataset?.lockerId;
  const shelves = SHELVES.map(([slot, ids]) => {
    const shelf = document.createElement('div');
    shelf.className = 'locker-shelf';
    shelf.setAttribute('role', 'group');
    const title = document.createElement('h3');
    title.textContent = t(`locker.${slot}`);
    shelf.setAttribute('aria-label', title.textContent);
    const row = document.createElement('div');
    row.className = 'lobby-row';
    for (const id of ids) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `menu-item lobby-choice${look[slot] === id ? ' active' : ''}`;
      button.setAttribute('aria-pressed', String(look[slot] === id));
      button.textContent = t(`locker.${slot}s.${id}`);
      Object.assign(button.dataset, { lockerSlot: slot, lockerId: id });
      row.append(button);
    }
    shelf.append(title, row);
    return shelf;
  });
  parent.replaceChildren(...shelves);
  if (focused) parent.querySelector(`[data-locker-id="${focused}"]`)?.focus();
}
