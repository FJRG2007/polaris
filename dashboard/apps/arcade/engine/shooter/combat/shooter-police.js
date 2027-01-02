// The shooter's side of the police (modes/police.js): who saw a deed, whose level it raises, who the officers are
// after, and the units drawn. Methods of Shooter, kept apart from its weapons.

import * as THREE from 'three/webgpu';
import { botAccuracy, damageAt } from './ballistics.js';
import { coolWanted, createWanted, raiseWanted, stars } from './combat-ai.js';
import { HEARING, PoliceDispatch, RESPONSE, witnessed } from '../modes/police.js';

const KINDS = ['patrol', 'tactical', 'block', 'heli'];
// Metres a unit or officer can keep a suspect in view from
const WATCH = 80;
const BOT_SHARE = 0.3;
// A follower tells a hit on the helicopter as a hit on a bot with this added to the unit's number
export const HELI_BOT = 1_000_000;
const _from = new THREE.Vector3();

export const policeMethods = {
  initPolice() {
    this.suspects = new Map(); // the other players of a session: id -> { wanted, lastSeen }
    this.offender = null; // whose doing is being judged, when it is not this player's
    this.unitViews = new Map();
    this.unitBody = null; // (kind) => { root, rotors }, from the game
    this.roads = null; // () => the map's road nodes, from the game
    this.police = new PoliceDispatch({
      nodes: () => this.roads?.() ?? [],
      takePatrol: (at) => this.traffic?.takePatrol?.(at.x, at.z) ?? null,
      inView: (point) => this.inView(point),
      stepOut: (unit, response, suspect) => this.stepOut(unit, response, suspect),
      gunner: (unit, suspect) => this.gunner(unit, suspect)
    });
  },

  suspect(id) {
    let entry = this.suspects.get(id);
    if (!entry) this.suspects.set(id, entry = { wanted: createWanted(), lastSeen: null });
    return entry;
  },

  /** Whether any player could see something appear or vanish at `point`. */
  inView(point) {
    const camera = this.cameraSystem.camera;
    const eye = { x: this.player.x, y: this.player.y + 1.6, z: this.player.z };
    const at = { x: point.x, y: this.groundAt(point.x, point.z) + 1.2, z: point.z };
    const away = Math.hypot(point.x - eye.x, point.z - eye.z);
    camera.getWorldDirection(_from);
    const ahead = (point.x - eye.x) * _from.x + (point.z - eye.z) * _from.z > 0;
    if (away < 60 || (ahead && away < 260 && this.colliderGrid().sees(at, eye))) return true;
    return (this.net?.foes() ?? []).some((p) => Math.hypot(point.x - p.x, point.z - p.z) < 100);
  },

  /** Whether anybody about noticed a deed at `at`: passers-by, officers and police cars. */
  seenBy(kind, at) {
    // A map without passers-by has nobody to ask: every deed counts
    if (!this.civilians?.bodies) return true;
    const witnesses = [
      ...this.civilians.bodies(at.x, at.z, HEARING),
      ...this.crew.filter((m) => m.alive && m.police),
      ...this.police.units
    ];
    const grid = this.colliderGrid();
    const head = (p) => ({ x: p.x, y: this.groundAt(p.x, p.z) + 1.6, z: p.z });
    return witnessed(kind, at, witnesses, (a, b) => grid.sees(head(a), head(b)));
  },

  /**
   * The wanted level: each player's own, raised only by what somebody noticed. In a session the host judges it; `by`
   * is the player it is about when that is not this one.
   */
  heat(kind, by = this.offender) {
    if (this.match) return;
    if (this.net?.follower) {
      this.net.heat(kind);
      return;
    }
    const peer = by ? this.net?.peers.get(by) : null;
    if (by && !peer) return;
    const at = peer ?? this.player;
    if (!this.seenBy(kind, at)) return;
    const entry = by ? this.suspect(by) : null;
    raiseWanted(entry?.wanted ?? this.wanted, kind);
    const place = { x: at.x, z: at.z };
    if (entry) entry.lastSeen = place;
    else this.lastSeenAt = place;
  },

  /** This player and the others, as the dispatcher looks for them. */
  hunted() {
    const me = {
      id: this.net?.me ?? 'me', x: this.player.x, y: this.player.y, z: this.player.z, wanted: this.wanted,
      heading: this.controllerManager.getActiveEntity().heading, alive: this.deadUntil <= this.time, lastSeen: this.lastSeenAt
    };
    const others = (this.net?.foes() ?? []).map((p) => {
      const entry = this.suspect(p.id);
      return { id: p.id, x: p.x, y: p.y, z: p.z, heading: p.heading, wanted: entry.wanted, alive: true, lastSeen: entry.lastSeen };
    });
    return [me, ...others];
  },

  /** Whether the police are after this body (`bodies` of updateCrew). */
  isHunted(body) {
    if (body.isPlayer) return stars(this.wanted) > 0;
    return Boolean(body.remote) && stars(this.suspect(body.remote).wanted) > 0;
  },

  /** Cools each level while nobody has its player in sight, and remembers where they were last had. */
  watchSuspects(dt, suspects) {
    const grid = this.colliderGrid();
    const watchers = [...this.crew.filter((m) => m.alive && m.police), ...this.police.units];
    for (const s of suspects) {
      if (stars(s.wanted) === 0 && s.wanted.heat === 0) continue;
      const seen = s.alive && watchers.some((w) => Math.hypot(w.x - s.x, w.z - s.z) < WATCH
        && grid.sees({ x: w.x, y: (w.y || this.groundAt(w.x, w.z)) + 1.7, z: w.z }, { x: s.x, y: s.y + 1.2, z: s.z }));
      coolWanted(s.wanted, dt, seen);
      if (!seen) continue;
      const place = { x: s.x, z: s.z };
      if (s.id === (this.net?.me ?? 'me')) this.lastSeenAt = place;
      else this.suspect(s.id).lastSeen = place;
    }
  },

  updatePolice(dt) {
    if (!this.match && !this.net?.follower) {
      const suspects = this.hunted();
      this.watchSuspects(dt, suspects);
      this.police.update(dt, suspects);
    } else if (this.match && this.police.units.length) this.police.reset();
    this.drawUnits(dt);
  },

  /** Officers out of a car that got there, after whoever it was sent for. */
  stepOut(unit, response, suspect) {
    const target = suspect.lastSeen ?? suspect;
    for (let i = 0; i < response.officers && this.crew.length < 24; i++) {
      const side = i % 2 ? 1 : -1;
      let x = unit.x + Math.cos(unit.heading) * 1.8 * side, z = unit.z - Math.sin(unit.heading) * 1.8 * side - i * 0.4;
      if (this.blocked(x, z)) [x, z] = [unit.x, unit.z];
      const member = this.makeMember(this.nextCrewId, x, z, 1, null, 'steady', response.weapon, response.health);
      member.police = true;
      member.suspect = suspect.id;
      member.state = 'investigate';
      member.target = { x: target.x, z: target.z };
      member.nextShotAt = this.time + 1.5;
    }
  },

  /** The marksman in the helicopter: a burst at a suspect it can see. */
  gunner(unit, suspect) {
    const grid = this.colliderGrid();
    const muzzle = { x: unit.x, y: unit.y, z: unit.z };
    const chest = { x: suspect.x, y: suspect.y + 1.2, z: suspect.z };
    if (!grid.sees(muzzle, chest)) return;
    const me = suspect.id === (this.net?.me ?? 'me');
    const weapon = this.weapons[RESPONSE[5].weapon] ?? this.weapons[this.order[0]];
    const speed = me ? this.controllerManager.getActiveEntity().speed : 0;
    const distance = Math.hypot(chest.x - muzzle.x, chest.y - muzzle.y, chest.z - muzzle.z);
    const hit = Math.random() < botAccuracy({ distance, targetSpeed: speed, moving: true });
    const miss = hit ? 0 : 1 + Math.random() * 1.5;
    const to = { x: chest.x + miss, y: hit ? chest.y : this.groundAt(chest.x, chest.z), z: chest.z + miss };
    this.remoteShot({ weapon: weapon.id, from: muzzle, to });
    if (this.net) this.net.shot({ weapon: weapon.id, from: muzzle, to });
    if (!hit) return;
    const damage = damageAt(weapon, distance, 'body') * BOT_SHARE;
    if (me) this.hurtPlayer(damage, muzzle);
    else this.net?.hit(suspect.id, damage, weapon.id, false, muzzle);
  },

  /** The helicopter is something to shoot at. */
  heliTargets() {
    return this.police.units.filter((u) => u.kind === 'heli').map((u) => ({
      id: `heli:${u.id}`, heli: u, alive: true, parts: [{ part: 'body', radius: 2.4, x: u.x, y: u.y + 1.5, z: u.z }]
    }));
  },

  hitHeli(unit, amount, by = null) {
    if (this.net?.follower) {
      this.net.botHit({ id: HELI_BOT + unit.id }, amount, null);
      return;
    }
    this.heat('hit', by);
    if (this.police.hit(unit.id, amount)) this.explode(unit.x, unit.y, unit.z, unit.heading, { car: false });
  },

  /** Police cars are solid to rounds, like any other. */
  unitTargets() {
    return this.police.units.filter((u) => u.kind !== 'heli').map((u) => {
      u.cop = true;
      return { ref: u, x: u.x, y: 0, z: u.z, heading: u.heading, look: { body: u.kind === 'tactical' ? 'suv' : 'sedan' } };
    });
  },

  drawUnits(dt) {
    const seen = new Set();
    for (const unit of this.unitBody ? this.police.units : []) {
      seen.add(unit.id);
      let view = this.unitViews.get(unit.id);
      if (!view) {
        view = this.unitBody(unit.kind);
        view.root.position.set(unit.x, 0, unit.z);
        this.unitViews.set(unit.id, view);
        this.root.add(view.root);
      }
      // A follower's units glide to where the host last said they are
      if (unit.to) {
        const ease = 1 - Math.exp(-dt * 8);
        unit.x += (unit.to.x - unit.x) * ease;
        unit.z += (unit.to.z - unit.z) * ease;
        unit.y = unit.to.y;
      }
      view.root.position.set(unit.x, unit.kind === 'heli' ? unit.y : this.groundAt(unit.x, unit.z), unit.z);
      view.root.rotation.y = unit.heading;
      for (const rotor of view.rotors ?? []) rotor.mesh.rotation[rotor.axis] += rotor.speed * dt;
    }
    for (const [id, view] of this.unitViews) {
      if (seen.has(id)) continue;
      this.root.remove(view.root);
      this.unitViews.delete(id);
    }
  },

  /** The units as the host says them, decimetres and hundredths. */
  describeUnits() {
    return this.police.units.slice(0, 14).map((u) => [
      u.id, KINDS.indexOf(u.kind), Math.round(u.x * 10), Math.round(u.z * 10), Math.round(u.heading * 100), Math.round(u.y)
    ]);
  },

  mirrorUnits(list) {
    this.police.units = list.filter(([, kind]) => KINDS[kind]).map(([id, kind, x, z, heading, y]) => {
      const unit = this.police.units.find((u) => u.id === id) ?? { id, kind: KINDS[kind], x: x / 10, y, z: z / 10, health: Infinity };
      unit.heading = heading / 100;
      unit.to = { x: x / 10, y, z: z / 10 };
      return unit;
    });
  },

  /** Every player's level, for the followers: [id, heat in hundredths, seconds unseen]. */
  describeWanted() {
    return this.hunted().slice(0, 32).map((s) => [s.id, Math.round(s.wanted.heat * 100), Math.min(999, Math.floor(s.wanted.sinceSeen))]);
  },

  /** Nothing is wanted of somebody who went down, or left. */
  pardon(id = null) {
    if (id) {
      this.suspects.delete(id);
      return;
    }
    this.wanted = createWanted();
    this.lastSeenAt = null;
  }
};
