// Where the player put the HUD: an edit mode (from the game menu) that drags its parts about, kept on this device.
// A part moves by the CSS `translate` property, so the layout's own positions and transforms stay as they are.

import { t } from '../i18n.js';
import { storageKey } from '../config.js';

export const HUD_PARTS = Object.freeze({
  hint: '#hud-controls-hint',
  location: '#hud-location',
  minimap: '#minimap-card',
  cluster: '#hud-cluster',
  health: '.shooter-bars',
  inventory: '.shooter-slots'
});

const CSS = `
body.hud-editing [data-hud]{pointer-events:auto!important;outline:2px dashed #fff;outline-offset:3px;cursor:move;touch-action:none;user-select:none;min-width:24px;min-height:24px}
.hud-editor{position:fixed;left:50%;top:38%;transform:translateX(-50%);z-index:30;display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:center;max-width:90vw;padding:12px 16px;border-radius:10px;background:rgba(10,14,20,.88);color:#fff;font:600 14px/1.3 system-ui,sans-serif}
.hud-editor button{font:inherit;padding:8px 14px;min-height:40px;border-radius:6px;border:1px solid rgba(255,255,255,.35);background:transparent;color:inherit;cursor:pointer}
`;

/** The places saved, by part, each a share of the window ({ x, y }); anything else in storage is left out. */
export function readLayout(raw) {
  const found = {};
  let saved = null;
  try { saved = JSON.parse(raw); } catch { return found; }
  for (const id of Object.keys(HUD_PARTS)) {
    const { x, y } = saved?.[id] ?? {};
    if (Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) <= 1 && Math.abs(y) <= 1) found[id] = { x, y };
  }
  return found;
}

/** The extra move (px) that brings a box `{ left, top, right, bottom }` back inside a `width` x `height` window. */
export function backInside({ left, top, right, bottom }, width, height) {
  return {
    x: left < 0 ? -left : right > width ? Math.max(-left, width - right) : 0,
    y: top < 0 ? -top : bottom > height ? Math.max(-top, height - bottom) : 0
  };
}

function createHudLayout() {
  let places = {};
  try { places = readLayout(localStorage.getItem(storageKey('hud'))); } catch { /* Storage is optional. */ }
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
  let bar = null;
  let drag = null;

  const part = (id) => document.querySelector(HUD_PARTS[id]);

  function place(id) {
    const el = part(id);
    if (!el) return;
    const at = places[id];
    el.style.translate = at ? `${at.x * window.innerWidth}px ${at.y * window.innerHeight}px` : '';
    if (!at) return;
    const rect = el.getBoundingClientRect();
    if (!rect.width) return;
    const back = backInside(rect, window.innerWidth, window.innerHeight);
    if (back.x || back.y) el.style.translate = `${at.x * window.innerWidth + back.x}px ${at.y * window.innerHeight + back.y}px`;
  }

  const apply = () => Object.keys(HUD_PARTS).forEach(place);

  function save() {
    try { localStorage.setItem(storageKey('hud'), JSON.stringify(places)); } catch { /* Storage is optional. */ }
  }

  function reset() {
    places = {};
    save();
    apply();
  }

  function button(label, action) {
    const el = document.createElement('button');
    el.type = 'button';
    el.textContent = label;
    el.addEventListener('click', action);
    return el;
  }

  function edit() {
    if (bar) return;
    for (const id of Object.keys(HUD_PARTS)) part(id)?.setAttribute('data-hud', id);
    document.body.classList.add('hud-editing');
    bar = document.createElement('div');
    bar.className = 'hud-editor';
    bar.setAttribute('role', 'toolbar');
    const help = document.createElement('span');
    help.textContent = t('hudEditor.help');
    const done = button(t('hudEditor.done'), finish);
    bar.append(help, button(t('hudEditor.reset'), reset), done);
    document.body.appendChild(bar);
    done.focus();
  }

  function finish() {
    if (!bar) return;
    bar.remove();
    bar = null;
    drag = null;
    document.body.classList.remove('hud-editing');
    for (const el of document.querySelectorAll('[data-hud]')) el.removeAttribute('data-hud');
    save();
  }

  const held = (e) => (bar && e.target instanceof Element ? e.target.closest('[data-hud]') : null);

  window.addEventListener('pointerdown', (e) => {
    const el = held(e);
    if (!el) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const id = el.getAttribute('data-hud');
    const rect = el.getBoundingClientRect();
    drag = { id, x: e.clientX, y: e.clientY, rect, from: places[id] ?? { x: 0, y: 0 } };
  }, true);
  window.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    const { left, top, right, bottom } = drag.rect;
    const back = backInside({ left: left + dx, top: top + dy, right: right + dx, bottom: bottom + dy }, window.innerWidth, window.innerHeight);
    places[drag.id] = { x: drag.from.x + (dx + back.x) / window.innerWidth, y: drag.from.y + (dy + back.y) / window.innerHeight };
    place(drag.id);
  });
  window.addEventListener('pointerup', () => {
    if (drag) save();
    drag = null;
  });
  // A part being arranged does not also do what a click on it does (the minimap opens the map)
  window.addEventListener('click', (e) => {
    if (held(e)) e.stopImmediatePropagation();
  }, true);
  window.addEventListener('keydown', (e) => {
    if (!bar || e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    finish();
  }, true);
  window.addEventListener('resize', apply);
  apply();

  return { edit, finish, reset, apply };
}

export { createHudLayout };
