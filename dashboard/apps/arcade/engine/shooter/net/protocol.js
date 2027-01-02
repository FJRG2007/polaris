// What the players of one shared world tell each other (embed.js `polaris-game:event`). Everything here comes from
// somebody else's browser, so each kind is checked field by field; anything that does not fit is dropped whole.
// Events marked `host` are believed only from the player who leads the session.

const num = (v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e6;
const int = (v) => Number.isInteger(v) && v >= 0 && v <= 1e9;
const str = (v) => typeof v === 'string' && v.length > 0 && v.length <= 160;
const bool = (v) => typeof v === 'boolean';
const maybe = (check) => (v) => v === undefined || v === null || check(v);
const list = (check, max) => (v) => Array.isArray(v) && v.length <= max && v.every(check);
const shape = (fields) => (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
  && Object.entries(fields).every(([key, check]) => check(v[key]));
const oneOf = (...values) => (v) => values.includes(v);

const point = shape({ x: num, y: num, z: num });
const vehicleMode = oneOf('car', 'cyclist', 'helicopter');
const look = maybe(shape({ body: str, color: int }));
const thing = {
  x: num, z: num, kind: oneOf('weapon', 'ammo', 'shield'),
  weapon: maybe(str), rarity: maybe(str), ammo: maybe(str), rounds: maybe(int), amount: maybe(int)
};
const vehicle = shape({
  id: str, mode: vehicleMode, x: num, y: num, z: num, heading: num, look, condition: maybe(num),
  seats: list(maybe(str), 4), gone: maybe(bool)
});
// A match as the host started it: its settings, its loot's seed and the players in it, in entrant order
const start = shape({ n: int, mode: str, difficulty: str, seed: int, humans: list(str, 32) });
// A bot: id, entrant, x and z in decimetres, heading in hundredths, flags, weapon
const bot = (v) => Array.isArray(v) && v.length === 7 && v.slice(0, 6).every(num) && str(v[6]);

const numbers = (length) => (v) => Array.isArray(v) && v.length === length && v.every(num);

export const EVENTS = Object.freeze({
  hello: { check: shape({}) },
  snap: { host: true, check: shape({ seed: int, opened: list(str, 300), start: maybe(start) }) },
  start: { host: true, check: start },
  open: { check: shape({ key: str, x: num, z: num }) },
  items: { host: true, check: shape({ key: maybe(str), list: list(shape({ id: str, ...thing }), 24) }) },
  spawn: { check: shape({ list: list(shape(thing), 8) }) },
  take: { check: shape({ id: str }) },
  taken: { host: true, check: shape({ id: str, by: str }) },
  drop: { host: true, check: shape({ x: num, z: num, height: num }) },
  dropgone: { host: true, check: shape({}) },
  shot: { check: shape({ w: str, from: point, to: point }) },
  hit: { check: shape({ to: str, dmg: num, w: str, vehicle: maybe(bool), bot: maybe(point) }) },
  ram: { check: shape({ to: str, x: num, z: num, px: num, pz: num, heading: num, speed: num }) },
  down: { check: shape({ by: maybe(str), bot: maybe(int), w: maybe(str), a: maybe(list(str, 8)), npc: maybe(str), out: maybe(bool) }) },
  feed: { host: true, check: shape({ k: maybe(str), v: str, w: maybe(str), a: maybe(list(str, 8)), out: bool }) },
  up: { check: shape({}) },
  // The outfit and glider somebody wears, by id, and where they are in a drop
  wear: { check: shape({ o: str, g: str, d: maybe(oneOf('bus', 'fall', 'glide')) }) },
  held: { check: shape({ w: maybe(str), reload: bool, s: maybe(bool), seat: maybe(int) }) },
  ready: { check: shape({ on: bool }) },
  glass: { check: shape({ k: maybe(int), id: maybe(str), g: int }) },
  react: { check: shape({ k: maybe(num), x: num, z: num, heading: num, police: bool, wrecked: bool }) },
  eject: { check: shape({ x: num, z: num, heading: num }) },
  npchit: { check: shape({ i: int, x: num, z: num, dmg: num, ram: bool }) },
  // Passers-by and cars something happened to, as the host has them
  npcs: { host: true, check: shape({ peds: list(numbers(6), 48), cars: list(numbers(5), 24) }) },
  heat: { check: shape({ kind: oneOf('shot', 'hit', 'takedown') }) },
  bothit: { check: shape({ b: int, dmg: num, w: maybe(str) }) },
  state: {
    host: true,
    check: shape({
      n: int, bots: list(bot, 32),
      cops: maybe(list(numbers(6), 14)),
      wanted: maybe(list((v) => Array.isArray(v) && v.length === 3 && str(v[0]) && int(v[1]) && int(v[2]), 32)),
      entrants: maybe(list((v) => Array.isArray(v) && v.length === 2 && str(v[0]) && int(v[1]), 32)),
      score: maybe(list(num, 32)), flags: maybe(list(shape({ x: num, z: num, holder: maybe(int) }), 2)),
      hill: maybe(num), left: maybe(num), round: maybe(int), over: maybe(bool), winner: maybe(int),
      places: maybe(list(maybe(int), 32))
    })
  },
  board: { host: true, check: shape({ rows: list(shape({ id: str, k: int, d: int }), 32) }) },
  vreq: {
    check: shape({
      op: oneOf('board', 'leave', 'switch', 'hurt', 'wreck'), id: str, mode: vehicleMode,
      x: num, y: num, z: num, heading: num, look, condition: maybe(num), amount: maybe(num)
    })
  },
  vs: { host: true, check: shape({ v: vehicle }) }
});

/** The event as it arrived, or null for one that does not fit or that only the host may send and did not. */
export function readEvent(event, fromHost) {
  const kind = event && typeof event.t === 'string' && Object.hasOwn(EVENTS, event.t) ? EVENTS[event.t] : null;
  if (!kind || (kind.host && !fromHost) || !kind.check(event)) return null;
  return event;
}
