// The arena games as plain data: capture the flag, gun game, team deathmatch, free for all, king of the hill and
// elimination. The player is entrant 0 on team 0. Pure, so the rules are tested without a scene.

export const ARENA_PLAYERS = 8;
const RESPAWN_SECONDS = 4;
const FLAG_REACH = 1.8;
// A dropped flag goes home by itself after this long
const FLAG_RETURN_SECONDS = 15;

/** `teams`: two sides, else everybody for themselves; `target`: the score that wins; `seconds`: the time limit. */
export const ARENA_RULES = Object.freeze({
  ctf: Object.freeze({ teams: true, respawn: true, target: 3, seconds: 420 }),
  gun: Object.freeze({ teams: false, respawn: true, target: 8, seconds: 420 }),
  tdm: Object.freeze({ teams: true, respawn: true, target: 20, seconds: 360 }),
  ffa: Object.freeze({ teams: false, respawn: true, target: 15, seconds: 360 }),
  koth: Object.freeze({ teams: true, respawn: true, target: 60, seconds: 420 }),
  elim: Object.freeze({ teams: true, respawn: false, target: 3, seconds: 600 })
});

/** The weapon a gun game player holds after `step` takedowns: the list in order, over again. */
export const ladderWeapon = (order, step) => order[step % order.length];

/** @param {{ flags: {x:number,z:number}[], hill: {x:number,z:number,r:number} }} map */
export function createArena(game, map) {
  const rules = ARENA_RULES[game];
  const entrants = Array.from({ length: ARENA_PLAYERS }, (_, i) => ({
    id: i, team: rules.teams ? i % 2 : i, isPlayer: i === 0, state: i === 0 ? 'active' : 'reserve', readyAt: 0, kills: 0
  }));
  return {
    game, rules, entrants, time: 0, left: rules.seconds, round: 1, result: null,
    score: Array(rules.teams ? 2 : ARENA_PLAYERS).fill(0),
    flags: game === 'ctf' ? map.flags.map((home, team) => ({ team, home, x: home.x, z: home.z, holder: null, droppedAt: null })) : [],
    hill: game === 'koth' ? { ...map.hill, owner: null } : null
  };
}

function sendHome(flag) {
  Object.assign(flag, { x: flag.home.x, z: flag.home.z, holder: null, droppedAt: null });
}

export function finish(arena) {
  const best = Math.max(...arena.score);
  const mine = arena.score[0];
  const draw = mine === best && arena.score.filter((points) => points === best).length > 1;
  arena.result = {
    kind: arena.game, won: mine === best && !draw, draw, place: 1 + arena.score.filter((points) => points > mine).length,
    you: Math.floor(mine), them: Math.floor(Math.max(...arena.score.slice(1)))
  };
}

function award(arena, team, points) {
  arena.score[team] += points;
  if (!arena.result && arena.score[team] >= arena.rules.target) finish(arena);
}

/** `victim` went down to `killer` (an entrant id, or null for nobody in particular). */
export function arenaKill(arena, victim, killer = null) {
  const down = arena.entrants[victim];
  if (arena.result || !down || down.state === 'down' || down.state === 'out') return arena.result;
  down.state = arena.rules.respawn ? 'down' : 'out';
  down.readyAt = arena.time + RESPAWN_SECONDS;
  for (const flag of arena.flags) {
    if (flag.holder === victim) Object.assign(flag, { holder: null, droppedAt: arena.time });
  }
  const by = arena.entrants[killer];
  if (by && by.team !== down.team) {
    by.kills++;
    if (arena.game === 'gun' || arena.game === 'tdm' || arena.game === 'ffa') award(arena, by.team, 1);
  }
  return arena.result;
}

function tickFlags(arena, where) {
  for (const flag of arena.flags) {
    if (flag.holder !== null) {
      const at = where(flag.holder);
      if (at) Object.assign(flag, { x: at.x, z: at.z });
      const carrier = arena.entrants[flag.holder];
      const own = arena.flags[carrier.team];
      const home = Math.hypot(flag.x - own.home.x, flag.z - own.home.z) <= FLAG_REACH;
      // A flag counts only while one's own is at home
      if (home && own.holder === null && own.droppedAt === null) {
        sendHome(flag);
        award(arena, carrier.team, 1);
      }
      continue;
    }
    if (flag.droppedAt !== null && arena.time - flag.droppedAt > FLAG_RETURN_SECONDS) sendHome(flag);
    for (const entrant of arena.entrants) {
      const at = entrant.state === 'active' ? where(entrant.id) : null;
      if (!at || Math.hypot(at.x - flag.x, at.z - flag.z) > FLAG_REACH) continue;
      if (entrant.team !== flag.team) {
        flag.holder = entrant.id;
        flag.droppedAt = null;
        break;
      }
      // One's own flag, lying about, is returned by touching it
      if (flag.droppedAt !== null) sendHome(flag);
    }
  }
}

function tickHill(arena, dt, where) {
  const inside = new Set();
  for (const entrant of arena.entrants) {
    const at = entrant.state === 'active' ? where(entrant.id) : null;
    if (at && Math.hypot(at.x - arena.hill.x, at.z - arena.hill.z) <= arena.hill.r) inside.add(entrant.team);
  }
  // A contested hill scores for nobody
  arena.hill.owner = inside.size === 1 ? [...inside][0] : null;
  if (arena.hill.owner !== null) award(arena, arena.hill.owner, dt);
}

/**
 * One step of the clock. `where(id)` says where an entrant standing in the arena is ({x, z}) or null. Returns
 * 'round' when an elimination round ended and everybody is to be put back, else null.
 */
export function arenaTick(arena, dt, where) {
  if (arena.result) return null;
  arena.time += dt;
  arena.left = Math.max(0, arena.left - dt);
  for (const entrant of arena.entrants) {
    if (entrant.state === 'down' && arena.time >= entrant.readyAt) entrant.state = entrant.isPlayer ? 'active' : 'reserve';
  }
  if (arena.flags.length) tickFlags(arena, where);
  if (arena.hill && !arena.result) tickHill(arena, dt, where);
  if (!arena.result && !arena.rules.respawn) {
    const standing = new Set(arena.entrants.filter((e) => e.state !== 'out').map((e) => e.team));
    if (standing.size < 2) {
      if (standing.size === 1) award(arena, [...standing][0], 1);
      if (!arena.result) {
        arena.round++;
        for (const e of arena.entrants) e.state = e.isPlayer ? 'active' : 'reserve';
        return 'round';
      }
    }
  }
  if (!arena.result && arena.left <= 0) finish(arena);
  return null;
}
