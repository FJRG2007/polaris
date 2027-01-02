// The screen before a match: open city, battle royale or arena, its game and map, and how good the bots are. It also
// shows how the last match ended. It is a modal
// <dialog> like the game menu, so the keyboard, the mouse and a gamepad (move/activate/goBack/close) all work it.

import { storageKey } from '../config.js';
import { drawLocker } from './locker.js';
import { onLocaleChange, t } from '../i18n.js';
import { ARENA_GAMES, ARENA_MAP_IDS, DIFFICULTIES, MATCH_MODES, parseArenaMode, readSettings } from '../modes/match.js';

function saved() {
  try { return JSON.parse(localStorage.getItem(storageKey('match'))); } catch { return null; }
}

// One press must not both open this screen and answer it: a held key repeats, and a TV remote's OK arrives twice
const ARM_MS = 400;

/** A map at random, never the one just played (remembered, so a reload does not repeat it either). */
function randomMap() {
  let last = null;
  try { last = localStorage.getItem(storageKey('match-map')); } catch { /* Storage is optional. */ }
  const rest = ARENA_MAP_IDS.filter((id) => id !== last);
  const map = rest[Math.floor(Math.random() * rest.length)];
  try { localStorage.setItem(storageKey('match-map'), map); } catch { /* Storage is optional. */ }
  return map;
}

export class MatchLobby {
  /**
   * @param {{ onStart: (settings: object) => void, onOpenChange: (open: boolean) => void,
   *   onReady?: (on: boolean) => void, stage?: (dialog: HTMLElement) => { dispose: () => void },
   *   look?: { get: () => object, set: (look: object) => void } }} options `stage` builds the scene behind the screen
   *   (lobby-scene.js), kept while it is open; `look` offers the locker
   */
  constructor({ onStart, onOpenChange, onReady = () => {}, stage = null, look = null }) {
    this.look = look;
    this.locker = false; // the locker is on screen in place of the match choices
    this.onStart = onStart;
    this.onOpenChange = onOpenChange;
    this.onReady = onReady;
    this.stage = stage;
    this.scene = null;
    this.readied = false;
    this.settings = readSettings(saved());
    this.result = null;
    this.isOpen = false;
    this.shown = false; // opened once: the way to play has been chosen
    this.openedAt = 0;
    // What each kind goes back to when it is picked again
    const arena = parseArenaMode(this.settings.mode);
    this.last = {
      royale: Object.hasOwn(MATCH_MODES, this.settings.mode) ? this.settings.mode : 'solo',
      game: arena?.game ?? 'tdm', map: arena?.map ?? 'auto'
    };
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
      const { lobbyKind, lobbyMode, lobbyGame, lockerSlot, lockerId } = button.dataset;
      if (lockerSlot) {
        this.look.set({ ...this.look.get(), [lockerSlot]: lockerId });
        this.draw();
        this.focus(`[data-locker-id="${lockerId}"]`);
      } else if (button.dataset.lobbyLocker) this.showLocker(button.dataset.lobbyLocker === 'open');
      else if (lobbyKind) this.pick(this.modeOf(lobbyKind), `[data-lobby-kind="${lobbyKind}"]`);
      else if (lobbyMode) this.pick(lobbyMode, `[data-lobby-mode="${lobbyMode}"]`);
      else if (lobbyGame) this.pick(`${lobbyGame}@${this.last.map}`, `[data-lobby-game="${lobbyGame}"]`);
      else if (button.dataset.lobbyMap) this.cycleMap();
      else if (button.dataset.lobbyDifficulty) this.cycleDifficulty();
      else if (button.dataset.lobbyReady) this.toggleReady();
      else if (button.dataset.lobbyStart) this.start();
    });
    this.dialog.addEventListener('cancel', (e) => e.preventDefault());
    // While the screen is open no key reaches the game
    window.addEventListener('keydown', (e) => {
      if (!this.isOpen) return;
      e.stopImmediatePropagation();
      if (!e.code.startsWith('Arrow')) return;
      e.preventDefault();
      this.move(e.code === 'ArrowDown' || e.code === 'ArrowRight' ? 1 : -1);
    }, true);
    onLocaleChange(() => {
      if (this.isOpen) this.draw();
    });
  }

  /** @param {object | null} [result] how the match just played ended (match.js or arena.js) */
  open(result = null) {
    this.result = result;
    this.shown = true;
    this.draw();
    if (this.isOpen) return;
    this.isOpen = true;
    this.locker = false;
    this.openedAt = performance.now();
    this.readied = false;
    this.scene = this.stage?.(this.dialog) ?? null;
    this.dialog.classList.toggle('lobby-stage', Boolean(this.scene));
    this.draw();
    this.dialog.showModal();
    this.focus('[data-lobby-ready], [data-lobby-start]');
    this.onOpenChange(true);
  }

  showLocker(on) {
    this.locker = on && Boolean(this.look);
    this.draw();
    this.focus(this.locker ? '[data-locker-id][aria-pressed="true"]' : '[data-lobby-locker]');
  }

  /** Leaves the screen and lets go of the scene behind it; also how a host's start takes it down. */
  dismiss() {
    if (!this.isOpen) return false;
    this.isOpen = false;
    this.dialog.close();
    this.scene?.dispose();
    this.scene = null;
    return true;
  }

  /** In somebody else's session: says this player is set, which the others see by their name. */
  toggleReady() {
    this.readied = !this.readied;
    this.onReady(this.readied);
    this.draw();
    this.focus('[data-lobby-ready]');
  }

  /** The session's host or pick changed. A follower is shown the host's pick, to start it. */
  follow(session) {
    const picked = session.choice && readSettings(session.choice);
    const changed = !session.lead && picked && (picked.mode !== this.settings.mode || picked.difficulty !== this.settings.difficulty || !this.session.choice);
    this.session = session;
    if (changed) this.settings = picked;
    if (changed && this.shown && !this.isOpen) this.open();
    else if (this.isOpen) this.draw();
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
    this.panel.classList.add('lobby');
    this.add('h2', 'menu-head', t(this.locker ? 'locker.title' : 'lobby.title')).id = 'lobby-title';
    if (this.locker) {
      drawLocker(this.add('div', 'locker', ''), this.look.get());
      this.add('button', 'menu-item lobby-start', t('locker.done'), { lobbyLocker: 'close' });
      return;
    }
    if (this.result) this.drawResult(this.result);
    const follows = !this.session.lead;
    if (follows) this.add('p', 'menu-note', t(this.session.choice ? 'lobby.hostPick' : 'lobby.waiting')).setAttribute('role', 'status');
    const { mode } = this.settings;
    const arena = parseArenaMode(mode);
    const kind = mode === 'free' ? 'free' : arena ? 'arena' : 'royale';
    const row = () => this.add('div', 'lobby-row', '');
    const choice = (parent, label, data, chosen) => {
      const button = this.add('button', `menu-item lobby-choice${chosen ? ' active' : ''}`, label, data, parent);
      button.setAttribute('aria-pressed', String(chosen));
      button.disabled = follows;
    };
    const kinds = row();
    for (const name of ['free', 'royale', 'arena']) choice(kinds, t(`lobby.kinds.${name}`), { lobbyKind: name }, name === kind);
    if (kind === 'royale') {
      const sizes = row();
      for (const size of Object.keys(MATCH_MODES)) choice(sizes, t(`lobby.modes.${size}`), { lobbyMode: size }, size === mode);
    } else if (arena) {
      const games = row();
      for (const game of ARENA_GAMES) choice(games, t(`lobby.games.${game}`), { lobbyGame: game }, game === arena.game);
    }
    this.add('p', 'menu-note', t(arena ? `lobby.goals.${arena.game}` : `lobby.goals.${kind}`));
    if (arena) {
      this.add('button', 'menu-item menu-option', t('lobby.map', { map: t(`lobby.maps.${arena.map}`) }), { lobbyMap: 'next' }).disabled = follows;
    }
    if (kind !== 'free') {
      this.add('button', 'menu-item menu-option', t('lobby.difficulty', { level: t(`lobby.levels.${this.settings.difficulty}`) }), { lobbyDifficulty: 'next' }).disabled = follows;
    }
    // Following a host who has picked: ready is the main thing to do, and playing at once stays possible
    if (follows && this.session.choice) {
      this.add('button', 'menu-item lobby-start', t(this.readied ? 'lobby.unready' : 'lobby.ready'), { lobbyReady: 'go' })
        .setAttribute('aria-pressed', String(this.readied));
      this.add('button', 'menu-item menu-option', t('lobby.playNow'), { lobbyStart: 'go' });
    } else this.add('button', 'menu-item lobby-start', t('lobby.start'), { lobbyStart: 'go' });
    if (this.look) this.add('button', 'menu-item menu-option', t('locker.title'), { lobbyLocker: 'open' });
  }

  drawResult(result) {
    const outcome = result.draw ? 'draw' : result.won ? 'won' : 'lost';
    const text = result.kind
      ? `${t(`lobby.result.${outcome}`)} ${t(result.kind === 'ffa' || result.kind === 'gun' ? 'lobby.score.solo' : 'lobby.score.teams', result)}`
      : t(result.won ? 'lobby.won' : 'lobby.lost', { place: result.place });
    this.add('p', 'menu-note lobby-result', text).setAttribute('role', 'status');
  }

  modeOf(kind) {
    if (kind === 'free') return 'free';
    return kind === 'royale' ? this.last.royale : `${this.last.game}@${this.last.map}`;
  }

  pick(mode, focus) {
    this.settings = readSettings({ ...this.settings, mode });
    const arena = parseArenaMode(this.settings.mode);
    if (arena) Object.assign(this.last, { game: arena.game, map: arena.map });
    else if (this.settings.mode !== 'free') this.last.royale = this.settings.mode;
    this.draw();
    this.focus(focus);
  }

  cycleMap() {
    const maps = ['auto', ...ARENA_MAP_IDS];
    const { game, map } = parseArenaMode(this.settings.mode);
    this.pick(`${game}@${maps[(maps.indexOf(map) + 1) % maps.length]}`, '[data-lobby-map]');
  }

  cycleDifficulty() {
    const levels = Object.keys(DIFFICULTIES);
    this.settings = readSettings({ ...this.settings, difficulty: levels[(levels.indexOf(this.settings.difficulty) + 1) % levels.length] });
    this.draw();
    this.focus('[data-lobby-difficulty]');
  }

  start() {
    if (!this.isOpen || performance.now() - this.openedAt < ARM_MS) return;
    try { localStorage.setItem(storageKey('match'), JSON.stringify(this.settings)); } catch { /* Storage is optional. */ }
    this.dismiss();
    // A random map is settled here, so everybody in a call is told the same one
    const arena = parseArenaMode(this.settings.mode);
    const played = arena?.map === 'auto' && this.session.lead ? { ...this.settings, mode: `${arena.game}@${randomMap()}` } : this.settings;
    this.onStart(played);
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

  /** Gamepad B: out of the locker; nothing is behind this screen. */
  goBack() {
    if (this.locker) this.showLocker(false);
  }

  /** Gamepad Start: play with what is chosen. */
  close() {
    this.start();
  }
}
