// The page's side of the embed contract: what it tells the page that framed it
// (Polaris, at the origin of this page's URL: the frame is sandboxed, so the page's own origin is opaque) and
// what it accepts from it. The contract itself is
// written down in the app's README (`apps/arcade/README.md`).
//
// Out: polaris-game:hello                                      (once, as the page starts: asks for setup)
//      polaris-game:progress { stage: 'data' | 'build' | 'compile', done: 0..1 }
//      polaris-game:ready                                      (once; takes back a failed sent before it)
//      polaris-game:failed { reason: 'graphics' | 'data' | 'error' }
//      polaris-game:state { x, y, z, heading, mode, speed, lamps? }   (10 a second, while joined)
//                                                              lamps: { brake 0..1, reverse, signal -1|0|1 }, only while one is lit
//                                                              aim: true, only while a weapon is raised on foot
//      polaris-game:exit                                       (the reader chose Exit game in the menu)
//      polaris-game:event { event }                           (a change to the world shared with the others, net/protocol.js)
//      polaris-game:call-action { action: 'mic' | 'leave-game' | 'leave-call' }   (a call control in the menu)
//      polaris-game:rooms                                      (the reader chose Play with others on the start screen)
//      polaris-game:look { look: { outfit, glider } }          (equipped in the locker; the page saves it)
// In:  polaris-game:setup { locale, messages, exit, rooms? }    (the reader's words; whether Exit game is offered;
//                                                              rooms: 'on' | 'denied' | 'off', Play with others; screen: 'tv' on a TV;
//                                                              controllers: the player's button remapping;
//                                                              look: the outfit and glider the account wears)
//      polaris-game:join { self: { id, name } }
//      polaris-game:players { players: [{ id, name, x, y, z, heading, mode, lamps? }] }   (everyone else, replaces the last list)
//      polaris-game:event { from, host, event }               (another player's change; host: they lead the session)
//      polaris-game:leave
//      polaris-game:call { controls, micOn }                  (whether the menu offers the call's controls)

import { applyCatalog, keepFallback, readCatalog } from './i18n.js';
import { storageKey } from './config.js';
import { readLook } from '../../src/lib/cosmetics/catalog.ts';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../../src/lib/controllers/input.ts';

const embedded = window.parent !== window;
const MODES = new Set(['person', 'car', 'cyclist', 'helicopter']);
const MAX_PLAYERS = 32;

// A host that never answers the hello (none framing the page, or a broken one) leaves the English words
const SETUP_WAIT_MS = 2000;

let finished = false;
let announced = false;
let joined = null;
let canExit = false;
const listeners = new Set();
const progressListeners = new Set();
const exitListeners = new Set();
const ROOM_STATES = new Set(['on', 'denied', 'off']);
let rooms = 'off';
// In the page's address too, so the first choices (graphics, renderer) are made for a TV before the host answers
let tv = new URLSearchParams(window.location.search).get('screen') === 'tv';
let controllers = DEFAULT_SETTINGS;
const roomListeners = new Set();
let call = null;
const callListeners = new Set();
const CALL_ACTIONS = new Set(['mic', 'leave-game', 'leave-call']);

/** Post one message to the framing page; nothing when the page is opened on its own. */
export function tellHost(message) {
  if (embedded) parent.postMessage(message, location.origin);
}

export function reportProgress(stage, done) {
  if (finished) return;
  const share = Math.min(1, Math.max(0, done));
  tellHost({ type: 'polaris-game:progress', stage, done: share });
  for (const listener of progressListeners) listener(stage, share);
}

/** Called with every `reportProgress`, for the page's own loading screen. */
export function onProgress(listener) {
  progressListeners.add(listener);
}

/** Whether the host takes the reader back to its list of games (the menu's Exit game). */
export function exitAvailable() {
  return canExit;
}

/** The call the game is played in, when it lends the menu its controls: `{ micOn }`, or null. */
export function callControls() {
  return call;
}

/** Called whenever the call's controls come, go or change (the microphone). */
export function onCallControls(listener) {
  callListeners.add(listener);
}

let match = { lead: true, choice: null };
const matchListeners = new Set();

/** The match a game with others is playing: whether this player picks it, and what the host picked. */
export function matchSession() {
  return match;
}

/** Called whenever the host of the session, or its pick, changes. */
export function onMatchSession(listener) {
  matchListeners.add(listener);
}

/** The pick of the player who leads, for everybody else in the game. */
export function shareMatch({ mode, difficulty }) {
  if (joined && match.lead) tellHost({ type: 'polaris-game:match', mode, difficulty });
}

const worldListeners = new Set();

/** Called with every change another player of the session sends: (their id, whether they lead, the event). */
export function onWorldEvent(listener) {
  worldListeners.add(listener);
}

/** One change to the shared world, for everybody else in the session. */
export function shareEvent(event) {
  if (joined) tellHost({ type: 'polaris-game:event', event });
}

function setMatch(next) {
  match = next;
  for (const listener of matchListeners) listener(match);
}

/** One of the call's controls, pressed in the menu. */
export function callAction(action) {
  if (call && CALL_ACTIONS.has(action)) tellHost({ type: 'polaris-game:call-action', action });
}

/** Called when the host says whether Exit game is offered. */
export function onExitAvailability(listener) {
  exitListeners.add(listener);
}

/** Play with others as the host offers it: 'on', 'denied' (shown off, with the reason) or 'off' (not shown). */
export function roomsState() {
  return rooms;
}

/** Called whenever the host says again whether Play with others is offered. */
export function onRoomsChange(listener) {
  roomListeners.add(listener);
}

/** Whether the page was opened for a TV (`?screen=tv`). */
export function onTv() {
  return tv;
}

// The account's copy arrives with the setup; without a host (or before it) the one kept on this device
let look = null;
const lookListeners = new Set();

/** The outfit and glider this player wears. */
export function playerLook() {
  if (!look) {
    let stored = null;
    try { stored = JSON.parse(localStorage.getItem(storageKey('look'))); } catch { /* Storage is optional. */ }
    look = readLook(stored);
  }
  return look;
}

/** Called whenever the worn outfit or glider changes. */
export function onLook(listener) {
  lookListeners.add(listener);
}

function setLook(next) {
  look = readLook(next);
  try { localStorage.setItem(storageKey('look'), JSON.stringify(look)); } catch { /* Storage is optional. */ }
  for (const listener of lookListeners) listener(look);
}

/** Puts on what was picked in the locker, and asks the host to save it to the account. */
export function equipLook(next) {
  setLook(next);
  tellHost({ type: 'polaris-game:look', look });
}

/** The player's controller remapping, as the host sends it. */
export function controllerSettings() {
  return controllers;
}

/** Ask the host to show its rooms for this game over the page. */
export function openRooms() {
  if (rooms === 'on') tellHost({ type: 'polaris-game:rooms' });
}

export function exitGame() {
  if (canExit) tellHost({ type: 'polaris-game:exit' });
}

// Called only with the city on screen, so a stray error during the load that reported a failure is taken back
export function reportReady() {
  if (announced) return;
  announced = true;
  finished = true;
  tellHost({ type: 'polaris-game:ready' });
}

export function reportFailure(reason) {
  if (finished) return;
  finished = true;
  tellHost({ type: 'polaris-game:failed', reason });
}

// Anything that throws before the city is on screen reports the load as failed,
// until a late ready takes that back; after ready a stray error is the game's own
// business and is left to the console.
window.addEventListener('error', () => reportFailure('error'));
window.addEventListener('unhandledrejection', () => reportFailure('error'));

/** Who this player is in the session, or null when not in one. */
export function sessionSelf() {
  return joined;
}

/** Called with every list of other players the host sends, and with [] on leave. */
export function onPlayers(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const text = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;

function readPlayer(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const { id, name, x, y, z, heading, mode } = raw;
  if (!text(id, 128) || !text(name, 64) || ![x, y, z, heading].every(finite) || !MODES.has(mode)) return null;
  return { id, name, x, y, z, heading, mode, lamps: readLamps(raw.lamps), aim: raw.aim === true };
}

/** A player's car lamps; anything missing or out of range is off. */
export function readLamps(raw) {
  if (!raw || typeof raw !== 'object') return LAMPS_OFF;
  const brake = finite(raw.brake) ? Math.min(Math.max(raw.brake, 0), 1) : 0;
  const signal = raw.signal === 1 || raw.signal === -1 ? raw.signal : 0;
  return { brake, reverse: raw.reverse === true, signal };
}

const LAMPS_OFF = Object.freeze({ brake: 0, reverse: false, signal: 0 });

/** What the player's car shows, to share: null with every lamp off (left out of the state, as before lamps existed). */
export function carLamps(entity, mode) {
  const state = mode === 'car' ? entity.carState?.value : null;
  if (!state) return null;
  const lamps = { brake: Math.min(Math.max(state.x, 0), 1), reverse: state.w > 0, signal: entity.turnSignal?.side ?? 0 };
  return lamps.brake > 0 || lamps.reverse || lamps.signal !== 0 ? lamps : null;
}

window.addEventListener('message', (event) => {
  if (!embedded || event.source !== parent || event.origin !== location.origin) return;
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'polaris-game:setup') {
    const catalog = readCatalog(data.messages);
    if (catalog && typeof data.locale === 'string' && /^[a-z]{2}(-[A-Z]{2})?$/.test(data.locale)) applyCatalog(data.locale, catalog);
    else keepFallback();
    canExit = data.exit === true;
    tv = tv || data.screen === 'tv';
    controllers = sanitizeSettings(data.controllers);
    if (data.look) setLook(data.look);
    for (const listener of exitListeners) listener(canExit);
    rooms = ROOM_STATES.has(data.rooms) ? data.rooms : 'off';
    for (const listener of roomListeners) listener(rooms);
  } else if (data.type === 'polaris-game:call') {
    call = data.controls === true ? { micOn: data.micOn === true } : null;
    for (const listener of callListeners) listener(call);
  } else if (data.type === 'polaris-game:join') {
    const self = data.self;
    if (self && text(self.id, 128) && text(self.name, 64)) joined = { id: self.id, name: self.name };
  } else if (data.type === 'polaris-game:leave') {
    joined = null;
    for (const listener of listeners) listener([]);
    setMatch({ lead: true, choice: null });
  } else if (data.type === 'polaris-game:event' && joined) {
    if (text(data.from, 128)) for (const listener of worldListeners) listener(data.from, data.host === true, data.event);
  } else if (data.type === 'polaris-game:match' && joined) {
    const choice = text(data.mode, 16) && text(data.difficulty, 16) ? { mode: data.mode, difficulty: data.difficulty } : null;
    setMatch({ lead: data.lead === true, choice });
  } else if (data.type === 'polaris-game:players' && joined && Array.isArray(data.players)) {
    const players = data.players.slice(0, MAX_PLAYERS).map(readPlayer).filter((p) => p && p.id !== joined.id);
    for (const listener of listeners) listener(players);
  }
});

let nextState = 0;

/** Send the active player's state to the host, at most ten times a second, while in a session. */
export function shareState(now, entity, mode, aiming = false) {
  if (!joined || now < nextState) return;
  nextState = now + 100;
  const { x, y, z } = entity.position;
  const heading = Math.atan2(Math.sin(entity.heading), Math.cos(entity.heading));
  const lamps = carLamps(entity, mode);
  tellHost({ type: 'polaris-game:state', x, y, z, heading, mode, speed: entity.speed || 0, ...(lamps && { lamps }), ...(aiming && mode === 'person' && { aim: true }) });
}

if (embedded) {
  tellHost({ type: 'polaris-game:hello' });
  setTimeout(keepFallback, SETUP_WAIT_MS);
} else {
  keepFallback();
}
