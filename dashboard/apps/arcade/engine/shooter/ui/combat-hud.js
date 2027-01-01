// The combat HUD: health and shield bars at the bottom center, the weapon slots at the bottom right and the damage
// numbers over what was hit. It draws what hud-state.js and damage-numbers.js say and writes only what changed.

import { SLOTS } from './hud-state.js';
import { formatNumber, t } from '../i18n.js';
import { bindings, keyLabel } from '../input/keybindings.js';
import { RARITIES } from '../combat/loot.js';

const CSS = `
.shooter-bars{position:absolute;left:50%;bottom:16px;transform:translateX(-50%);width:min(320px,86vw);display:grid;gap:6px}
.shooter-bar{position:relative;height:22px;background:rgba(10,14,20,.6);border-radius:4px;overflow:hidden}
.shooter-bar>i{position:absolute;inset:0;transform-origin:left;transition:transform .12s linear}
.shooter-bar>b{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-variant-numeric:tabular-nums}
.shooter-slots{position:absolute;right:16px;bottom:16px;display:flex;gap:6px}
.shooter-slot{position:relative;width:64px;height:60px;box-sizing:border-box;padding:4px;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;gap:2px;background:rgba(10,14,20,.55);border:2px solid rgba(255,255,255,.18);border-radius:6px;font-size:11px}
.shooter-slot.on{border-color:#fff;background:rgba(40,60,90,.75);transform:translateY(-4px)}
.shooter-slot>kbd{position:absolute;left:4px;top:2px;font:inherit;opacity:.7}
.shooter-slot>span{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.shooter-slot>b{font-variant-numeric:tabular-nums;white-space:nowrap}
.shooter-number{position:absolute;left:0;top:0;font-weight:800;font-variant-numeric:tabular-nums;white-space:nowrap}
.shooter-reload{position:absolute;left:50%;top:62%;transform:translateX(-50%);white-space:nowrap}
.shooter-hud [data-x="hint"]{bottom:150px}
/* Narrower windows: over the slots, and between a game's bottom corner panels (up to 308px a side, then 232px) */
@media (max-width:1100px){.shooter-bars{bottom:88px;width:min(320px,calc(100vw - 648px))}}
@media (max-width:820px){.shooter-bars{width:min(320px,calc(100vw - 496px))}}
@media (max-width:620px){
  .shooter-bars{bottom:142px;width:min(320px,86vw)}
  .shooter-hud [data-x="hint"]{bottom:206px}
  .shooter-slots{right:8px;gap:4px}
  .shooter-slot{width:54px}
}
/* Touch: the bars and the slot in hand side by side, under the panels at the top right */
body.touch-enabled .shooter-hud{--bars:min(220px,48vw);--top:calc(max(var(--edge,16px),env(safe-area-inset-top)) + 146px)}
body.touch-enabled .shooter-bars{left:calc(50% - 35px);top:var(--top);bottom:auto;width:var(--bars)}
body.touch-enabled .shooter-slots{left:calc(50% - 29px + var(--bars) / 2);right:auto;top:var(--top);bottom:auto}
body.touch-enabled .shooter-slot{width:64px}
body.touch-enabled .shooter-slot:not(.on){display:none}
@media (max-width:360px){body.touch-enabled .shooter-hud{--top:calc(max(var(--edge,16px),env(safe-area-inset-top)) + 198px)}}
/* A phone on its side has no height to spare: left of the 230px camera panel instead */
@media (max-height:500px) and (min-width:500px){
  body.touch-enabled .shooter-hud{--bars:min(180px,24vw);--top:calc(max(var(--edge,16px),env(safe-area-inset-top)) + 62px);--side:calc(max(var(--edge,16px),env(safe-area-inset-right)) + 242px)}
  body.touch-enabled .shooter-bars{left:auto;right:calc(var(--side) + 70px);transform:none}
  body.touch-enabled .shooter-slots{left:auto;right:var(--side)}
}
`;

function make(tag, className, parent) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  parent.appendChild(el);
  return el;
}

/** Writes text only when it differs, so a still HUD costs no layout. */
function write(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

class CombatHud {
  /** @param {HTMLElement} root the shooter's HUD layer @param {{ health: string }} colors */
  constructor(root, colors) {
    make('style', '', root).textContent = CSS;
    const bars = make('div', 'shooter-bars', root);
    this.bars = Object.fromEntries([['shield', '#38bdf8'], ['health', colors.health]].map(([name, color]) => {
      const el = make('div', 'shooter-bar', bars);
      el.dataset.bar = name;
      el.setAttribute('role', 'meter');
      el.setAttribute('aria-valuemin', '0');
      const fill = make('i', '', el);
      fill.style.background = color;
      fill.dataset.x = name;
      return [name, { el, fill, label: make('b', '', el), color }];
    }));
    const slots = make('div', 'shooter-slots', root);
    this.slots = Array.from({ length: SLOTS }, () => {
      const el = make('div', 'shooter-slot', slots);
      return { el, key: make('kbd', '', el), name: make('span', '', el), ammo: make('b', '', el) };
    });
    this.reload = make('div', 'shooter-reload', root);
    this.numbers = make('div', '', root);
    this.numbers.setAttribute('aria-hidden', 'true');
  }

  /** @param {ReturnType<import('./hud-state.js').hudState>} state */
  render(state) {
    for (const [name, bar] of Object.entries(this.bars)) {
      const { value, max, ratio } = state[name];
      bar.fill.style.transform = `scaleX(${ratio})`;
      if (name === 'health') bar.fill.style.background = ratio < 0.35 ? '#ef4444' : bar.color;
      // Named each time: the catalog can arrive after the HUD is built
      bar.el.setAttribute('aria-label', t(`shooter.${name}`));
      bar.el.setAttribute('aria-valuenow', String(value));
      bar.el.setAttribute('aria-valuemax', String(max));
      write(bar.label, `${formatNumber(value)} / ${formatNumber(max)}`);
    }
    state.slots.forEach((slot, i) => {
      const view = this.slots[i];
      view.el.classList.toggle('on', slot.selected);
      view.el.style.borderBottomColor = slot.rarity && slot.rarity !== 'common' ? RARITIES[slot.rarity].color : '';
      const code = bindings.keys[`weapon${i + 1}`];
      write(view.key, code ? keyLabel(code, t) : '');
      write(view.name, slot.id ? t(`shooter.weapons.${slot.id}`) : '');
      const ammo = `${formatNumber(slot.magazine)} / ${formatNumber(slot.reserve)}`;
      write(view.ammo, !slot.id ? '' : slot.reloading ? '...' : ammo);
    });
    write(this.reload, state.slots.some((slot) => slot.selected && slot.reloading) ? t('shooter.reloading') : '');
  }

  /**
   * Places the damage numbers: `project` gives the screen point (px) of a world point, or null behind the camera.
   * @param {ReturnType<import('../combat/damage-numbers.js').liveDamageNumbers>} live
   */
  renderNumbers(live, project) {
    while (this.numbers.children.length < live.length) make('span', 'shooter-number', this.numbers);
    [...this.numbers.children].forEach((el, i) => {
      const n = live[i];
      const at = n && project(n);
      el.style.display = at ? '' : 'none';
      if (!at) return;
      write(el, formatNumber(n.amount));
      el.style.color = n.color;
      el.style.fontSize = `${n.size}px`;
      el.style.opacity = String(n.opacity);
      el.style.transform = `translate(${at.x}px,${at.y}px) translate(-50%,-100%)`;
    });
  }
}

export { CombatHud };
