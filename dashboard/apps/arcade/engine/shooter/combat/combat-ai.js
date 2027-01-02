// js/combat-ai.js
// The crews' behaviour and the wanted level, as pure state transitions (tested without a scene).
//
// A crew member is in one state at a time:
//   patrol       walks between points around where it spawned
//   investigate  heard a shot it did not see: walks to where it came from
//   engage       sees the player: faces them, closes to firing range and shoots
//   search       lost sight of the player: goes to the last place it saw them, then gives up
//   cover        hurt while engaged: gets behind something and crouches, then returns to the fight
//   flee         wants no part of it: runs from where the trouble is, then goes back to patrolling
// How soon somebody hides, and whether they fight at all, is their temperament.
// The wanted level climbs with what the player does (shots fired near people, hits, takedowns) and cools down only
// while no one is engaging; each star allows more crew at once.

const STATES = ['patrol', 'investigate', 'engage', 'search', 'cover', 'flee'];

// coverHealth  share of health under which they take cover
// peek         seconds in the open before they duck behind something unhurt
// flees        they run instead of fighting
// share        how many of a crew are like that
const TEMPERAMENTS = Object.freeze({
  steady: { coverHealth: 0.4, peek: Infinity, flees: false, share: 0.4 },
  bold: { coverHealth: 0.2, peek: Infinity, flees: false, share: 0.2 },
  careful: { coverHealth: 0.75, peek: 3, flees: false, share: 0.25 },
  timid: { coverHealth: 1, peek: Infinity, flees: true, share: 0.15 }
});

/** A temperament for somebody new, in the shares above. */
function pickTemperament(random = Math.random) {
  let roll = random();
  for (const [name, { share }] of Object.entries(TEMPERAMENTS)) {
    roll -= share;
    if (roll < 0) return name;
  }
  return 'steady';
}

// Rings searched for something to get behind, in metres
const COVER_RINGS = [3, 6, 10];

/** The nearest open spot `foe` cannot see, or null where there is nothing to get behind. */
function findCover(member, foe, blocked, sees) {
  const away = Math.atan2(member.x - foe.x, member.z - foe.z);
  for (const radius of COVER_RINGS) {
    // Away from the foe first, then round to either side
    for (let i = 0; i < 12; i++) {
      const angle = away + (Math.ceil(i / 2) * (i % 2 ? 1 : -1) * Math.PI) / 6;
      const x = member.x + Math.sin(angle) * radius;
      const z = member.z + Math.cos(angle) * radius;
      if (!blocked(x, z) && !sees({ x, z }, foe)) return { x, z };
    }
  }
  return null;
}

const AI = {
  hearing: 70,         // metres a gunshot carries
  sight: 55,           // metres they see the player within
  searchTime: 9,       // seconds of searching before going back to patrol
  investigateTime: 12, // seconds before giving up on a sound
  coverHealth: 0.4,    // share of health under which an engaged member takes cover
  coverTime: 3.5,      // seconds spent in cover before re-engaging
  fleeTime: 8          // seconds of running before going back to patrol
};

function createCrewMember(id, x, z, { health = 100, temperament = 'steady' } = {}) {
  return {
    id, x, z, temperament, heading: 0, health, maxHealth: health, alive: true, state: 'patrol', stateTime: 0,
    home: { x, z }, target: null, lastSeen: null, nextShotAt: 0, tookCover: false
  };
}

function enter(member, state, target = null) {
  member.state = state;
  member.stateTime = 0;
  member.target = target;
}

/**
 * One decision step. `senses`: { seesPlayer, player: {x, z}, heardShotAt: {x, z} | null }.
 * Returns the member (mutated) so a caller can chain; never moves it (the caller does, towards `target`).
 */
function think(member, senses, dt) {
  if (!member.alive) return member;
  member.stateTime += dt;
  const { seesPlayer, player, heardShotAt } = senses;
  if (seesPlayer && player) member.lastSeen = { x: player.x, z: player.z };
  const nature = TEMPERAMENTS[member.temperament] ?? TEMPERAMENTS.steady;
  if (nature.flees && member.state !== 'flee' && (seesPlayer || heardShotAt)) {
    enter(member, 'flee', seesPlayer ? member.lastSeen : { x: heardShotAt.x, z: heardShotAt.z });
    return member;
  }

  switch (member.state) {
    case 'patrol':
    case 'investigate':
      if (seesPlayer) enter(member, 'engage', member.lastSeen);
      else if (heardShotAt) enter(member, 'investigate', { x: heardShotAt.x, z: heardShotAt.z });
      else if (member.state === 'investigate' && member.stateTime > AI.investigateTime) enter(member, 'patrol');
      break;
    case 'engage':
      if (!member.tookCover && member.health / member.maxHealth < nature.coverHealth) {
        member.tookCover = true;
        enter(member, 'cover', member.lastSeen);
      } else if (member.stateTime > nature.peek) {
        enter(member, 'cover', member.lastSeen);
      } else if (!seesPlayer) {
        enter(member, 'search', member.lastSeen);
      } else {
        member.target = member.lastSeen;
      }
      break;
    case 'search':
      if (seesPlayer) enter(member, 'engage', member.lastSeen);
      else if (heardShotAt) member.target = { x: heardShotAt.x, z: heardShotAt.z };
      else if (member.stateTime > AI.searchTime) enter(member, 'patrol');
      break;
    case 'cover':
      if (member.stateTime > AI.coverTime) enter(member, seesPlayer ? 'engage' : 'search', member.lastSeen);
      break;
    case 'flee':
      if (seesPlayer) {
        member.target = member.lastSeen;
        member.stateTime = 0;
      } else if (member.stateTime > AI.fleeTime) enter(member, 'patrol');
      break;
    default:
      enter(member, 'patrol');
  }
  return member;
}

/**
 * Who to fight: the nearest enemy that can be seen, or null. `candidates` are { x, z, team, alive }; the current target is
 * kept unless another is clearly nearer, so nobody swivels between two.
 */
function pickTarget(member, candidates, canSee, current = null, sight = AI.sight) {
  const ranked = [];
  for (const c of candidates) {
    if (!c.alive || c.team === member.team) continue;
    const distance = Math.hypot(c.x - member.x, c.z - member.z);
    if (distance < sight) ranked.push({ c, score: distance * (c === current ? 0.7 : 1) });
  }
  ranked.sort((a, b) => a.score - b.score);
  return ranked.find(({ c }) => canSee(member, c))?.c ?? null;
}

/** Applies damage; true when it was the last of the member's health. */
function damageMember(member, amount) {
  if (!member.alive) return false;
  member.health = Math.max(0, member.health - amount);
  if (member.health > 0) return false;
  member.alive = false;
  return true;
}

// Wanted level: heat in "stars" (0 to 5), from events, cooling while unseen
const HEAT = { shot: 0.08, hit: 0.35, takedown: 1, maxStars: 5, coolDelay: 6, coolRate: 0.12 };

function createWanted() {
  return { heat: 0, sinceSeen: 0 };
}

function stars(wanted) {
  return Math.min(HEAT.maxStars, Math.floor(wanted.heat + 1e-9));
}

/** `event`: 'shot' | 'hit' | 'takedown'. Never lowers the level. */
function raiseWanted(wanted, event) {
  wanted.heat = Math.min(HEAT.maxStars + 0.99, wanted.heat + (HEAT[event] ?? 0));
  wanted.sinceSeen = 0;
}

/** Per frame: heat cools after `coolDelay` seconds with nobody engaging the player. */
function coolWanted(wanted, dt, engaged) {
  if (engaged) {
    wanted.sinceSeen = 0;
    return;
  }
  wanted.sinceSeen += dt;
  if (wanted.sinceSeen > HEAT.coolDelay) wanted.heat = Math.max(0, wanted.heat - HEAT.coolRate * dt);
}

/** How many crew may be about at a wanted level: a couple on patrol at zero, one more with each star. */
function crewBudget(level) {
  return Math.min(7, 2 + level);
}

export {
  AI, HEAT, STATES, TEMPERAMENTS, coolWanted, createCrewMember, createWanted, crewBudget, damageMember, findCover, pickTarget, pickTemperament, raiseWanted, stars, think
};
