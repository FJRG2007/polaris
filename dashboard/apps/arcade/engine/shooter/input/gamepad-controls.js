import { isTypingInField } from '../dom.js';
import { controllerSettings } from '../embed.js';
import { REMOTE_INDEX, withRemote } from './tv-remote.js';
import {
  buttonAmount, menuButtons, normalizePad as readLayout, padName, usablePad, DEFAULT_SETTINGS
} from '../../../src/lib/controllers/input.ts';

const DEAD_ZONE = 0.15;
const TRIGGER_DEAD_ZONE = 0.05;
const BUTTON_COUNT = 17;
const RUMBLE_GAP_MS = 250;

/** A pad in the standard layout with the player's remapping (src/lib/controllers/input.ts, what every game reads). */
function normalizePad(pad, state = {}, settings = DEFAULT_SETTINGS) {
  return readLayout(pad, settings, state);
}

function axis(value) {
  return Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
}

function steeringAxis(value) {
  const v = axis(value);
  return Math.sign(v) * Math.max(0, (Math.abs(v) - DEAD_ZONE) / (1 - DEAD_ZONE));
}

function stick(pad, offset) {
  const x = axis(pad.axes?.[offset]), y = axis(pad.axes?.[offset + 1]);
  const distance = Math.hypot(x, y);
  const strength = Math.max(0, (Math.min(distance, 1) - DEAD_ZONE) / (1 - DEAD_ZONE));
  return distance ? { x: x / distance * strength, y: y / distance * strength } : { x: 0, y: 0 };
}

/** A button's value 0..1; `pad` is either a raw Gamepad or a normalized read (whose buttons are plain numbers). */
function buttonValue(pad, index) {
  const button = pad.buttons?.[index];
  const value = typeof button === 'number' ? Math.max(0, Math.min(1, button)) : buttonAmount(button);
  return index === 6 || index === 7 ? Math.max(0, (value - TRIGGER_DEAD_ZONE) / (1 - TRIGGER_DEAD_ZONE)) : value;
}

function buttons(pad) {
  return Array.from({ length: BUTTON_COUNT }, (_, i) => {
    const button = pad.buttons?.[i];
    return typeof button === 'number' ? button > 0.5 : Boolean(button?.pressed) || buttonAmount(button) > 0.5;
  });
}

/** How hard an impact shakes the pad: nothing under a nudge, then up to a full, longer rumble for a crash. */
function impactRumble(speed) {
  if (!Number.isFinite(speed) || speed < 2) return null;
  const strength = Math.min(1, (speed - 2) / 14);
  return { strong: 0.25 + 0.75 * strength, weak: 0.4 + 0.6 * strength, duration: Math.round(90 + 260 * strength) };
}

/** Plays a rumble on whichever actuator the browser offers (Chrome and Edge, then Firefox); a pad without one is fine. */
function rumble(pad, effect) {
  if (!pad || !effect) return false;
  try {
    const actuator = pad.vibrationActuator;
    if (typeof actuator?.playEffect === 'function') {
      actuator.playEffect('dual-rumble', { startDelay: 0, duration: effect.duration,
        strongMagnitude: effect.strong, weakMagnitude: effect.weak })?.catch?.(() => {});
      return true;
    }
    const haptic = pad.hapticActuators?.[0];
    if (typeof haptic?.pulse === 'function') {
      haptic.pulse(effect.strong, effect.duration)?.catch?.(() => {});
      return true;
    }
  } catch {
    // A pad that refuses the effect just does not shake
  }
  return false;
}

/**
 * The helicopter on a gamepad: the triggers climb (RT) and descend (LT) by how far they are pulled, A and B do the same
 * at full rate for a pad whose triggers read badly, and clicking the left stick holds turbo. `held(i)` is whether button
 * i is down (and not left over from before a reset). Returns `vertical` (-1 descend to 1 climb) and `turbo` (0 or 1).
 */
function helicopterPadInput(pad, held) {
  const climb = Math.max(buttonValue(pad, 7), held(0) ? 1 : 0);
  const descend = Math.max(buttonValue(pad, 6), held(1) ? 1 : 0);
  return { vertical: climb - descend, turbo: held(10) ? 1 : 0 };
}

/** The player's remapping is for gamepads: the TV remote's keys mean what they say. */
function settingsFor(device) {
  return device.index === REMOTE_INDEX ? DEFAULT_SETTINGS : controllerSettings();
}

class GamepadControls {
  constructor(controllerManager, cameraSystem, callbacks = {}) {
    this.controller = controllerManager;
    this.camera = cameraSystem;
    this.callbacks = callbacks;
    this.connected = false;
    this.enabled = true;
    this.phone = null; // () => the paired phone's pad (phone-pad.js), set by main.js
    this.remote = null; // the TV's remote (tv-remote.js), set by main.js
    this.padIndex = null;
    this.padId = null;
    this.padName = '';
    this.family = 'generic';
    this.standard = true;
    this.padState = {};
    this.lastRumble = -Infinity;
    this.previousButtons = [];
    this.suppressedButtons = [];
    this.syncButtons = true;
    this.revision = 0;
    this.navDirection = 0; // the left stick's last up/down step through the menu
    this.focused = typeof document.hasFocus !== 'function' || document.hasFocus();

    window.addEventListener('blur', () => {
      this.focused = false;
      this.reset();
    });
    window.addEventListener('focus', () => {
      this.focused = true;
      this.reset();
    });
    document.addEventListener('visibilitychange', () => this.reset());
    // A pad plugged in or paired while the game runs is noticed on the next frame by update(); these events only make
    // a pad that is unplugged while the game is paused (the loop still polls) reported at once.
    window.addEventListener('gamepaddisconnected', (e) => {
      if (e.gamepad?.index === this.padIndex) this.update(0);
    });
  }

  readPad() {
    // A paired phone (phone-pad.js) is the pad while it is connected: the reader chose it to play with
    const phone = this.phone?.();
    const remote = this.remote?.read() ?? null;
    if (usablePad(phone)) return withRemote(phone, remote);
    // The remote held down is the one being played with, over a pad lying on the sofa
    if (remote && this.remote.active) return remote;
    // Some browsers expose the API but reject it through Permissions Policy.
    try {
      if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return remote;
      const pads = navigator.getGamepads();
      // The pad in use stays in use; otherwise the first with the standard layout, then the first that can play at all
      let first = null, fallback = null;
      for (let i = 0; i < (pads?.length || 0); i++) {
        const pad = pads[i];
        if (!usablePad(pad)) continue;
        if (pad.index === this.padIndex && pad.id === this.padId) return pad;
        if (pad.mapping === 'standard') first ||= pad;
        else fallback ||= pad;
      }
      return first || fallback || remote;
    } catch {
      return remote;
    }
  }

  /** The pad in use as the game reads it, for whoever takes single buttons (shooter.js). */
  readButtons() {
    const device = this.readPad();
    if (!device) return null;
    const pad = normalizePad(device, this.padState, settingsFor(device));
    return { buttons: pad.buttons.map((value) => ({ value, pressed: value > 0.5 })) };
  }

  reset() {
    this.revision++;
    this.controller.clearGamepadInput();
    const pad = this.readPad();
    if (pad && pad.index === this.padIndex && pad.id === this.padId) {
      this.previousButtons = buttons(normalizePad(pad, this.padState, settingsFor(pad)));
      this.suppressedButtons = this.previousButtons.slice();
      this.syncButtons = false;
    } else {
      this.syncButtons = true;
    }
  }

  setEnabled(enabled) {
    enabled = Boolean(enabled);
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    this.reset();
  }

  /** Shakes the pad in use for an impact of the player's at `speed` m/s, where the pad and browser support it. */
  impact(speed) {
    if (!this.connected || !this.enabled || !this.focused || document.hidden) return false;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - this.lastRumble < RUMBLE_GAP_MS) return false;
    const played = rumble(this.readPad(), impactRumble(speed));
    if (played) this.lastRumble = now;
    return played;
  }

  update(dt) {
    const device = this.readPad();
    const connected = Boolean(device);
    const changedPad = device ? device.index !== this.padIndex || device.id !== this.padId : this.connected;
    if (changedPad) {
      const previous = this.padName;
      this.controller.clearGamepadInput();
      this.padIndex = device ? device.index : null;
      this.padId = device ? device.id : null;
      this.padName = device ? padName(device.id) : '';
      this.standard = device ? device.mapping === 'standard' : true;
      this.family = device ? readLayout(device).family : 'generic';
      this.padState = {};
      this.syncButtons = true;
      this.connected = connected;
      this.callbacks.onPadChange?.({ connected, name: this.padName || previous, standard: this.standard });
    }
    this.connected = connected;
    if (!device) return;

    const pad = normalizePad(device, this.padState, settingsFor(device));
    const pressed = buttons(pad);
    if (this.syncButtons) {
      // Connecting, switching pads, or resetting must not turn a held button into a fresh action.
      this.previousButtons = pressed.slice();
      this.suppressedButtons = pressed.slice();
      this.syncButtons = false;
    }
    for (let i = 0; i < BUTTON_COUNT; i++) if (!pressed[i]) this.suppressedButtons[i] = false;
    const edge = (i) => pressed[i] && !this.previousButtons[i] && !this.suppressedButtons[i];
    const held = (i) => pressed[i] && !this.suppressedButtons[i];
    // Confirm and back sit where the pad's family puts them (Nintendo's A is on the right)
    const { confirm, back } = menuButtons(pad.family);
    // Capture edges before callbacks: changing mode or opening the map may synchronously call reset().
    // Start (9) is the game menu, Back/View (8) the inventory, up on the d-pad the map.
    const toggleMenu = edge(9), toggleInventory = edge(8), toggleMap = edge(12), closeMap = edge(back);
    const menuKeys = { up: edge(12), down: edge(13), left: edge(14), right: edge(15), accept: edge(confirm), back: edge(back) };
    const cycleCamera = Number(Boolean(edge(5))) - Number(Boolean(edge(4)));
    // Y gets in and out, as in most open-world games; the shoulder buttons step through the cameras
    const use = edge(3), recenter = edge(11), horn = edge(2);
    // In a car the d-pad's sides set the indicator stalk and the left stick's click the hazard lamps
    const crouch = edge(1);
    const signalLeft = edge(14), signalRight = edge(15), hazard = edge(10);
    this.previousButtons = pressed;

    const target = document.activeElement;
    const typing = isTypingInField({ target }) || target?.tagName === 'TEXTAREA' || target?.isContentEditable;
    if (!this.focused || document.hidden || (typeof document.hasFocus === 'function' && !document.hasFocus()) || typing) {
      this.suppressedButtons = pressed.slice();
      this.controller.clearGamepadInput();
      return;
    }

    // The start screen, before play, is driven exactly like the menu
    const bag = this.callbacks.inventory;
    const menu = this.callbacks.startScreen?.isOpen ? this.callbacks.startScreen : bag?.isOpen ? bag : this.callbacks.menu;
    if (menu?.isOpen) {
      this.controller.clearGamepadInput();
      const y = stick(pad, 0).y;
      const direction = y > 0.6 ? 1 : y < -0.6 ? -1 : 0;
      const stepped = direction !== this.navDirection ? direction : 0;
      this.navDirection = direction;
      if (toggleMenu || (toggleInventory && menu === bag)) menu.close();
      else if (menuKeys.back) menu.goBack();
      else if (menuKeys.accept) menu.activate();
      else if (menuKeys.up || stepped < 0) menu.move(-1);
      else if (menuKeys.down || stepped > 0) menu.move(1);
      else if (menuKeys.left || menuKeys.right) menu.adjust(menuKeys.right ? 1 : -1);
      return;
    }
    if (toggleMenu && this.enabled) {
      this.controller.clearGamepadInput();
      menu?.open();
      return;
    }

    if (toggleInventory && this.enabled && bag) {
      this.controller.clearGamepadInput();
      bag.open();
      return;
    }

    const revision = this.revision;
    if (toggleMap) {
      this.controller.clearGamepadInput();
      this.callbacks.onToggleMap?.();
      return;
    }
    if (!this.enabled) {
      this.controller.clearGamepadInput();
      for (let i = 0; i < BUTTON_COUNT; i++) if (i !== back && i !== 12) this.suppressedButtons[i] = pressed[i];
      if (closeMap) this.callbacks.onCloseMap?.();
      return;
    }
    if (use) this.callbacks.onInteract?.();
    if (revision !== this.revision) return;
    if (cycleCamera) this.callbacks.onCycleCamera?.(cycleCamera);
    if (revision !== this.revision) return;
    if (recenter) this.camera.resetOrbit();

    const mode = this.controller.activeMode;
    if (horn && mode === 'car') this.callbacks.onHorn?.();
    if (mode === 'car' && (signalLeft || signalRight)) this.callbacks.onSignal?.(signalLeft ? 1 : -1);
    if (mode === 'car' && hazard) this.callbacks.onHazard?.();
    const driving = mode === 'car' || mode === 'cyclist';
    // On foot the east button crouches; at the wheel or on the bike the south one is the handbrake
    if (crouch && mode === 'person') this.controller.toggleCrouch?.();
    const movement = driving ? { x: steeringAxis(pad.axes?.[0]), y: 0 } : stick(pad, 0);
    const look = stick(pad, 2);
    let drive = -movement.y;
    let vertical = 0;
    let turbo = 0;
    if (driving) {
      drive = buttonValue(pad, 7) - buttonValue(pad, 6);
    } else if (mode === 'helicopter') {
      ({ vertical, turbo } = helicopterPadInput(pad, held));
    } else if (mode === 'person') {
      // On foot the left stick's click sprints, as Shift does on the keyboard
      turbo = held(10) ? 1 : 0;
    }
    this.controller.setGamepadInput('forward', Math.max(0, drive));
    this.controller.setGamepadInput('backward', Math.max(0, -drive));
    this.controller.setGamepadInput('left', Math.max(0, -movement.x));
    this.controller.setGamepadInput('right', Math.max(0, movement.x));
    this.controller.setGamepadInput('up', mode === 'person' ? Number(Boolean(held(0))) : Math.max(0, vertical));
    this.controller.setGamepadInput('down', Math.max(0, -vertical));
    this.controller.setGamepadInput('turbo', turbo);
    this.controller.setGamepadInput('handbrake', driving ? Number(Boolean(held(0))) : 0);
    const zoom = Number(Boolean(held(13))) - Number(Boolean(held(12)));
    this.camera.applyGamepadInput(look.x, look.y, zoom, Number.isFinite(dt) ? Math.max(0, Math.min(0.1, dt)) : 0);
  }
}

export { GamepadControls, helicopterPadInput, normalizePad, usablePad, impactRumble, rumble, padName as padLabel };
