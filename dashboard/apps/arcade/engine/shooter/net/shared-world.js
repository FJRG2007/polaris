// One world for everybody in a session. The player who leads it is the authority: they seed and own the loot and what
// lies on the ground, decide who sits in which vehicle, and simulate a match's bots and rules. Everybody else sends
// what they want to do and draws what the host says. Each browser still moves its own player and applies the hits
// others land on it. Only changes travel, as `polaris-game:event` (protocol.js checks every one). Playing alone none of
// this runs.

import { readEvent } from './protocol.js';
import { readLook } from '../../../src/lib/cosmetics/catalog.ts';
import { VehicleTable } from './vehicle-table.js';
import { HITBOX, RAM_SPEED, sweptNear } from '../vehicles/ramming.js';
import { HELI_BOT } from '../combat/shooter-police.js';
import { CAR_SEATS } from '../vehicles/glass.js';
import { createHitGate, perspective, plausibleHit, score } from './rules.js';

// Seconds between two of the host's words about a match's bots and score
const STATE_EVERY = 0.2;
// Seconds before something asked for and not answered is asked for again
const ASK_AGAIN = 1;
// Where each seat is in the vehicle's own frame ([+x, up, +z ahead]); seat 0 is the driver's
const SEATS = {
  car: CAR_SEATS,
  helicopter: [[0, 0, 0], [1.35, 0.5, 0.4]]
};
const FLAG = { alive: 1, crouch: 2, engage: 4 };
// Seconds the host goes on saying a car blew up
const WRECK_TOLD = 3;
// Metres from where a player stands that their word on the crowd is believed
const NPC_REACH = 200;
// Seconds of where this player stood that a run-over is checked against, and how near its box they had to be
const TRAIL = 0.6;
const RAM_TOLERANCE = 0.4;

export class SharedWorld {
  /**
   * @param {object} deps
   * @param {object} deps.shooter     combat/shooter.js
   * @param {object} deps.controller  player/controllers.js
   * @param {object} deps.director    modes/director.js
   * @param {() => ({ id: string } | null)} deps.self    who this player is in the session (embed.js)
   * @param {() => boolean} deps.lead                    whether this player is the host
   * @param {(event: object) => void} deps.send
   * @param {() => object[]} deps.layout  the map's standing vehicles, each with an id, the same in every browser
   * @param {() => void} deps.restore     the map's vehicles as they were for playing alone
   * @param {() => void} deps.closeLobby  the match screen, when the host has started one
   * @param {() => object} [deps.look]    the outfit and glider this player wears, said to the others
   */
  constructor(deps) {
    this.readied = new Set();
    Object.assign(this, deps);
    this.active = false;
    this.peers = new Map();
    this.reset();
  }

  reset() {
    this.table = new VehicleTable((mode) => this.controller.world.vehicles[mode]?.seats ?? 1);
    this.dead = new Set();
    this.board = new Map();
    this.gate = createHitGate();
    this.view = perspective();
    this.start = null;
    this.matches = 0;
    this.nextItem = 1;
    this.nextVehicle = 1;
    this.stateAt = 0;
    this.synced = false;
    this.helloAt = 0;
    this.wasDead = false;
    this.seated = null; // { id, mode, seat } this player's seat in a vehicle
    this.arms = new Map(); // what each of the others holds: { w, reloadAt, firedAt }
    this.told = null; // what the others were last told this player holds
    this.looks = new Map(); // what each of the others wears: { look, drop }
    this.worn = null; // what the others were last told this player wears
    this.wrecks = []; // cars of the traffic that blew up lately: { k, x, z, heading, until }
    this.pinned = new Set(); // cars of the traffic a follower holds where the host has them
    this.toldNpcs = false;
    this.trail = []; // where this player stood lately: { x, z, at }
    this.rams = new Map(); // when each of the others last ran this player over
  }

  get me() {
    return this.self()?.id ?? null;
  }

  get host() {
    return this.lead();
  }

  /** Whether somebody else simulates the match this browser shows. */
  get follower() {
    return this.active && !this.host;
  }

  name(id) {
    return id === this.me ? this.self().name : this.peers.get(id)?.name ?? '?';
  }

  // Coming and going

  /** The other players, as the host page lists them. */
  onPlayers(players) {
    const left = [...this.peers.keys()].filter((id) => !players.some((p) => p.id === id));
    const last = new Map(this.peers);
    this.peers = new Map(players.map((p) => [p.id, p]));
    for (const id of left) {
      this.readied.delete(id);
      this.looks.delete(id);
    }
    // Somebody new has not heard what this player holds or wears
    if (players.some((p) => !last.has(p.id))) this.told = this.worn = null;
    if (!this.me) {
      if (this.active) this.leave();
      return;
    }
    if (!this.active) {
      if (players.length) this.join();
      return;
    }
    if (!this.host) return;
    for (const id of left) {
      this.dead.delete(id);
      this.shooter.pardon?.(id);
      for (const vehicle of this.table.drop(id, last.get(id))) {
        this.showVehicle(vehicle);
        this.tellVehicle(vehicle);
      }
      this.retire(id);
    }
  }

  /** Somebody left a running match: a bot takes their place in an arena, and they are out of a battle royale. */
  retire(id) {
    const match = this.shooter.match;
    const entrant = match?.entrants.find((e) => e.human === id);
    if (!entrant) return;
    if (match.arena) Object.assign(entrant, { human: null, isPlayer: false, state: 'reserve' });
    else this.shooter.knockedOut(entrant.id);
  }

  join() {
    const { shooter, controller } = this;
    this.reset();
    this.active = true;
    shooter.net = this;
    if (!this.host) {
      // A follower takes the host's world: on foot, and nothing of its own lying about
      if (controller.activeMode !== 'person') controller.setMode('person', { follow: true });
      shooter.clearPickups();
      this.director.leave();
    } else if (shooter.match) {
      // A match the host already plays takes the others in
      const { mode, difficulty } = shooter.match;
      this.start = { n: ++this.matches, mode, difficulty, seed: shooter.loot?.seed ?? 1, humans: [this.me] };
      shooter.match.shared = true;
      shooter.match.entrants[0].human = this.me;
    }
    for (const pickup of shooter.pickups) pickup.id ??= this.itemId();
    for (const [mode, body] of Object.entries(controller.entities)) if (mode !== 'person') body.netId = `${mode}:home`;
    if (shooter.civilians) {
      shooter.civilians.forward = (i, x, z, dmg, ram) => {
        if (!this.follower) return false;
        this.send({ t: 'npchit', i, x, z, dmg, ram });
        return true;
      };
    }
    controller.fleet.shared = this;
    const bodies = this.host ? [...controller.fleet.homeBodies()] : [];
    controller.fleet.setSpots(this.layout());
    // The host's own vehicles stay where the host left them
    for (const body of bodies) {
      if (body.mode === controller.activeMode) continue;
      const vehicle = this.table.ensure({ ...body, id: body.body.netId, look: body.body.look, condition: body.body.condition });
      if (vehicle) this.showVehicle(vehicle);
    }
    if (this.host) this.synced = true;
  }

  leave() {
    const { shooter, controller } = this;
    this.active = false;
    shooter.net = null;
    controller.riding = null;
    controller.fleet.shared = null;
    if (shooter.loot) shooter.loot.remote = false;
    if (shooter.civilians) {
      shooter.civilians.forward = null;
      shooter.civilians.mirror?.([]);
    }
    for (const car of this.pinned) shooter.traffic?.unpin(car);
    for (const mesh of Object.values(controller.entities).map((e) => e.mesh)) if (mesh) mesh.visible = true;
    this.restore();
    this.peers = new Map();
    this.reset();
  }

  /** Everything a newcomer needs, said again by the host. */
  snapshot() {
    const { shooter, send } = this;
    const loot = shooter.loot;
    send({ t: 'snap', seed: loot?.seed ?? 1, opened: [...(loot?.opened ?? [])].slice(-300), start: this.start });
    const items = shooter.pickups.map((p) => this.describe(p));
    for (let i = 0; i < items.length; i += 24) send({ t: 'items', list: items.slice(i, i + 24) });
    for (const vehicle of this.table.entries.values()) this.tellVehicle(vehicle);
    this.tellBoard();
  }

  // The match

  /**
   * The host is about to start a match: who is in it and the loot's seed, told to everybody. A follower gets the
   * host's running one, or null to stay in the open city.
   */
  begin(settings) {
    if (!this.host) return this.start;
    // Past the last one seen, which an earlier host may have numbered
    this.matches = Math.max(this.matches, this.start?.n ?? 0) + 1;
    this.start = {
      n: this.matches, mode: settings.mode, difficulty: settings.difficulty, seed: 1 + Math.floor(Math.random() * 100000),
      humans: [this.me, ...this.peers.keys()].slice(0, 32)
    };
    this.dead.clear();
    this.board.clear();
    this.send({ t: 'start', ...this.start });
    this.tellBoard();
    return this.start;
  }

  /** The director has put the players in their places: how this browser sees them. */
  seatedAs(view) {
    this.view = view;
  }

  follow(start) {
    if (this.start?.n === start.n) {
      // Somebody else joined it
      this.start = start;
      this.seatNames(start.humans);
      return;
    }
    this.start = start;
    this.dead.clear();
    this.view = perspective();
    this.readied.clear();
    this.director.start({ mode: start.mode, difficulty: start.difficulty }, start);
    if (start.mode === 'free') this.shooter.loot?.reset(this.shooter.time, start.seed);
    this.closeLobby();
  }

  seatNames(humans) {
    humans.forEach((human, i) => {
      const entrant = this.shooter.match?.entrants[this.view.id(i)];
      if (entrant) Object.assign(entrant, { human, isPlayer: true });
    });
  }

  /** Somebody who joined a running match takes a bot's place. */
  welcome(id) {
    const match = this.shooter.match;
    if (!this.start || !match || match.result || this.start.humans.includes(id)) return;
    const seat = this.start.humans.length;
    const entrant = match.entrants[this.view.id(seat)];
    if (!entrant) return;
    this.shooter.removeCrew(entrant.id);
    Object.assign(entrant, { human: id, isPlayer: true, state: 'active' });
    this.start = { ...this.start, humans: [...this.start.humans, id] };
    this.send({ t: 'start', ...this.start });
  }

  /** The team a follower's local team is on the host, which spawns and homes go by. */
  canonTeam(team) {
    return this.view.team(team);
  }

  /** The other players standing in the world, with the side each is on in a match. */
  foes() {
    const match = this.shooter.match;
    const out = [];
    for (const peer of this.peers.values()) {
      const entrant = match?.entrants.find((e) => e.human === peer.id);
      if (this.dead.has(peer.id) || entrant?.state === 'out' || (match && !entrant)) continue;
      out.push({ ...peer, entrant: entrant?.id ?? null, team: entrant?.team ?? null });
    }
    return out;
  }

  friend(id) {
    const entrant = this.shooter.match?.entrants.find((e) => e.human === id);
    return Boolean(entrant) && entrant.team === 0;
  }

  // Fighting

  shot(shot) {
    // A blast of pellets, or a fast weapon, is seen as a few rounds a second
    if (this.shooter.time - (this.shotAt ?? 0) < 0.1) return;
    this.shotAt = this.shooter.time;
    this.send({ t: 'shot', w: shot.weapon, from: shot.from, to: shot.to });
  }

  /** This player's round struck `to`; `bot` is the muzzle of a bot the host shoots for. */
  hit(to, damage, weapon, vehicle = false, bot = null) {
    this.send({ t: 'hit', to, dmg: Math.round(damage * 10) / 10, w: weapon, vehicle, bot });
  }

  react({ k, x, z, heading, police, wrecked }) {
    this.send({ t: 'react', k, x, z, heading, police, wrecked });
  }

  eject({ x, z, heading }) {
    this.send({ t: 'eject', x, z, heading });
  }

  /** The host takes a follower's word on a car of the traffic they shot or blew up. */
  carReacts(event) {
    const { shooter } = this;
    const car = shooter.traffic?.pin?.(event.k, event.x, event.z, event.heading);
    if (!car) {
      // A bus, or a car not on this road: whoever is in it still answers
      shooter.heat(event.police ? 'takedown' : 'hit');
      if (event.police) shooter.officers(event, event.wrecked);
      return;
    }
    shooter.occupants(car, event.wrecked);
    if (!event.wrecked) return;
    this.wrecked(car);
    shooter.explode?.(event.x, 0, event.z, event.heading);
    shooter.traffic.take(car);
  }

  wrecked(car) {
    const k = this.shooter.traffic?.indexOf?.(car) ?? -1;
    if (k >= 0) this.wrecks.push({ k, x: car.x, z: car.z, heading: car.yaw, until: this.shooter.time + WRECK_TOLD });
  }

  tellNpcs() {
    const { shooter } = this;
    this.wrecks = this.wrecks.filter((w) => w.until > shooter.time);
    const spot = (k, { x, z }, heading, gone) => [k, Math.round(x * 10), Math.round(z * 10), Math.round(heading * 100), gone];
    const cars = [
      ...this.wrecks.map((w) => spot(w.k, w, w.heading, 1)),
      ...(shooter.traffic?.stopped?.() ?? []).map((v) => spot(shooter.traffic.indexOf(v), v, v.yaw, 0))
    ].slice(0, 24);
    const peds = shooter.civilians?.report?.() ?? [];
    const any = cars.length > 0 || peds.length > 0;
    // Said once more when the last of it is over, so followers let go
    if (any || this.toldNpcs) this.send({ t: 'npcs', peds, cars });
    this.toldNpcs = any;
  }

  mirrorNpcs({ peds, cars }) {
    const { shooter } = this;
    shooter.civilians?.mirror?.(peds);
    const traffic = shooter.traffic;
    if (!traffic?.pin) return;
    const held = new Set();
    for (const [k, x, z, heading, gone] of cars) {
      if (gone) {
        const car = traffic.at(k);
        if (!car || !this.pinned.has(car)) continue;
        shooter.explode?.(x / 10, 0, z / 10, heading / 100);
        traffic.take(car);
        continue;
      }
      const car = traffic.pin(k, x / 10, z / 10, heading / 100);
      if (!car) continue;
      // Whoever was in it is the host's to act out
      car.reacted ??= 'left';
      held.add(car);
    }
    for (const car of this.pinned) if (car.pin && !held.has(car)) traffic.unpin(car);
    this.pinned = held;
  }

  heat(kind) {
    this.send({ t: 'heat', kind });
  }

  /** This player is, or is no longer, set to start. */
  ready(on) {
    if (on) this.readied.add(this.me);
    else this.readied.delete(this.me);
    if (this.active) this.send({ t: 'ready', on });
  }

  /** Who is on the match screen with this player, this player first: { id, name, ready, host }. */
  party(name) {
    const host = (id) => this.active && (id === this.me ? this.host : false);
    return [
      { id: this.me ?? 'me', name, ready: this.readied.has(this.me), host: host(this.me) },
      ...[...this.peers.values()].map((p) => ({ id: p.id, name: p.name ?? '', ready: this.readied.has(p.id), host: false }))
    ];
  }

  /** A window of a car cracked here: traffic goes by its place in the pool, anything else by its id. */
  glass(car) {
    const k = this.shooter.traffic?.indexOf?.(car) ?? -1;
    const id = car.netId?.startsWith?.('car:') ? car.netId : car.id ?? car.netId;
    if (k >= 0) this.send({ t: 'glass', k, g: car.glass });
    else if (typeof id === 'string') this.send({ t: 'glass', id, g: car.glass });
  }

  ram(to, { x, z, px = x, pz = z, heading, speed }) {
    this.send({ t: 'ram', to, x, z, px, pz, heading, speed });
  }

  /**
   * Somebody says they ran this player over. Believed only from somebody riding about there, and only when this
   * player was within a little of where their vehicle went.
   */
  takeRam(from, event) {
    const { shooter } = this;
    const peer = this.peers.get(from);
    const box = HITBOX[peer.mode];
    if (event.to !== this.me || !box || this.controller.activeMode !== 'person' || this.dead.has(from) || this.friend(from)) return;
    const { speed } = event;
    if (Math.abs(speed) < RAM_SPEED || Math.abs(speed) > 70 || Math.hypot(event.x - peer.x, event.z - peer.z) > 15) return;
    if (shooter.time < (this.rams.get(from) ?? 0)) return;
    if (![shooter.player, ...this.trail].some((at) => sweptNear(event, at, box, RAM_TOLERANCE))) return;
    this.rams.set(from, shooter.time + 1);
    const entrant = shooter.match?.entrants.find((e) => e.human === from)?.id ?? null;
    shooter.hurtPlayer(Math.min(100, Math.abs(speed) * 9), { x: event.x, z: event.z, pid: from, entrant, w: 'vehicle' });
  }

  /** Says what this player holds, on every change of it. */
  tellArms() {
    const { shooter } = this;
    const state = shooter.inventory[shooter.current];
    const w = shooter.unarmed ? null : shooter.current;
    const reload = !shooter.unarmed && state.reloadingUntil > shooter.time;
    const s = this.controller.activeMode === 'person' && Boolean(this.controller.entities.person?.sliding);
    const seat = this.controller.activeMode === 'car' ? this.controller.riding?.seat ?? 0 : null;
    const key = `${w}:${reload}:${s}:${seat}`;
    // Said again now and then: whoever just came may not have heard
    if (key === this.told && shooter.time - this.toldAt < 5) return;
    this.told = key;
    this.toldAt = shooter.time;
    this.send({ t: 'held', w, reload, s, seat });
  }

  /** Says what this player wears and where they are in a drop, on every change of it. */
  tellLook() {
    const look = this.look?.();
    if (!look) return;
    const director = this.director;
    const drop = director?.dropping ? director.royale.diver.phase : null;
    const key = `${look.outfit}:${look.glider}:${drop}`;
    // Said again now and then: whoever just came may not have heard
    if (key === this.worn && this.shooter.time - this.wornAt < 5) return;
    this.worn = key;
    this.wornAt = this.shooter.time;
    this.send({ t: 'wear', o: look.outfit, g: look.glider, d: drop });
  }

  /** What another player wears ({ look, drop }), or null while not known. */
  wear(id) {
    return this.looks.get(id) ?? null;
  }

  /** How many of the others are still on the bus. */
  riders() {
    let riding = 0;
    for (const [id, worn] of this.looks) if (worn.drop === 'bus' && this.peers.has(id)) riding++;
    return riding;
  }

  /** What another player has in their hands, for drawing them; null while not known. */
  held(id) {
    const arms = this.arms.get(id);
    if (!arms) return null;
    const { shooter } = this;
    const weapon = arms.w && Object.hasOwn(shooter.weapons, arms.w) ? shooter.weapons[arms.w] : null;
    const slide = Boolean(arms.slide);
    const seat = arms.seat ?? null;
    if (!weapon) return { model: null, reload: -1, kick: 0, slide, seat };
    const done = arms.reloadAt === null ? -1 : (shooter.time - arms.reloadAt) / weapon.reload;
    return { model: weapon.model, reload: done <= 1 ? done : -1, kick: Math.max(0, 1 - (shooter.time - arms.firedAt) * 8), slide, seat };
  }

  botHit(member, amount, w) {
    this.send({ t: 'bothit', b: member.id, dmg: amount, w });
  }

  /** This player went down to `source`: another player, a bot, or nothing in particular. */
  /** The host's line for the kill feed. */
  feed(line) {
    if (this.host) this.send({ t: 'feed', ...line });
  }

  down(source, line = {}) {
    const by = source?.pid ?? null;
    const bot = source?.entrant == null ? null : this.view.id(source.entrant);
    score(this.board, this.me, by);
    this.wasDead = true;
    this.send({ t: 'down', by, bot, ...line });
  }

  takeHit(from, event, host) {
    const { shooter } = this;
    if (event.to !== this.me || (event.bot && !host)) return;
    const peer = this.peers.get(from);
    const weapon = Object.hasOwn(shooter.weapons, event.w) ? shooter.weapons[event.w] : null;
    if (!peer || !weapon || (!event.bot && (this.dead.has(from) || this.friend(from)))) return;
    const at = event.bot ?? peer;
    if (!plausibleHit({ damage: event.dmg, weapon, from: at, victim: shooter.player })) return;
    // Each gunman of the host's fires at a pace of their own
    const gunman = event.bot ? `${Math.round(event.bot.x / 2)},${Math.round(event.bot.z / 2)}` : '';
    if (!this.gate(`${from}:${event.w}:${gunman}`, weapon, shooter.time)) return;
    const ridden = this.controller.activeMode;
    let damage = event.dmg;
    if (event.vehicle && ridden !== 'person' && !this.controller.riding) {
      this.hurtOwn(damage / 5);
      damage *= 0.5;
    }
    const entrant = event.bot ? null : shooter.match?.entrants.find((e) => e.human === from)?.id ?? null;
    shooter.hurtPlayer(damage, { x: at.x, z: at.z, pid: event.bot ? null : from, entrant });
  }

  // Loot and what lies on the ground

  itemId() {
    return `${this.me}:${this.nextItem++}`.slice(-160);
  }

  describe(pickup) {
    const { id, x, z, kind, weapon, rarity, ammo, rounds, amount } = pickup;
    return { id, x, z, kind, weapon, rarity, ammo, rounds, amount };
  }

  openChest(found) {
    if (!this.host) this.send({ t: 'open', key: found.key, x: this.shooter.player.x, z: this.shooter.player.z });
    else this.spill(found.key, this.shooter.player);
  }

  /** The host opens a chest, once, and everybody gets what was in it. */
  spill(key, opener) {
    const { shooter } = this;
    const found = shooter.loot?.spot(key);
    if (!found || Math.hypot(found.x - opener.x, found.z - opener.z) > 8) return;
    const items = shooter.loot.open({ key }, shooter.time);
    if (!items.length) return;
    const towards = Math.atan2(opener.x - found.x, opener.z - found.z);
    const list = items.map((item, i) => {
      const angle = towards + (i - (items.length - 1) / 2) * 0.55;
      return { ...item, id: this.itemId(), x: found.x + Math.sin(angle) * 1.3, z: found.z + Math.cos(angle) * 1.3 };
    });
    for (const item of list) shooter.addItem(item);
    this.send({ t: 'items', key, list });
  }

  /** Things left on the ground (a fallen bot's weapon): the host numbers them. */
  spawn(items) {
    if (!this.host) {
      this.send({ t: 'spawn', list: items.slice(0, 8) });
      return;
    }
    const list = items.map((item) => ({ ...item, id: this.itemId() }));
    for (const item of list) this.shooter.addItem(item);
    this.send({ t: 'items', list });
  }

  /** This player walked over something: theirs only once the host says so. */
  take(pickup) {
    if (this.host) this.grant(pickup.id, this.me);
    else if (this.shooter.time - (pickup.askedAt ?? -Infinity) > ASK_AGAIN) {
      pickup.askedAt = this.shooter.time;
      this.send({ t: 'take', id: pickup.id });
    }
  }

  grant(id, by) {
    if (!this.shooter.takeItem(id, by === this.me)) return;
    this.send({ t: 'taken', id, by });
  }

  // Vehicles

  /** What a request says about a vehicle: where it is as this browser has it. */
  request(op, id, mode, body = this.controller.entities[mode]) {
    return {
      op, id, mode, x: body.position.x, y: body.position.y, z: body.position.z, heading: body.heading,
      look: body.look, condition: body.condition
    };
  }

  ask(request) {
    if (this.host) this.applyVehicle(this.me, request);
    else this.send({ t: 'vreq', ...request });
  }

  applyVehicle(who, request) {
    for (const vehicle of this.table.apply(who, request)) {
      this.showVehicle(vehicle);
      this.tellVehicle(vehicle);
    }
  }

  tellVehicle(vehicle) {
    const { id, mode, x, y, z, heading, look, condition, seats, gone } = vehicle;
    this.send({ t: 'vs', v: { id, mode, x, y, z, heading, look, condition, seats, gone } });
  }

  /** A vehicle stands on the map only while nobody drives it. */
  showVehicle(vehicle) {
    const fleet = this.controller.fleet;
    fleet.removeId(vehicle.id);
    const { id, mode, x, y, z, heading, look, condition, seats, gone } = vehicle;
    if (!gone && !seats[0]) fleet.addSpot({ id, mode, x, y, z, heading, look, condition });
  }

  /** Vehicles others drive that still have a free seat, where their drivers are. */
  rides() {
    const out = [];
    for (const vehicle of this.table.entries.values()) {
      const driver = this.peers.get(vehicle.seats[0]);
      if (!driver || !vehicle.seats.includes(null)) continue;
      out.push({ mode: vehicle.mode, ride: vehicle.id, x: driver.x, y: driver.y, z: driver.z, heading: driver.heading });
    }
    return out;
  }

  /** Gets into a vehicle somebody else drives, in the first free seat. */
  boardRide(target) {
    const vehicle = this.table.get(target.ride);
    const seat = vehicle?.seats.indexOf(null) ?? -1;
    if (seat < 0) return;
    const { controller } = this;
    controller.moveBody(target.mode, target.x, target.z, target.heading);
    controller.riding = { id: target.ride, seat };
    this.seated = { id: target.ride, mode: target.mode, seat };
    controller.setMode(target.mode);
    this.ask(this.request('board', target.ride, target.mode));
  }

  /** On to the next free seat. The driver leaves the wheel only where getting out is allowed. */
  switchSeat() {
    const at = this.seated;
    const vehicle = at && this.table.get(at.id);
    if (!vehicle || !vehicle.seats.includes(null)) return;
    if (at.seat === 0 && this.controller.exitBlocked()) return;
    this.ask(this.request('switch', at.id, at.mode));
  }

  /** A standing vehicle shot by this player; the spot already carries the damage. */
  hurtSpot(spot, amount) {
    if (!spot?.id || spot.cop) return;
    if (!this.host) {
      this.send({ t: 'vreq', ...this.spotRequest('hurt', spot), amount });
      return;
    }
    const vehicle = this.table.ensure(this.spotRequest('hurt', spot));
    if (!vehicle) return;
    vehicle.condition = spot.condition;
    this.tellVehicle(vehicle);
  }

  spotRequest(op, spot) {
    const y = spot.y ?? this.controller.getGroundHeight(spot.x, spot.z);
    return { op, id: spot.id, mode: spot.mode, x: spot.x, y, z: spot.z, heading: spot.heading, look: spot.look, condition: spot.condition };
  }

  /** A vehicle blew up here: this player's own body, or a standing one the host saw burn. */
  wreck(ref) {
    const own = this.seated;
    if (own && ref === this.controller.entities[own.mode]) {
      this.ask(this.request('wreck', own.id, own.mode));
      this.seated = null;
    } else if (ref?.cop) ref.health = 0;
    else if (this.host && ref?.id) this.applyVehicle(this.me, this.spotRequest('wreck', ref));
    else if (this.host && ref) this.wrecked(ref);
  }

  hurtOwn(amount) {
    const body = this.controller.getActiveEntity();
    body.condition = Math.max(0, (body.condition ?? 100) - amount);
  }

  /** Follows this player's seat: getting in, out, dying and wrecks all show as a change of the controller's mode. */
  trackSeat() {
    const { controller } = this;
    const mode = controller.activeMode;
    const body = mode === 'person' ? null : controller.entities[mode];
    const riding = controller.riding;
    if (body && !riding) {
      body.netId ??= `${this.me}#${this.nextVehicle++}`.slice(-160);
      if (this.seated?.id !== body.netId || this.seated.seat !== 0) {
        if (this.seated) this.ask(this.request('leave', this.seated.id, this.seated.mode));
        this.seated = { id: body.netId, mode, seat: 0 };
        controller.fleet.removeId(body.netId);
        this.ask(this.request('board', body.netId, mode, body));
      }
    } else if (!body && this.seated) {
      this.ask(this.request('leave', this.seated.id, this.seated.mode));
      this.seated = null;
      controller.riding = null;
    }
    // A body nobody is in is not in the world: what stands there is the map's own vehicle
    for (const [kind, entity] of Object.entries(controller.entities)) {
      if (kind === 'person' || !entity.mesh) continue;
      entity.mesh.visible = (kind === mode && !controller.riding) || Boolean(controller.boarding?.active);
    }
  }

  /** The host's word on a vehicle, which may move this player out of a seat or to another one. */
  mirrorVehicle(vehicle) {
    this.table.mirror(vehicle);
    this.showVehicle(vehicle);
  }

  settleSeat() {
    const at = this.seated;
    const vehicle = at && this.table.get(at.id);
    if (!vehicle) return;
    const { controller } = this;
    const seat = vehicle.seats.indexOf(this.me);
    // Not answered yet: the word about this seat is still on its way
    if (seat < 0 && (vehicle.gone || (vehicle.seats[at.seat] && vehicle.seats[at.seat] !== this.me))) {
      this.seated = null;
      controller.riding = null;
      controller.setMode('person', { follow: true });
      return;
    }
    if (seat < 0 || seat === at.seat) return;
    at.seat = seat;
    controller.riding = seat === 0 ? null : { id: at.id, seat };
    if (seat === 0) controller.entities[at.mode].netId = at.id;
  }

  /** A passenger goes where the vehicle goes: its driver, or where it was left. */
  carry() {
    const riding = this.controller.riding;
    const vehicle = riding && this.table.get(riding.id);
    if (!vehicle) return;
    const at = this.peers.get(vehicle.seats[0]) ?? vehicle;
    const body = this.controller.entities[vehicle.mode];
    body.position.set(at.x, at.y, at.z);
    body.heading = at.heading;
    body.speed = 0;
  }

  /** Where this player sits, for a passenger's rounds and what the others draw; null when not a passenger. */
  seat() {
    const riding = this.controller.riding;
    if (!riding) return null;
    const body = this.controller.getActiveEntity();
    const [dx, up, dz] = SEATS[this.controller.activeMode]?.[riding.seat] ?? SEATS.car[1];
    const sin = Math.sin(body.heading), cos = Math.cos(body.heading);
    return {
      x: body.position.x + cos * dx + sin * dz, y: body.position.y + up, z: body.position.z - sin * dx + cos * dz
    };
  }

  // The host's match, as followers draw it

  tellState() {
    const { shooter, view } = this;
    const match = shooter.match;
    const arena = match?.arena;
    const state = {
      t: 'state', n: match ? this.start?.n ?? 0 : 0,
      bots: shooter.crew.slice(0, 32).map((m) => [
        m.id, view.id(m.entrant ?? 0), Math.round(m.x * 10), Math.round(m.z * 10), Math.round(m.heading * 100),
        (m.alive ? FLAG.alive : 0) | (m.crouching ? FLAG.crouch : 0) | (m.state === 'engage' ? FLAG.engage : 0), m.weapon
      ]),
      cops: shooter.describeUnits?.() ?? [],
      wanted: shooter.describeWanted?.() ?? [],
      entrants: match ? this.byId(match.entrants).map((e) => [e.state, e.kills ?? 0]) : [],
      over: Boolean(match?.result)
    };
    if (arena) {
      Object.assign(state, {
        score: arena.score.map((_, team) => Math.floor(arena.score[view.team(team)] * 10) / 10),
        flags: arena.flags.map((_, team) => {
          const flag = arena.flags[view.team(team)];
          return { x: flag.x, z: flag.z, holder: flag.holder === null ? null : view.id(flag.holder) };
        }),
        hill: arena.hill?.owner == null ? null : view.team(arena.hill.owner),
        left: arena.left, round: arena.round
      });
    } else if (match?.result) {
      state.winner = view.team(match.winner ?? 0);
      state.places = this.byId(match.entrants).map((e) => match.places?.[view.team(e.team)] ?? null);
    }
    this.send(state);
  }

  /** A list by this browser's ids, in the host's order. */
  byId(entrants) {
    return entrants.map((_, id) => entrants[this.view.id(id)]);
  }

  applyState(state) {
    const { shooter, view } = this;
    const match = shooter.match;
    // The open city's gunmen and wanted level (n 0), or those of the match both are in
    if (state.n !== (match ? this.start?.n : 0)) return;
    const mine = state.wanted?.find(([id]) => id === this.me);
    if (mine) Object.assign(shooter.wanted, { heat: mine[1] / 100, sinceSeen: mine[2] });
    shooter.mirrorUnits?.(state.cops ?? []);
    shooter.puppets(state.bots.map(([id, entrant, x, z, heading, flags, weapon]) => ({
      id, entrant: view.id(entrant), x: x / 10, z: z / 10, heading: heading / 100, weapon,
      alive: Boolean(flags & FLAG.alive), crouching: Boolean(flags & FLAG.crouch), engaged: Boolean(flags & FLAG.engage)
    })));
    if (!match) return;
    for (const [id, [status, kills]] of (state.entrants ?? []).entries()) {
      const entrant = match.entrants[view.id(id)];
      if (entrant) Object.assign(entrant, { state: status, kills });
    }
    this.director.follow(state, view);
  }

  // Scoreboard

  tellBoard() {
    this.send({ t: 'board', rows: [...this.board].slice(0, 32).map(([id, row]) => ({ id, ...row })) });
  }

  /** Takedowns and times down per player, best first. */
  rows() {
    return [this.me, ...this.peers.keys()]
      .map((id) => ({ name: this.name(id), ...(this.board.get(id) ?? { k: 0, d: 0 }) }))
      .sort((a, b) => b.k - a.k || a.d - b.d)
      .slice(0, 8);
  }

  // The wire, and each frame

  onEvent(from, host, raw) {
    const event = readEvent(raw, host);
    if (!this.active || !event || !this.peers.has(from)) return;
    const { shooter } = this;
    // The host's own word is for followers
    if (host && this.host) return;
    switch (event.t) {
      case 'hello':
        // Somebody who just arrived has not heard what this player holds
        this.told = this.worn = null;
        if (!this.host) break;
        this.welcome(from);
        this.snapshot();
        break;
      case 'snap':
        if (this.synced) break;
        this.synced = true;
        if (event.start) this.follow(event.start);
        shooter.loot?.mirror(shooter.time, event.start?.seed ?? event.seed, event.opened);
        break;
      case 'start':
        this.follow(event);
        break;
      case 'open':
        if (this.host) this.spill(event.key, event);
        break;
      case 'items':
        if (event.key) shooter.loot?.markOpened(event.key);
        for (const item of event.list) shooter.addItem(item);
        break;
      case 'spawn':
        if (this.host) this.spawn(event.list);
        break;
      case 'take': {
        const pickup = shooter.pickups.find((p) => p.id === event.id);
        const peer = this.peers.get(from);
        if (this.host && pickup && Math.hypot(pickup.x - peer.x, pickup.z - peer.z) < 6) this.grant(event.id, from);
        break;
      }
      case 'taken':
        shooter.takeItem(event.id, event.by === this.me);
        break;
      case 'drop':
        shooter.loot?.dropAt(event);
        break;
      case 'dropgone':
        shooter.loot?.dropGone(shooter.time);
        break;
      case 'shot': {
        const arms = this.arms.get(from);
        if (arms) Object.assign(arms, { w: event.w, firedAt: shooter.time });
        else this.arms.set(from, { w: event.w, reloadAt: null, firedAt: shooter.time });
      }
        shooter.remoteShot({ weapon: event.w, from: event.from, to: event.to });
        break;
      case 'hit':
        this.takeHit(from, event, host);
        break;
      case 'ram':
        this.takeRam(from, event);
        break;
      case 'down': {
        this.dead.add(from);
        score(this.board, from, event.by ?? null);
        if (event.by === this.me) shooter.scored();
        shooter.showKill?.({ k: event.by ?? event.npc ?? null, v: from, w: event.w, a: event.a ?? [], out: Boolean(event.out) });
        const match = shooter.match;
        const entrant = match?.entrants.find((e) => e.human === from);
        if (this.host && entrant) {
          const killer = event.by ? match.entrants.find((e) => e.human === event.by)?.id : event.bot == null ? null : this.view.id(event.bot);
          shooter.knockedOut(entrant.id, killer ?? null);
        }
        break;
      }
      case 'up':
        this.dead.delete(from);
        break;
      case 'wear':
        this.looks.set(from, { look: readLook({ outfit: event.o, glider: event.g }), drop: event.d ?? null });
        break;
      case 'held': {
        const before = this.arms.get(from);
        if (event.s && !before?.slide) shooter.sfx?.at('slide', this.peers.get(from), 1);
        this.arms.set(from, { w: event.w ?? null, reloadAt: event.reload ? shooter.time : null, firedAt: before?.firedAt ?? -1, slide: Boolean(event.s), seat: event.seat ?? null });
        break;
      }
      case 'react': {
        const peer = this.peers.get(from);
        if (!this.host || Math.hypot(event.x - peer.x, event.z - peer.z) >= 250) break;
        shooter.offender = from;
        this.carReacts(event);
        shooter.offender = null;
        break;
      }
      case 'eject': {
        const peer = this.peers.get(from);
        if (this.host && Math.hypot(event.x - peer.x, event.z - peer.z) < NPC_REACH) shooter.ejectDriver(event, peer);
        break;
      }
      case 'npchit': {
        const peer = this.peers.get(from);
        if (!this.host || !(event.dmg > 0 && event.dmg <= 500) || Math.hypot(event.x - peer.x, event.z - peer.z) > NPC_REACH) break;
        const person = shooter.civilians?.adopt?.(event.i, event.x, event.z);
        if (!person) break;
        shooter.heat(shooter.civilians.hurt(person, event.dmg, peer) ? 'takedown' : 'hit', from);
        break;
      }
      case 'feed':
        shooter.showKill?.({ ...event, a: event.a ?? [] });
        break;
      case 'npcs':
        this.mirrorNpcs(event);
        break;
      case 'heat':
        if (this.host) shooter.heat(event.kind, from);
        break;
      case 'bothit': {
        if (this.host && event.b >= HELI_BOT && event.dmg > 0 && event.dmg <= 500) {
          const unit = shooter.police.units.find((u) => u.id === event.b - HELI_BOT);
          if (unit) shooter.hitHeli(unit, event.dmg, from);
          break;
        }
        const member = this.host && shooter.crew.find((m) => m.id === event.b && m.alive);
        const entrant = shooter.match?.entrants.find((e) => e.human === from);
        if (!member || (shooter.match && (!entrant || entrant.team === member.team)) || !(event.dmg > 0 && event.dmg <= 500)) break;
        shooter.mark?.(member, from, event.w ?? null);
        shooter.damageCrew(member, event.dmg, false, entrant?.id ?? null);
        if (!member.alive) shooter.heat('takedown', from);
        break;
      }
      case 'ready':
        if (event.on) this.readied.add(from);
        else this.readied.delete(from);
        break;
      case 'glass':
        shooter.mirrorGlass?.(event);
        break;
      case 'state':
        this.applyState(event);
        break;
      case 'board':
        this.board = new Map(event.rows.map(({ id, k, d }) => [id, { k, d }]));
        break;
      case 'vreq':
        if (this.host) this.applyVehicle(from, event);
        break;
      case 'vs':
        this.mirrorVehicle(event.v);
        break;
      default:
        break;
    }
  }

  /** Once a frame, after the controller moved and before the shooter's turn. */
  update() {
    if (!this.active) return;
    const { shooter } = this;
    if (shooter.loot) shooter.loot.remote = !this.host;
    // The host may not have been listening yet: asked again until the world arrives
    if (!this.synced && !this.host && shooter.time - this.helloAt > ASK_AGAIN) {
      this.helloAt = shooter.time;
      this.send({ t: 'hello' });
    }
    if (this.wasDead && !shooter.deadUntil) {
      this.wasDead = false;
      this.send({ t: 'up' });
    }
    const { x, z } = shooter.player ?? {};
    if (x !== undefined) this.trail = [...this.trail.filter((p) => shooter.time - p.at < TRAIL), { x, z, at: shooter.time }];
    this.tellArms();
    this.tellLook();
    this.settleSeat();
    this.trackSeat();
    this.carry();
    if (!this.host || shooter.time - this.stateAt < STATE_EVERY) return;
    this.stateAt = shooter.time;
    this.tellState();
    this.tellNpcs();
    const drop = shooter.loot?.schedule.drop ?? null;
    if (drop && this.drop !== drop) this.send({ t: 'drop', x: drop.x, z: drop.z, height: drop.height });
    else if (!drop && this.drop) this.send({ t: 'dropgone' });
    this.drop = drop;
  }
}
