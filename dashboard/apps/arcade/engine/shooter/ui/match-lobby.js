// The screen before a match: the mode and how good the bots are. It also shows how the last match ended. It is a modal
// <dialog> like the game menu, so the keyboard, the mouse and a gamepad (move/activate/goBack/close) all work it.

import { storageKey } from '../config.js';
import { onLocaleChange, t } from '../i18n.js';
import { DIFFICULTIES, MATCH_MODES, readSettings } from '../modes/match.js';

function saved() {
  try { return JSON.parse(localStorage.getItem(storageKey('match'))); } catch { return null; }
}

export class MatchLobby {
  /** @param {{ onStart: (settings: object) => void, onOpenChange: (open: boolean) => void }} options */
  constructor({ onStart, onOpenChange }) {
    this.onStart = onStart;
    this.onOpenChange = onOpenChange;
    this.settings = readSettings(saved());
    this.result = null;
    this.isOpen = false;
    // With others: one player picks for everybody (embed.js matchSession)
    this.session = { lead: true, choice: null };
    this.dialog = document.createElement('dialog');
    this.dialog.className = 'game-menu';
    this.dialog.setAttribute('aria-labelledby', 'lobby-title');
    this.panel = document.createElement('div');
    this.panel.className = 'panel menu-panel';
    this.dialog.append(this.panel);
    document.body.append(this.dialog);
    this.dialog.addEventListener('click', (e) => {
      const button = e.target instanceof Element ? e.target.closest('button') : null;
      if (!button) return;
      if (button.dataset.lobbyMode) this.pick({ mode: button.dataset.lobbyMode });
      else if (button.dataset.lobbyDifficulty) this.cycleDifficulty();
      else if (button.dataset.lobbyStart) this.start();
    });
    this.dialog.addEventListener('cancel', (e) => e.preventDefault());
    // While the screen is open no key reaches the game
    window.addEventListener('keydown', (e) => {
      if (!this.isOpen) return;
      e.stopImmediatePropagation();
      if (e.code !== 'ArrowDown' && e.code !== 'ArrowUp') return;
      e.preventDefault();
      this.move(e.code === 'ArrowDown' ? 1 : -1);
    }, true);
    onLocaleChange(() => {
      if (this.isOpen) this.draw();
    });
  }

  /** @param {{ won: boolean, place: number } | null} [result] how the match just played ended */
  open(result = null) {
    this.result = result;
    this.draw();
    if (this.isOpen) return;
    this.isOpen = true;
    this.dialog.showModal();
    this.focus('[data-lobby-start]');
    this.onOpenChange(true);
  }

  /**
   * The session's host or pick changed. A follower sees the host's pick here, and one already playing is moved into it.
   */
  follow(session) {
    const picked = session.choice && readSettings(session.choice);
    const changed = !session.lead && picked && (picked.mode !== this.settings.mode || picked.difficulty !== this.settings.difficulty || !this.session.choice);
    this.session = session;
    if (changed) this.settings = picked;
    if (this.isOpen) this.draw();
    else if (changed) this.onStart(this.settings);
  }

  focus(selector) {
    this.panel.querySelector(selector)?.focus();
  }

  add(tag, className, text, data = {}, parent = this.panel) {
    const el = document.createElement(tag);
    el.className = className;
    el.textContent = text;
    if (tag === 'button') el.type = 'button';
    Object.assign(el.dataset, data);
    parent.append(el);
    return el;
  }

  draw() {
    this.panel.replaceChildren();
    this.add('h2', 'menu-head', t('lobby.title')).id = 'lobby-title';
    if (this.result) {
      this.add('p', 'menu-note', t(this.result.won ? 'lobby.won' : 'lobby.lost', { place: this.result.place })).setAttribute('role', 'status');
    }
    const follows = !this.session.lead;
    if (follows) this.add('p', 'menu-note', t(this.session.choice ? 'lobby.hostPick' : 'lobby.waiting')).setAttribute('role', 'status');
    for (const mode of [...Object.keys(MATCH_MODES), 'free']) {
      const chosen = mode === this.settings.mode;
      const button = this.add('button', `menu-item menu-option${chosen ? ' active' : ''}`, '', { lobbyMode: mode });
      button.setAttribute('aria-pressed', String(chosen));
      button.disabled = follows;
      this.add('span', 'menu-name', t(`lobby.modes.${mode}`), {}, button);
      if (chosen) this.add('kbd', '', '✓', {}, button);
    }
    if (this.settings.mode !== 'free') {
      this.add('button', 'menu-item menu-option', t('lobby.difficulty', { level: t(`lobby.levels.${this.settings.difficulty}`) }), { lobbyDifficulty: 'next' }).disabled = follows;
    }
    this.add('button', 'menu-item', t('lobby.start'), { lobbyStart: 'go' });
  }

  pick(change) {
    this.settings = readSettings({ ...this.settings, ...change });
    this.draw();
    this.focus(`[data-lobby-mode="${this.settings.mode}"]`);
  }

  cycleDifficulty() {
    const levels = Object.keys(DIFFICULTIES);
    this.settings = readSettings({ ...this.settings, difficulty: levels[(levels.indexOf(this.settings.difficulty) + 1) % levels.length] });
    this.draw();
    this.focus('[data-lobby-difficulty]');
  }

  start() {
    if (!this.isOpen) return;
    try { localStorage.setItem(storageKey('match'), JSON.stringify(this.settings)); } catch { /* Storage is optional. */ }
    this.isOpen = false;
    this.dialog.close();
    this.onStart(this.settings);
    this.onOpenChange(false);
  }

  move(step) {
    const items = [...this.panel.querySelectorAll('button:not(:disabled)')];
    const at = items.indexOf(document.activeElement);
    items[(at + step + items.length) % items.length]?.focus();
  }

  /** Gamepad A: presses the focused item. */
  activate() {
    if (this.dialog.contains(document.activeElement)) document.activeElement.click();
  }

  adjust() {}

  /** Gamepad B: nothing is behind this screen. */
  goBack() {}

  /** Gamepad Start: play with what is chosen. */
  close() {
    this.start();
  }
}
