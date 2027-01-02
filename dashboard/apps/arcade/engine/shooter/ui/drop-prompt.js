// The prompt of a drop: the key that jumps or opens the glider, what it does and how high the player is.

import { formatNumber, t } from '../i18n.js';
import { bindings, keyLabel } from '../input/keybindings.js';

export class DropPrompt {
  constructor() {
    this.root = null;
    this.text = '';
  }

  /** `phase`: 'bus' | 'fall' | 'glide', or null to take it down. `height` in metres over what is below. */
  set(phase, height = 0) {
    if (typeof document === 'undefined') return;
    const action = phase === 'bus' || phase === 'fall' ? t(`shooter.dropAction.${phase}`) : '';
    const text = phase ? `${phase}|${action}|${Math.max(0, Math.round(height))}` : '';
    if (text === this.text) return;
    this.text = text;
    if (!phase) {
      this.root?.remove();
      this.root = null;
      return;
    }
    if (!this.root) {
      this.root = document.createElement('div');
      this.root.className = 'drop-prompt';
      this.root.setAttribute('role', 'status');
      this.key = this.root.appendChild(document.createElement('kbd'));
      this.action = this.root.appendChild(document.createElement('span'));
      this.height = this.root.appendChild(document.createElement('small'));
      this.height.setAttribute('aria-hidden', 'true');
      document.body.append(this.root);
    }
    this.key.hidden = !action;
    this.action.hidden = !action;
    this.key.textContent = keyLabel(bindings.keys.jump, t);
    this.action.textContent = action;
    this.height.textContent = t('shooter.altitude', { metres: formatNumber(Math.max(0, Math.round(height))) });
  }
}
