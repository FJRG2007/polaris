// A last-team-standing match as plain data: who is on which team, who is in the city, who is out and who won. The player
// is always on team 0; bots fill every other place. Only `cap` hostiles are in the city at once, the rest wait and come
// in as places open. Pure, so the rules are tested without a scene.

/** `size`: players a team; `players`: everybody in the match; `cap`: hostiles in the city at once. */
export const MATCH_MODES = Object.freeze({
  solo: Object.freeze({ size: 1, players: 16, cap: 8 }),
  duos: Object.freeze({ size: 2, players: 16, cap: 9 }),
  trios: Object.freeze({ size: 3, players: 15, cap: 9 }),
  squads: Object.freeze({ size: 4, players: 16, cap: 10 }),
  teams: Object.freeze({ size: 8, players: 16, cap: 8 })
});

// `aim` scales a bot's chance to hit, `pace` the time between its shots, `reaction` the seconds before its first one
export const DIFFICULTIES = Object.freeze({
  easy: Object.freeze({ aim: 0.65, pace: 1.3, reaction: 2 }),
  normal: Object.freeze({ aim: 1, pace: 1, reaction: 1.3 }),
  hard: Object.freeze({ aim: 1.3, pace: 0.8, reaction: 0.7 })
});

export const DEFAULT_SETTINGS = Object.freeze({ mode: 'solo', difficulty: 'normal' });

// An arena match is '<game>@<map>', short enough for the call's 16-character mode field
export const ARENA_GAMES = Object.freeze(['ctf', 'gun', 'tdm', 'ffa', 'koth', 'elim']);
export const ARENA_MAP_IDS = Object.freeze(['yard', 'docks', 'court', 'roofs']);

/** `{ game, map }` of an arena mode (`map: 'auto'` picks one at random), or null for any other mode. */
export function parseArenaMode(mode) {
  const [game, map, extra] = String(mode ?? '').split('@');
  if (extra !== undefined || !ARENA_GAMES.includes(game) || (map !== 'auto' && !ARENA_MAP_IDS.includes(map))) return null;
  return { game, map };
}

/**
 * Whatever was saved or clicked, as settings that exist. `mode: 'free'` is the open city with its wanted level, a key
 * of `MATCH_MODES` is a battle royale with that team size, and what `parseArenaMode` reads is an arena match.
 */
export function readSettings(raw) {
  const known = raw?.mode === 'free' || Object.hasOwn(MATCH_MODES, raw?.mode ?? '') || parseArenaMode(raw?.mode);
  return {
    mode: known ? raw.mode : DEFAULT_SETTINGS.mode,
    difficulty: Object.hasOwn(DIFFICULTIES, raw?.difficulty ?? '') ? raw.difficulty : DEFAULT_SETTINGS.difficulty
  };
}

/** Entrants in the order they come in: the player, their teammates, then the other teams one after another. */
export function createMatch(settings) {
  const { mode, difficulty } = readSettings(settings);
  if (mode === 'free') throw new Error('the open city is not a match');
  const rules = MATCH_MODES[mode];
  const entrants = Array.from({ length: rules.players }, (_, i) => ({
    id: i, team: Math.floor(i / rules.size), isPlayer: i === 0, state: i === 0 ? 'active' : 'reserve'
  }));
  return { mode, difficulty, rules, entrants, result: null };
}

export const isFriend = (a, b) => a === b;

const inPlay = (e) => e.state !== 'out';

/** The next bot to bring into the city, or null: a teammate of the player at once, a hostile while under the cap. */
export function nextEntrant(match) {
  if (match.result) return null;
  const hostiles = match.entrants.filter((e) => e.team !== 0 && e.state === 'active').length;
  return match.entrants.find((e) => e.state === 'reserve' && (e.team === 0 || hostiles < match.rules.cap)) ?? null;
}

export function enter(match, id) {
  const entrant = match.entrants[id];
  if (entrant?.state === 'reserve') entrant.state = 'active';
}

export function playersAlive(match) {
  return match.entrants.filter(inPlay).length;
}

export function teamsAlive(match) {
  return new Set(match.entrants.filter(inPlay).map((e) => e.team)).size;
}

/**
 * Takes `id` out. Once the player's team is wiped, or is the only one left, `match.result` is
 * { won, place } and stays so.
 */
export function eliminate(match, id) {
  const entrant = match.entrants[id];
  if (!entrant || entrant.state === 'out') return match.result;
  entrant.state = 'out';
  if (match.result) return match.result;
  const teams = teamsAlive(match);
  // With other players in it, a match goes on until one team is left, and each team keeps the place it went out at
  if (match.shared) {
    match.places ??= {};
    if (!match.entrants.some((e) => e.team === entrant.team && inPlay(e))) match.places[entrant.team] = teams + 1;
    if (teams > 1) return null;
    match.winner = match.entrants.find(inPlay)?.team ?? 0;
    match.result = { won: match.winner === 0, place: match.winner === 0 ? 1 : match.places[0] ?? 2 };
    return match.result;
  }
  const ours = match.entrants.some((e) => e.team === 0 && inPlay(e));
  if (!ours) match.result = { won: false, place: teams + 1 };
  else if (teams === 1) match.result = { won: true, place: 1 };
  return match.result;
}
