// The police answering a wanted level: who saw what, which car goes, how it gets there along the map's roads and what
// each star adds. Pure state over a road graph ({ x, z, out: [{ to }] } nodes), so it is tested without a scene. The
// host of a session runs it for every player; the others draw what it says.

import { stars } from '../combat/combat-ai.js';

// Metres a witness can see a deed from, and hear a gunshot from
export const SIGHT = 70;
export const HEARING = 130;

/** What each star brings: cars out at once, who steps out of them and with what. */
export const RESPONSE = Object.freeze([
  Object.freeze({ patrols: 0 }),
  Object.freeze({ patrols: 1, officers: 2, weapon: 'pistol', health: 150 }),
  Object.freeze({ patrols: 2, officers: 2, weapon: 'pistol', health: 150 }),
  Object.freeze({ patrols: 3, officers: 2, weapon: 'shotgun', health: 160, blocks: 2 }),
  Object.freeze({ patrols: 4, officers: 3, weapon: 'rifle', health: 260, blocks: 2, armored: true }),
  Object.freeze({ patrols: 4, officers: 3, weapon: 'rifle', health: 260, blocks: 2, armored: true, heli: true })
]);

const SPEED = { patrol: 19, tactical: 17 };
const ARRIVE = 16;          // metres from the target at which a car stops and its officers step out
const SPAWN_NEAR = 180;     // reinforcements appear at least this far away...
const SPAWN_FAR = 320;      // ...and no further than this
const DISPATCH_EVERY = 4;   // seconds between two cars being sent to one player
const REROUTE_EVERY = 3;
const UNIT_LIMIT = 10;
const HELI_HEALTH = 450;
const HELI_HEIGHT = 34;
const HELI_RADIUS = 36;

const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

/**
 * Whether anybody noticed: a witness who has the place in sight, or, for gunfire, one near enough to hear it.
 * `sees(witness, at)` answers whether nothing stands between them.
 */
export function witnessed(kind, at, witnesses, sees) {
  return witnesses.some((witness) => {
    const away = distance(witness, at);
    return (kind === 'shot' && away <= HEARING) || (away <= SIGHT && sees(witness, at));
  });
}

export function nearestNode(nodes, at) {
  let best = null, far = Infinity;
  for (const node of nodes) {
    const away = (node.x - at.x) ** 2 + (node.z - at.z) ** 2;
    if (away < far) [best, far] = [node, away];
  }
  return best;
}

/** The nodes to drive through from `from` to the one nearest `to`, following one-way streets (A*). */
export function findRoute(nodes, from, to, limit = 4000) {
  const start = nearestNode(nodes, from), goal = nearestNode(nodes, to);
  if (!start || !goal) return [];
  const came = new Map([[start, null]]);
  const cost = new Map([[start, 0]]);
  const open = [[distance(start, goal), start]];
  let best = start;
  for (let i = 0; open.length && i < limit; i++) {
    let first = 0;
    for (let k = 1; k < open.length; k++) if (open[k][0] < open[first][0]) first = k;
    const [, node] = open.splice(first, 1)[0];
    if (distance(node, goal) < distance(best, goal)) best = node;
    if (node === goal) break;
    for (const edge of node.out ?? []) {
      const next = edge.to;
      const through = cost.get(node) + distance(node, next);
      if (through >= (cost.get(next) ?? Infinity)) continue;
      cost.set(next, through);
      came.set(next, node);
      open.push([through + distance(next, goal), next]);
    }
  }
  const path = [];
  for (let node = best; node; node = came.get(node)) path.unshift({ x: node.x, z: node.z });
  return path;
}

/** A road node out of sight, far enough for a car to arrive by driving rather than appear. */
export function spawnNode(nodes, target, inView, random = Math.random) {
  const ring = nodes.filter((n) => {
    const away = distance(n, target);
    return away >= SPAWN_NEAR && away <= SPAWN_FAR && !inView(n);
  });
  return ring.length ? ring[Math.floor(random() * ring.length)] : null;
}

export class PoliceDispatch {
  /**
   * @param {object} deps
   * @param {() => object[]} deps.nodes                      the map's road graph
   * @param {(at: object) => ({ x: number, z: number, heading: number } | null)} [deps.takePatrol]
   *   takes the nearest patrol car out of the traffic
   * @param {(point: { x: number, z: number }) => boolean} deps.inView  whether any player could see it appear
   * @param {(unit: object, response: object, suspect: object) => void} deps.stepOut  officers leave a car
   * @param {(unit: object, suspect: object) => void} deps.gunner  the helicopter's burst
   * @param {() => number} [deps.random]
   */
  constructor(deps) {
    this.deps = deps;
    this.random = deps.random ?? Math.random;
    this.units = [];
    this.nextId = 1;
    this.time = 0;
    this.sentAt = new Map();
  }

  reset() {
    this.units = [];
    this.sentAt.clear();
  }

  unit(kind, at, suspect, heading = 0) {
    const unit = {
      id: this.nextId++, kind, x: at.x, y: 0, z: at.z, heading, target: suspect.id, route: [], routedAt: -Infinity,
      arrived: false, health: kind === 'heli' ? HELI_HEALTH : Infinity, firedAt: 0
    };
    this.units.push(unit);
    return unit;
  }

  /**
   * One frame. `suspects` are the players as { id, x, z, heading, wanted, alive, lastSeen }; a suspect's `lastSeen`
   * is where the police last had them.
   */
  update(dt, suspects) {
    this.time += dt;
    const wanted = suspects.filter((s) => s.alive && stars(s.wanted) > 0);
    // Nobody to look for any more: whatever is out of sight goes home
    this.units = this.units.filter((u) => {
      if (u.health <= 0) return false;
      if (wanted.some((s) => s.id === u.target)) return true;
      const next = wanted[0];
      if (next) {
        u.target = next.id;
        u.arrived = u.kind === 'heli' ? u.arrived : false;
        return true;
      }
      return u.kind !== 'heli' && this.deps.inView(u);
    });
    for (const suspect of wanted) this.send(suspect);
    for (const u of this.units) {
      const suspect = wanted.find((s) => s.id === u.target);
      if (suspect) this.drive(u, suspect, dt);
    }
  }

  /** Brings what this player's stars call for, one car every few seconds. */
  send(suspect) {
    const level = stars(suspect.wanted);
    const response = RESPONSE[level];
    const mine = this.units.filter((u) => u.target === suspect.id);
    const at = suspect.lastSeen ?? suspect;
    if (response.heli && !mine.some((u) => u.kind === 'heli') && this.units.length < UNIT_LIMIT + 2) {
      const angle = this.random() * Math.PI * 2;
      const heli = this.unit('heli', { x: at.x + Math.sin(angle) * SPAWN_FAR, z: at.z + Math.cos(angle) * SPAWN_FAR }, suspect);
      heli.y = HELI_HEIGHT;
    }
    if (this.units.length >= UNIT_LIMIT || this.time - (this.sentAt.get(suspect.id) ?? -Infinity) < DISPATCH_EVERY) return;
    if (response.blocks && mine.filter((u) => u.kind === 'block').length < response.blocks && this.block(suspect)) {
      this.sentAt.set(suspect.id, this.time);
      return;
    }
    if (mine.filter((u) => u.kind === 'patrol' || u.kind === 'tactical').length >= response.patrols) return;
    const kind = response.armored ? 'tactical' : 'patrol';
    // The first answer is a car already on the streets; the rest drive in from far off
    const near = !mine.length && !response.armored ? this.deps.takePatrol?.(at) : null;
    const from = near ?? spawnNode(this.deps.nodes(), at, (p) => this.deps.inView(p), this.random);
    if (!from) return;
    this.unit(kind, from, suspect, from.heading ?? 0);
    this.sentAt.set(suspect.id, this.time);
  }

  /** Two cars across the road ahead of a player on the move, out of their sight. */
  block(suspect) {
    const ahead = { x: suspect.x + Math.sin(suspect.heading ?? 0) * 95, z: suspect.z + Math.cos(suspect.heading ?? 0) * 95 };
    const node = nearestNode(this.deps.nodes(), ahead);
    if (!node || distance(node, suspect) < 60 || this.deps.inView(node)) return false;
    if (this.units.some((u) => u.kind === 'block' && distance(u, node) < 12)) return false;
    const edge = node.out?.[0];
    const along = edge ? Math.atan2(edge.to.x - node.x, edge.to.z - node.z) : suspect.heading ?? 0;
    const across = along + Math.PI / 2;
    for (const side of [-1, 1]) {
      const unit = this.unit('block', { x: node.x + Math.sin(across) * 2.6 * side, z: node.z + Math.cos(across) * 2.6 * side }, suspect, across);
      unit.arrived = true;
      this.deps.stepOut(unit, { ...RESPONSE[stars(suspect.wanted)], officers: 1 }, suspect);
    }
    return true;
  }

  drive(u, suspect, dt) {
    const goal = suspect.lastSeen ?? suspect;
    if (u.kind === 'heli') {
      this.fly(u, suspect, goal, dt);
      return;
    }
    if (u.arrived) return;
    if (distance(u, goal) <= ARRIVE) {
      u.arrived = true;
      this.deps.stepOut(u, RESPONSE[stars(suspect.wanted)], suspect);
      return;
    }
    if (this.time - u.routedAt > REROUTE_EVERY) {
      u.routedAt = this.time;
      u.route = findRoute(this.deps.nodes(), u, goal);
      // The node behind is not worth turning back for
      if (u.route.length > 1 && distance(u.route[1], goal) < distance(u.route[0], goal)) u.route.shift();
      u.route.push({ x: goal.x, z: goal.z });
    }
    let left = SPEED[u.kind] * dt;
    while (left > 0 && u.route.length) {
      const next = u.route[0];
      const away = distance(u, next);
      if (away <= left) {
        u.x = next.x;
        u.z = next.z;
        left -= away;
        u.route.shift();
        continue;
      }
      u.heading = Math.atan2(next.x - u.x, next.z - u.z);
      u.x += ((next.x - u.x) / away) * left;
      u.z += ((next.z - u.z) / away) * left;
      left = 0;
    }
  }

  // Comes in straight over the roofs, then circles and shoots whoever it can see
  fly(u, suspect, goal, dt) {
    const angle = Math.atan2(u.x - goal.x, u.z - goal.z) + 0.35 * dt;
    const radius = Math.max(HELI_RADIUS, distance(u, goal) - 30 * dt);
    const x = goal.x + Math.sin(angle) * radius, z = goal.z + Math.cos(angle) * radius;
    u.heading = Math.atan2(goal.x - x, goal.z - z);
    u.x = x;
    u.z = z;
    u.y = HELI_HEIGHT;
    if (radius > HELI_RADIUS + 20 || this.time - u.firedAt < 1.8) return;
    u.firedAt = this.time;
    this.deps.gunner(u, suspect);
  }

  /** A round into the helicopter; true when it brings it down. */
  hit(id, amount) {
    const unit = this.units.find((u) => u.id === id);
    if (!unit || unit.kind !== 'heli') return false;
    unit.health -= amount;
    return unit.health <= 0;
  }
}
