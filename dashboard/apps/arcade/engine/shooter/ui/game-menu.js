// The game menu (Esc, the menu button, or Start on a gamepad): resume, graphics, controls, sound and, when the
// framing page can take the reader back to its list of games, exit. In a call it also has the call's microphone, the
// way back to the call and the hang-up: the call's own bar is out of reach of a gamepad, and of the keyboard while the
// game has it. The game pauses while it is open (main.js stops
// the simulation and the sound) and the keyboard drives only the menu. It is a modal <dialog>, so focus stays inside
// it and it sits above every popover.
import { t, formatNumber, onLocaleChange } from '../i18n.js';
import { drawLocker } from './locker.js';
import { callAction, callControls, exitAvailable, exitGame, onCallControls, onExitAvailability } from '../embed.js';

import { DEFAULT_BINDINGS, bindings, canonical, keyLabel } from '../input/keybindings.js';
const VIEWS = ['main', 'graphics', 'controls', 'sound', 'locker'];
const FOCUSABLE = 'button:not([hidden]):not(:disabled), input:not(:disabled)';

class GameMenu {
  /**
   * @param {object} options
   * @param {object} options.audio        WorldAudioSystem
   * @param {() => string} options.mode   the active mode
   * @param {(mode: string) => Array} options.controls  sections of [keys, label] rows for the Controls page
   * @param {() => string} options.quality  the graphics setting's name, for the main page
   * @param {(open: boolean) => void} options.onOpenChange
   * @param {() => boolean} options.blocked  something else owns Esc right now (the map, a popover)
   * @param {() => void} [options.freeMouse]  gives the pointer back to reach the on-screen controls while playing
   * @param {{ get: () => object, set: (look: object) => void }} [options.wardrobe]  the locker, where there is one
   */
  constructor({ audio, mode, controls, quality, onOpenChange, blocked, look = null, freeMouse = () => {}, wardrobe = null }) {
    this.wardrobe = wardrobe;
    this.freeMouse = freeMouse;
    this.audio = audio;
    this.mode = mode;
    this.controls = controls;
    this.quality = quality;
    this.onOpenChange = onOpenChange;
    this.blocked = blocked;
    this.dialog = document.getElementById('game-menu');
    this.title = document.getElementById('menu-title');
    this.back = this.dialog.querySelector('[data-menu-back]');
    this.exitButton = this.dialog.querySelector('[data-menu-action="exit"]');
    this.callButtons = [...this.dialog.querySelectorAll('[data-call-action]')];
    this.micButton = this.dialog.querySelector('[data-call-action="mic"]');
    this.soundToggle = document.getElementById('menu-sound-toggle');
    this.volume = document.getElementById('menu-volume');
    this.volumeValue = document.getElementById('menu-volume-value');
    // Look sensitivity (mouse, touch and the right stick on foot): { get(): number, set(value) }, 1 = 100 %
    this.lookSetting = look;
    this.look = document.getElementById('menu-look');
    this.lookValue = document.getElementById('menu-look-value');
    this.invert = document.getElementById('menu-invert-y');
    this.lockOpenedAt = -Infinity;
    this.view = 'main';
    this.isOpen = false;

    this.dialog.addEventListener('click', (e) => {
      // A click on the backdrop (the dialog element itself, outside the panel) resumes
      if (e.target === this.dialog) return this.close();
      const target = e.target instanceof Element ? e.target.closest('button') : null;
      if (!target) return;
      if (target.dataset.lockerSlot) {
        this.wardrobe.set({ ...this.wardrobe.get(), [target.dataset.lockerSlot]: target.dataset.lockerId });
        this.refresh();
      }
      else if (target.dataset.menuOpen) this.show(target.dataset.menuOpen);
      else if (target.hasAttribute('data-menu-back')) this.show('main');
      else if (target.dataset.menuAction === 'pair') this.pads?.pair();
      else if (target.dataset.menuAction === 'resume') this.close();
      else if (target.dataset.menuAction === 'lobby') {
        this.close();
        this.lobby?.open();
      }
      else if (target.dataset.menuAction === 'toolbar') {
        // Closing takes the mouse back, so it is given up after
        this.close();
        this.freeMouse();
      }
      else if (target.dataset.menuAction === 'hud') {
        this.close();
        this.freeMouse();
        this.hudLayout?.edit();
      }
      else if (target.dataset.menuAction === 'exit') exitGame();
      else if (target.dataset.callAction) {
        callAction(target.dataset.callAction);
        // Leaving takes the game away; the microphone keeps the menu open, to see it change
        if (target.dataset.callAction !== 'mic') this.close();
      }
      else if (target.hasAttribute('data-menu-close')) this.close();
    });
    // The browser's own Esc handling would close the dialog without the game knowing why
    this.dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.close();
    });
    this.soundToggle.addEventListener('click', () => this.audio.setEnabled(!this.audio.enabled));
    this.volume.addEventListener('input', () => this.audio.setVolume(Number(this.volume.value) / 100));
    this.look?.addEventListener('input', () => this.setLook(Number(this.look.value) / 100));
    this.invert?.addEventListener('click', () => {
      this.lookSetting?.setInverted?.(!this.lookSetting.inverted());
      this.refresh();
    });
    document.getElementById('btn-menu')?.addEventListener('click', () => this.open());

    this.capturing = null;
    this.swapped = null;
    this.bindingsRoot = document.getElementById('menu-bindings');
    this.bindingsRoot?.addEventListener('click', (e) => {
      const button = e.target instanceof Element ? e.target.closest('button') : null;
      if (!button) return;
      const { mode, action } = button.dataset;
      if (mode) bindings.setMode(mode, bindings.modes[mode] === 'hold' ? 'toggle' : 'hold');
      else if (action) this.capture(action);
      else bindings.reset();
    });
    // A mouse button can be bound too, pressed anywhere while the menu waits for it
    window.addEventListener('mousedown', (e) => {
      if (!this.capturing) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.assign(`Mouse${e.button}`);
    }, true);
    bindings.onChange(() => this.drawBindings());

    // Capture, ahead of every other key handler in the page: while the menu is open no key reaches the game
    window.addEventListener('keydown', (e) => this.onKey(e), true);
    onExitAvailability(() => this.refresh());
    onCallControls(() => this.refresh());
    onLocaleChange(() => this.refresh());
    this.refresh();
  }

  onKey(e) {
    if (!this.isOpen) {
      // The menu's own key opens it too, from the game itself
      const inGame = !document.activeElement || document.activeElement === document.body || document.activeElement.tagName === 'CANVAS';
      if ((e.code !== 'Escape' && !(canonical(e.code) === DEFAULT_BINDINGS.menu && inGame)) || e.repeat || this.blocked()) return;
      e.preventDefault();
      this.open();
      return;
    }
    e.stopImmediatePropagation();
    if (this.capturing) {
      e.preventDefault();
      if (e.code === 'Escape') this.capture(null);
      else if (!e.repeat) this.assign(e.code);
      return;
    }
    // The same press that freed the mouse must not close the menu it opened
    if (e.code === 'Escape' && performance.now() - this.lockOpenedAt < 300) return e.preventDefault();
    const onRange = e.target instanceof HTMLInputElement && e.target.type === 'range';
    if (e.code === 'Escape') {
      e.preventDefault();
      this.close();
    } else if (e.code === 'ArrowDown' || e.code === 'ArrowUp') {
      if (onRange) return;
      e.preventDefault();
      this.move(e.code === 'ArrowDown' ? 1 : -1);
    } else if ((e.code === 'ArrowLeft' || e.code === 'Backspace') && !onRange && this.view !== 'main') {
      e.preventDefault();
      this.show('main');
    }
  }

  open() {
    if (this.isOpen || this.blocked()) return;
    this.isOpen = true;
    this.show('main');
    this.dialog.showModal();
    this.focusFirst();
    this.onOpenChange(true);
  }

  openFromLockLoss() {
    if (this.isOpen) return;
    this.open();
    if (this.isOpen) this.lockOpenedAt = performance.now();
  }

  /** Waits for the key or button that `action` is to have; null stops waiting. */
  capture(action) {
    this.capturing = action;
    this.swapped = null;
    this.drawBindings();
  }

  assign(code) {
    const action = this.capturing;
    const { ok, swapped } = bindings.bind(action, code);
    // A code this action cannot have leaves the menu waiting
    if (!ok) return;
    this.capturing = null;
    this.swapped = swapped;
    this.drawBindings();
  }

  drawBindings() {
    const root = this.bindingsRoot;
    if (!root) return;
    const focused = document.activeElement?.dataset?.action ?? document.activeElement?.dataset?.mode;
    const actionName = (action) => (action.startsWith('weapon') ? t('menu.actions.weapon', { number: Number(action.slice(6)) }) : t(`menu.actions.${action}`));
    const row = (data, name, value) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'menu-item menu-option';
      Object.assign(button.dataset, data);
      const label = document.createElement('span');
      label.className = 'menu-name';
      label.textContent = name;
      const chosen = document.createElement('kbd');
      chosen.textContent = value;
      button.append(label, chosen);
      return button;
    };
    const rows = Object.keys(bindings.modes).map((mode) => row({ mode }, t(`menu.${mode}Mode`), t(`menu.${bindings.modes[mode]}`)));
    for (const action of Object.keys(bindings.keys)) {
      rows.push(row({ action }, actionName(action), this.capturing === action ? t('menu.pressKey') : keyLabel(bindings.keys[action], t)));
    }
    const note = document.createElement('p');
    note.className = 'menu-note';
    note.setAttribute('role', 'status');
    note.textContent = this.swapped ? t('menu.swapped', { action: actionName(this.swapped) }) : '';
    note.hidden = !this.swapped;
    rows.push(note, row({ reset: 'true' }, t('menu.resetKeys'), ''));
    rows.at(-1).querySelector('kbd').remove();
    root.replaceChildren(...rows);
    if (focused) root.querySelector(`[data-action="${focused}"], [data-mode="${focused}"]`)?.focus();
  }

  close() {
    if (!this.isOpen) return;
    this.capturing = this.swapped = null;
    this.isOpen = false;
    this.dialog.close();
    this.onOpenChange(false);
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  /** Shows one page of the menu, with the way back on every page but the first. */
  show(view) {
    if (!VIEWS.includes(view)) return;
    const from = this.view;
    this.view = view;
    for (const el of this.dialog.querySelectorAll('[data-view]')) el.hidden = el.dataset.view !== view;
    this.back.hidden = view === 'main';
    this.refresh();
    if (!this.isOpen) return;
    if (view === 'main' && from !== 'main') this.dialog.querySelector(`[data-menu-open="${from}"]`)?.focus();
    else this.focusFirst();
  }

  items() {
    const page = this.dialog.querySelector(`[data-view="${this.view}"]`);
    return [...(this.view === 'main' ? [] : [this.back]), ...page.querySelectorAll(FOCUSABLE)].filter((el) => !el.hidden);
  }

  focusFirst() {
    const items = this.items();
    (items.find((el) => el !== this.back && el.classList.contains('active')) || items.find((el) => el !== this.back) || items[0])?.focus();
  }

  /** Moves the focus to the next (1) or previous (-1) item of the page, wrapping around. */
  move(step) {
    const items = this.items();
    if (!items.length) return;
    const at = items.indexOf(document.activeElement);
    items[(at + step + items.length) % items.length].focus();
  }

  /** Gamepad A: presses the focused item. */
  activate() {
    const el = document.activeElement;
    if (el instanceof HTMLButtonElement && this.dialog.contains(el)) el.click();
  }

  setLook(value) {
    this.lookSetting?.set(value);
    this.refresh();
  }

  /** Gamepad left and right: the volume or the look sensitivity, when it has the focus. */
  adjust(step) {
    if (this.look && document.activeElement === this.look) {
      this.setLook((Number(this.look.value) + step * 10) / 100);
      return;
    }
    if (document.activeElement !== this.volume) return;
    this.volume.value = String(Math.max(0, Math.min(100, Number(this.volume.value) + step * 10)));
    this.audio.setVolume(Number(this.volume.value) / 100);
  }

  /** Gamepad B: one page back, or resume from the first. */
  goBack() {
    if (this.view === 'main') this.close();
    else this.show('main');
  }

  /** Redraws what depends on the game's state or the language. */
  refresh() {
    this.title.textContent = t(this.view === 'main' ? 'menu.title' : `menu.${this.view}`);
    this.exitButton.hidden = !exitAvailable();
    const call = callControls();
    for (const button of this.callButtons) button.hidden = !call;
    if (call) {
      this.micButton.querySelector('.menu-name').textContent = t(call.micOn ? 'menu.callMute' : 'menu.callUnmute');
      this.micButton.setAttribute('aria-pressed', String(!call.micOn));
    }
    const audio = this.audio;
    const value = (name, text) => {
      const el = this.dialog.querySelector(`[data-menu-value="${name}"]`);
      if (el) el.textContent = text;
    };
    value('graphics', this.quality());
    value('pads', this.pads?.status() ?? '');
    value('sound', !audio.supported ? '' : audio.enabled ? formatNumber(audio.volume, { style: 'percent' }) : t('menu.off'));
    this.soundToggle.setAttribute('aria-checked', String(audio.enabled));
    this.soundToggle.disabled = !audio.supported;
    this.volume.disabled = !audio.supported || !audio.enabled;
    this.volume.value = String(Math.round(audio.volume * 100));
    this.volume.setAttribute('aria-valuetext', formatNumber(audio.volume, { style: 'percent' }));
    this.volumeValue.textContent = formatNumber(audio.volume, { style: 'percent' });
    document.getElementById('menu-sound-unavailable').hidden = audio.supported;
    if (this.look && this.lookSetting) {
      const look = this.lookSetting.get();
      const text = formatNumber(look, { style: 'percent' });
      this.look.value = String(Math.round(look * 100));
      this.look.setAttribute('aria-valuetext', text);
      this.lookValue.textContent = text;
    }
    this.invert?.setAttribute('aria-checked', String(Boolean(this.lookSetting?.inverted?.())));
    if (this.view === 'locker' && this.wardrobe) drawLocker(document.getElementById('menu-locker'), this.wardrobe.get());
    if (this.view === 'controls') {
      this.drawBindings();
      this.drawControls();
    }
  }

  drawControls() {
    const root = document.getElementById('menu-controls');
    const sections = this.controls(this.mode()).map(({ title, rows }) => {
      const section = document.createElement('section');
      section.className = 'menu-keys';
      const heading = document.createElement('h3');
      heading.textContent = title;
      const list = document.createElement('dl');
      for (const [keys, label] of rows) {
        const row = document.createElement('div');
        const term = document.createElement('dt');
        for (const key of keys) {
          const kbd = document.createElement('kbd');
          kbd.textContent = key;
          term.appendChild(kbd);
        }
        const what = document.createElement('dd');
        what.textContent = label;
        row.append(term, what);
        list.appendChild(row);
      }
      section.append(heading, list);
      return section;
    });
    root.replaceChildren(...sections);
  }
}

export { GameMenu };
