// The line under the crosshair that says what the interact key does here: "E Drive". It is a button, so a finger can
// press it where there is no keyboard. It shows while there is something to get into, briefly after getting in, and
// for a moment with the reason when getting out is refused.

import { t } from '../i18n.js';
import { bindings, keyLabel } from '../input/keybindings.js';

const EXIT_HINT_SECONDS = 4;
const REFUSED_SECONDS = 2;

class VehiclePrompt {
  /** @param {() => void} onPress  @param {HTMLElement} [root] */
  constructor(onPress, root = document.body) {
    this.el = document.createElement('button');
    this.el.type = 'button';
    this.el.dataset.vehiclePrompt = '';
    this.el.style.cssText = 'position:fixed;left:50%;bottom:24%;transform:translateX(-50%);z-index:20;display:none;'
      + 'gap:10px;align-items:center;max-width:90vw;padding:8px 16px 8px 8px;border:1px solid rgba(255,255,255,.18);'
      + 'border-radius:10px;background:rgba(12,14,18,.78);color:#fff;font:600 15px/1.3 system-ui,sans-serif;cursor:pointer';
    this.key = document.createElement('kbd');
    this.key.style.cssText = 'min-width:28px;padding:3px 7px;border-radius:6px;background:#fff;color:#111;'
      + 'font:700 14px system-ui,sans-serif;text-align:center';
    this.label = document.createElement('span');
    this.el.append(this.key, this.label);
    this.el.hidden = true;
    this.el.addEventListener('click', (e) => {
      e.preventDefault();
      this.el.blur();
      onPress();
    });
    root.appendChild(this.el);
    this.time = 0;
    this.driving = false;
    this.exitUntil = 0;
    this.refused = null;
    this.refusedUntil = 0;
  }

  /** Says why the key did nothing, for a moment. */
  refuse(reason) {
    this.refused = reason;
    this.refusedUntil = this.time + REFUSED_SECONDS;
  }

  /** @param {number} dt  @param {ReturnType<typeof import('./interaction.js').interaction>} action */
  update(dt, action) {
    this.time += dt;
    const driving = action?.type === 'exit';
    if (driving && !this.driving) this.exitUntil = this.time + EXIT_HINT_SECONDS;
    this.driving = driving;
    let text = null;
    if (action?.type === 'enter') text = t(`shooter.vehicle.${action.verb}`);
    else if (action?.type === 'loot') text = t(`shooter.loot.${action.found.type}`);
    else if (driving && this.time < this.refusedUntil) text = t(`shooter.vehicle.${this.refused}`);
    else if (driving && !action.blocked && this.time < this.exitUntil) text = t('shooter.vehicle.leave');
    this.el.hidden = text === null;
    this.el.style.display = text === null ? 'none' : 'flex';
    if (text === null) return;
    const key = keyLabel(bindings.keys.interact, t);
    if (this.key.textContent !== key) this.key.textContent = key;
    if (this.label.textContent !== text) this.label.textContent = text;
  }
}

export { VehiclePrompt };
