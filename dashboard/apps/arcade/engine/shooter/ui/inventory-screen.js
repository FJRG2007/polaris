// The inventory (Tab or I, the View button): every weapon slot with its numbers, the rounds carried by type and the
// shield cells, with what can be done about each. A modal <dialog>, driven by the pointer, the arrow keys or the pad.

import { RARITIES, ammoOf } from '../combat/loot.js';
import { half, weaponStats } from '../combat/inventory.js';
import { formatNumber, onLocaleChange, t } from '../i18n.js';
import { DEFAULT_BINDINGS, bindings, canonical, keyLabel } from '../input/keybindings.js';

const CSS = `
.inv{border:1px solid rgba(255,255,255,.16);border-radius:14px;background:rgba(12,14,18,.95);color:#fff;width:min(880px,94vw);max-height:90vh;padding:16px;font:600 14px/1.35 system-ui,sans-serif;overflow:auto}
.inv::backdrop{background:rgba(0,0,0,.45)}
.inv h2{margin:0;font-size:18px}.inv h3{margin:14px 0 6px;font-size:13px;opacity:.7;text-transform:uppercase}
.inv-head,.inv-line{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px}
.inv-line{padding:6px 0;border-bottom:1px solid rgba(255,255,255,.1)}
.inv-slots{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:10px;margin-top:10px}
.inv-slot{min-width:0;display:flex;flex-direction:column;gap:6px;padding:10px;border:2px solid;border-radius:10px;background:rgba(255,255,255,.05)}
.inv-slot svg{width:100%;height:44px;fill:currentColor}
.inv-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.inv dl{display:grid;grid-template-columns:1fr auto;gap:2px 8px;margin:0;font-weight:500}.inv dd{margin:0;text-align:right;font-variant-numeric:tabular-nums}
.inv-row{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.inv button{min-height:32px;padding:4px 10px;border:1px solid rgba(255,255,255,.22);border-radius:8px;background:rgba(255,255,255,.08);color:inherit;font:inherit;cursor:pointer}
.inv button:focus-visible{outline:3px solid #6fb3ff;outline-offset:1px}
.inv button:disabled{opacity:.45;cursor:default}
.inv-note{margin:10px 0 0;font-weight:500;opacity:.7}
`;

// A side silhouette per weapon model, drawn for this game
const ICONS = {
  pistol: 'M20 14h56v12H52l-2 6h-8l-4 18H24l6-22-10-2z',
  smg: 'M14 16h66v12H62v20H52V30h-8l-3 16H30l3-18-19-1zM80 19h14v5H80z',
  rifle: 'M6 20l20-2h46v4h34v4H72v6H58l4 16H50l-5-16h-8l-4 14H23l4-16-21 6z',
  shotgun: 'M4 24l24-6h84v6H66v7H42v-4H32L8 38z',
  sniper: 'M4 24l24-4h40v-1h46v4H68v8H52l-2 10h-9l1-10h-8l-6 12H18l5-13-19 7zM34 8h34v7H34zM42 15h4v5h-4zM58 15h4v5h-4z'
};

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

function icon(model) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 120 56');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[model] ?? ICONS.pistol);
  svg.append(path);
  return svg;
}

class InventoryScreen {
  /**
   * @param {object} options
   * @param {object} options.shooter  combat/shooter.js
   * @param {(open: boolean) => void} options.onOpenChange
   * @param {() => boolean} [options.blocked]  another screen is up
   */
  constructor({ shooter, onOpenChange, blocked = () => false }) {
    this.shooter = shooter;
    this.onOpenChange = onOpenChange;
    this.blocked = blocked;
    this.isOpen = false;
    this.dialog = el('dialog', 'inv');
    this.dialog.setAttribute('aria-labelledby', 'inv-title');
    document.body.append(el('style', '', CSS), this.dialog);
    this.dialog.addEventListener('click', (e) => {
      if (e.target === this.dialog) this.close();
    });
    this.dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.close();
    });
    window.addEventListener('keydown', (e) => this.onKey(e), true);
    onLocaleChange(() => this.isOpen && this.draw());
  }

  onKey(e) {
    const code = canonical(e.code);
    if (!this.isOpen) {
      // On a focused control Tab still moves the focus
      const inGame = !document.activeElement || document.activeElement === document.body || document.activeElement.tagName === 'CANVAS';
      if (code !== DEFAULT_BINDINGS.inventory || !inGame || e.repeat || e.ctrlKey || e.altKey || e.metaKey || this.blocked()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.open();
      return;
    }
    // Nothing reaches the game while it is up; Enter and Space still press the focused button
    e.stopImmediatePropagation();
    if (e.code === 'Escape' || (code === DEFAULT_BINDINGS.inventory && !e.repeat)) {
      e.preventDefault();
      this.close();
    } else if (e.code.startsWith('Arrow')) {
      e.preventDefault();
      this.move(e.code === 'ArrowDown' || e.code === 'ArrowRight' ? 1 : -1);
    }
  }

  open() {
    if (this.isOpen || this.blocked()) return;
    this.isOpen = true;
    this.draw();
    this.dialog.showModal();
    this.buttons()[0]?.focus();
    this.onOpenChange(true);
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.dialog.close();
    this.onOpenChange(false);
  }

  goBack() {
    this.close();
  }

  buttons() {
    return [...this.dialog.querySelectorAll('button:not(:disabled)')];
  }

  move(step) {
    const all = this.buttons();
    const at = all.indexOf(document.activeElement);
    all[(at + step + all.length) % all.length]?.focus();
  }

  adjust(step) {
    this.move(step);
  }

  activate() {
    if (this.dialog.contains(document.activeElement)) document.activeElement.click();
  }

  /** A button that acts, redraws and keeps the focus where it was. */
  button(key, label, act, disabled = false) {
    const node = el('button', '', label);
    node.type = 'button';
    node.disabled = disabled;
    node.dataset.key = key;
    node.addEventListener('click', () => {
      act();
      if (!this.isOpen) return;
      this.draw();
      (this.dialog.querySelector(`[data-key="${key}"]:not(:disabled)`) ?? this.buttons()[0])?.focus();
    });
    return node;
  }

  slot(id, index) {
    const { shooter } = this;
    const state = shooter.inventory[id];
    const weapon = shooter.weapons[id];
    const card = el('section', 'inv-slot');
    card.dataset.slot = id;
    if (!state) {
      card.style.borderColor = 'rgba(255,255,255,.12)';
      card.append(el('div', 'inv-name', `${index + 1}. ${t('shooter.inventory.empty')}`));
    } else {
      const rarity = state.rarity ?? 'common';
      const held = shooter.current === id && !shooter.unarmed;
      card.style.borderColor = RARITIES[rarity].color;
      const name = el('div', 'inv-name', `${index + 1}. ${t(`shooter.weapons.${id}`)}`);
      name.title = name.textContent;
      const stats = weaponStats(weapon, rarity);
      const list = el('dl');
      const row = (label, value) => list.append(el('dt', '', t(`shooter.inventory.${label}`)), el('dd', '', value));
      row('damage', formatNumber(stats.damage));
      row('rate', `${formatNumber(stats.rate)}/s`);
      row('range', `${formatNumber(stats.range)} m`);
      row('magazine', `${formatNumber(state.magazine)} / ${formatNumber(stats.magazine)}`);
      row('reload', `${formatNumber(stats.reload)} s`);
      row('ammo', t(`shooter.inventory.type.${ammoOf(weapon)}`));
      const actions = el('div', 'inv-row');
      actions.append(
        this.button(`equip-${id}`, t(held ? 'shooter.inventory.held' : 'shooter.inventory.equip'), () => shooter.equip(id), held || shooter.weaponLock),
        this.button(`drop-${id}`, t('shooter.inventory.drop'), () => shooter.dropWeapon(id), !shooter.canDrop(id))
      );
      card.append(name, el('div', '', t(`shooter.rarity.${rarity}`)), icon(weapon.model), list, actions);
    }
    const order = el('div', 'inv-row');
    const left = this.button(`left-${id}`, '◀', () => shooter.moveSlot(id, -1), index === 0);
    left.setAttribute('aria-label', t('shooter.inventory.earlier'));
    const right = this.button(`right-${id}`, '▶', () => shooter.moveSlot(id, 1), index === shooter.slots.length - 1);
    right.setAttribute('aria-label', t('shooter.inventory.later'));
    order.append(left, right);
    card.append(order);
    return card;
  }

  line(label, value, buttons) {
    const row = el('div', 'inv-line');
    const actions = el('div', 'inv-row');
    actions.append(...buttons);
    row.append(el('span', '', `${label}: ${value}`), actions);
    return row;
  }

  draw() {
    const { shooter } = this;
    const head = el('div', 'inv-head');
    const title = el('h2', '', t('shooter.inventory.title'));
    title.id = 'inv-title';
    head.append(title, this.button('close', t('shooter.inventory.close'), () => this.close()));
    const slots = el('div', 'inv-slots');
    slots.append(...shooter.slots.map((id, i) => this.slot(id, i)));
    const ammo = [...new Set(shooter.order.map((id) => ammoOf(shooter.weapons[id])))].map((type) => {
      const count = shooter.ammo[type] ?? 0;
      return this.line(t(`shooter.inventory.type.${type}`), formatNumber(count), [
        this.button(`half-${type}`, t('shooter.inventory.half'), () => shooter.dropAmmo(type, half(count)), !count),
        this.button(`all-${type}`, t('shooter.inventory.all'), () => shooter.dropAmmo(type, count), !count)
      ]);
    });
    const cells = Object.entries(shooter.cells).map(([amount, count]) => this.line(
      t('shooter.inventory.cell', { amount }), formatNumber(count), [
        this.button(`use-${amount}`, t('shooter.inventory.use'), () => shooter.useCell(amount), !shooter.canUseCell()),
        this.button(`cell-${amount}`, t('shooter.inventory.drop'), () => shooter.dropCell(amount))
      ]
    ));
    this.dialog.replaceChildren(
      head, slots,
      el('h3', '', t('shooter.inventory.rounds')), ...ammo,
      el('h3', '', t('shooter.inventory.items')), ...(cells.length ? cells : [el('div', 'inv-line', t('shooter.inventory.noItems'))]),
      el('p', 'inv-note', t('shooter.inventory.hint', { key: keyLabel(bindings.keys.shield, t) }))
    );
  }
}

export { InventoryScreen };
