// The player's keys and the hold-or-toggle choices, kept on this device. The game's code is written against the default
// codes: canonical() turns the key that was pressed into the default code of the action it is bound to.

import { onConfigure, storageKey } from '../config.js';

const DEFAULT_BINDINGS = Object.freeze({
  forward: 'KeyW', backward: 'KeyS', left: 'KeyA', right: 'KeyD', sprint: 'ShiftLeft', jump: 'Space', crouch: 'KeyC',
  fire: 'Mouse0', aim: 'Mouse2', reload: 'KeyR', interact: 'KeyE', exit: 'KeyF', map: 'KeyM', menu: 'KeyP', inventory: 'Tab', shield: 'KeyQ',
  weapon1: 'Digit1', weapon2: 'Digit2', weapon3: 'Digit3', weapon4: 'Digit4', weapon5: 'Digit5'
});

// Sprint and aim are held, crouch is switched, as on a PC shooter
const DEFAULT_MODES = Object.freeze({ crouch: 'toggle', sprint: 'hold', aim: 'hold' });

// Only the weapon's own actions are read from mouse buttons
const MOUSE_ACTIONS = new Set(['fire', 'aim', 'reload']);
// A second key an action answers to while no binding claims it: Ctrl crouches too, as on a PC battle royale
const ALSO = Object.freeze({ ControlLeft: 'crouch', KeyI: 'inventory' });
const TWINS = { ShiftRight: 'ShiftLeft', ControlRight: 'ControlLeft' };
const CODE = /^(Key[A-Z]|Digit\d|Numpad\w+|F\d{1,2}|Arrow\w+|Mouse[0-4]|Space|Tab|Enter|CapsLock|Shift(Left|Right)|Control(Left|Right)|Alt(Left|Right)|Backquote|Minus|Equal|Bracket(Left|Right)|Semicolon|Quote|Comma|Period|Slash|Backslash|IntlBackslash)$/;

const keys = { ...DEFAULT_BINDINGS };
const modes = { ...DEFAULT_MODES };
const listeners = new Set();

const allowed = (action, code) => typeof code === 'string' && CODE.test(code) && (!code.startsWith('Mouse') || MOUSE_ACTIONS.has(action));

function load() {
  Object.assign(keys, DEFAULT_BINDINGS);
  Object.assign(modes, DEFAULT_MODES);
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(storageKey('controls'))); } catch { /* Storage is optional, and may hold anything. */ }
  // Tab was the menu's before there was an inventory: a set saved then hands it over
  if (saved?.keys?.menu === 'Tab' && !saved.keys.inventory) delete saved.keys.menu;
  for (const action of Object.keys(DEFAULT_BINDINGS)) {
    if (allowed(action, saved?.keys?.[action])) keys[action] = saved.keys[action];
  }
  for (const name of Object.keys(DEFAULT_MODES)) {
    if (saved?.modes?.[name] === 'hold' || saved?.modes?.[name] === 'toggle') modes[name] = saved.modes[name];
  }
}

function changed() {
  try { localStorage.setItem(storageKey('controls'), JSON.stringify({ keys, modes })); } catch { /* Storage is optional. */ }
  for (const listener of listeners) listener();
}

/** Binds a key or mouse button. The action that had it takes the old one; its name is returned, so the menu can say. */
function bind(action, code) {
  if (!Object.hasOwn(DEFAULT_BINDINGS, action) || !allowed(action, code)) return { ok: false, swapped: null };
  const swapped = Object.keys(keys).find((other) => other !== action && keys[other] === code) ?? null;
  if (swapped && !allowed(swapped, keys[action])) return { ok: false, swapped };
  if (swapped) keys[swapped] = keys[action];
  keys[action] = code;
  changed();
  return { ok: true, swapped };
}

function resetBindings() {
  Object.assign(keys, DEFAULT_BINDINGS);
  Object.assign(modes, DEFAULT_MODES);
  changed();
}

function setMode(name, value) {
  if (!Object.hasOwn(DEFAULT_MODES, name) || (value !== 'hold' && value !== 'toggle')) return;
  modes[name] = value;
  changed();
}

/** The default code of what `code` does now; null for a default key whose action has moved elsewhere. */
function canonical(code) {
  const lookup = TWINS[code] ?? code;
  const action = Object.keys(keys).find((name) => keys[name] === lookup);
  if (action) return keys[action] === DEFAULT_BINDINGS[action] ? code : DEFAULT_BINDINGS[action];
  if (Object.hasOwn(ALSO, lookup)) return DEFAULT_BINDINGS[ALSO[lookup]];
  return Object.values(DEFAULT_BINDINGS).includes(lookup) ? null : code;
}

/** Whether a held-or-switched action is on after a press or a release of its key. */
function nextState(mode, on, isDown, repeat = false) {
  if (mode === 'hold') return isDown;
  return isDown && !repeat ? !on : on;
}

/** How a code is written on a key cap. */
function keyLabel(code, t) {
  if (code === 'Mouse0') return t('controls.click');
  if (code === 'Mouse2') return t('controls.rightClick');
  return code.replace(/^Key|^Digit|Left$|Right$/g, (part) => (code.startsWith('Arrow') ? part : '')).replace(/^Control$/, 'Ctrl').replace(/^Mouse(\d)$/, (_, n) => `M${Number(n) + 1}`);
}

load();
onConfigure(load);

const bindings = {
  keys, modes, bind, setMode, reset: resetBindings, load,
  onChange(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }
};

export { DEFAULT_BINDINGS, DEFAULT_MODES, bindings, canonical, keyLabel, nextState };
