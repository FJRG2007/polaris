// Runs what a match needs from the scene: the arena built far from the hidden city (its colliders swapped in for the
// city's), the bus and parachutes of a battle royale and its closing circle. The rules are in arena.js and royale.js;
// the shooter asks this for spawn points, bot orders and what a takedown means.

import { t } from '../i18n.js';
import * as THREE from 'three/webgpu';
import { parseArenaMode } from './match.js';
import { arenaMap } from '../world/arenas.js';
import { createWeaponState } from '../combat/weapons.js';
import { boxSolid, roundSolid } from '../world/solids.js';
import { arenaKill, arenaTick, createArena, finish, ladderWeapon } from './arena.js';
import { seatHumans } from '../net/rules.js';
import { DROP, ZONE_DAMAGE, busAt, createDiver, stepDiver, zoneAt } from './royale.js';

const COLORS = { floor: 0x4a4e55, boundary: 0x6b5a4a, wall: 0x8d8f94, container: 0x2f6f8f, crate: 0x9a7440, barrier: 0xc9c5bb, pillar: 0x7d6a5a };
const TEAM_COLORS = [0x38d9ff, 0xff4438];
const _look = new THREE.Vector3();
const _dummy = new THREE.Object3D();

const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
const paint = (color, extra = {}) => new THREE.MeshStandardNodeMaterial({ color, roughness: 0.8, ...extra });

export class MatchDirector {
  /**
   * @param {object} deps
   * @param {object} deps.scene
   * @param {object} deps.shooter           combat/shooter.js
   * @param {object} deps.controllerManager
   * @param {object} deps.cameraSystem
   * @param {object[]} deps.colliders       the live collider list, shared with the controller, camera and shooter
   * @param {{ x: number, z: number }} deps.dropCenter
   * @param {(hidden: { city: boolean, traffic: boolean }) => void} deps.hide
   */
  constructor({ scene, shooter, controllerManager, cameraSystem, colliders, dropCenter, hide }) {
    Object.assign(this, { scene, shooter, controller: controllerManager, cameraSystem, colliders, dropCenter, hide });
    this.arena = null;
    this.map = null;
    this.royale = null;
    this.saved = null;
    this.root = null;
    shooter.director = this;
  }

  /** No civilians or traffic are simulated: every match but the open city. */
  get quiet() {
    return Boolean(this.arena || this.royale);
  }

  /** The player is on the bus or in the air: the controller must not move them. */
  get dropping() {
    return Boolean(this.royale && this.royale.diver.phase !== 'landed');
  }

  /** Starts the match of `settings`, leaving whatever was being played. `shared`: the session's, as the host began it. */
  start(settings, shared = this.shooter.net?.begin(settings)) {
    this.leave();
    this.shared = shared ?? null;
    if (shared && this.shooter.net.follower) settings = { mode: shared.mode, difficulty: shared.difficulty };
    const arena = parseArenaMode(settings.mode);
    if (settings.mode === 'free') this.shooter.startMatch(settings, shared?.seed);
    else if (arena) this.startArena(arena, settings);
    else this.startRoyale(settings);
    this.shooter.say(this.title(settings.mode), 3);
  }

  title(mode) {
    const arena = parseArenaMode(mode);
    if (arena) return `${t(`lobby.games.${arena.game}`)} · ${t(`lobby.maps.${arena.map}`)}`;
    return mode === 'free' ? t('lobby.kinds.free') : `${t('lobby.kinds.royale')} · ${t(`lobby.modes.${mode}`)}`;
  }

  /** Puts the session's players into a match: its first places are theirs. */
  seatPlayers(entrants) {
    const { shared, shooter } = this;
    const net = shooter.net;
    if (!shared || !net) return;
    const me = Math.max(0, shared.humans.indexOf(net.me));
    net.seatedAs(seatHumans(entrants, shared.humans, me));
    shooter.match.shared = true;
  }

  /** The host's word on the match, as a follower takes it. */
  follow(state, view) {
    const { shooter, arena } = this;
    const match = shooter.match;
    const me = match.entrants[0];
    if (arena) {
      const kills = this.kills ?? 0;
      this.kills = me.kills;
      if (arena.game === 'gun' && me.kills !== kills) this.arm(0);
      arena.score = arena.score.map((_, team) => state.score?.[view.team(team)] ?? 0);
      arena.flags.forEach((flag, team) => {
        const told = state.flags?.[view.team(team)];
        if (told) Object.assign(flag, { x: told.x, z: told.z, holder: told.holder == null ? null : view.id(told.holder) });
      });
      if (arena.hill) arena.hill.owner = state.hill == null ? null : view.team(state.hill);
      arena.left = state.left ?? arena.left;
      if (state.round && state.round !== arena.round) {
        arena.round = state.round;
        shooter.respawn();
        shooter.deadUntil = 0;
        this.spawnPlayer();
        shooter.say(t('shooter.round', { round: arena.round }), 2);
      } else if (this.down && me.state === 'active') {
        shooter.revive();
        this.spawnPlayer();
        if (arena.game === 'gun') this.arm(0);
      }
      this.down = me.state !== 'active';
      this.drawObjectives();
      if (state.over && !arena.result) {
        finish(arena);
        shooter.decide(arena.result);
      }
      return;
    }
    if (!state.over || state.winner == null) return;
    const won = view.team(state.winner) === 0;
    shooter.decide({ won, place: won ? 1 : state.places?.[view.id(0)] ?? 2 });
  }

  /** The city as it was before an arena or a royale. */
  leave() {
    const saved = this.saved;
    const { shooter, controller } = this;
    this.arena = this.map = this.royale = null;
    this.down = false;
    this.kills = 0;
    shooter.holdReinforce = false;
    shooter.weaponLock = false;
    shooter.match = null;
    this.clearRoot();
    if (!saved) return;
    this.saved = null;
    shooter.civilians = saved.civilians;
    if (controller.fleet) {
      controller.fleet.traffic = saved.traffic;
      if (saved.spots) controller.fleet.setSpots(saved.spots);
    }
    this.hide({ city: false, traffic: false });
    if (saved.colliders) this.swapColliders(saved.colliders, saved.world);
    const person = controller.entities.person;
    if (person.mesh) person.mesh.visible = true;
    this.place(saved.x, saved.z, saved.heading);
  }

  clearRoot() {
    if (!this.root) return;
    this.scene.remove(this.root);
    this.root.traverse((o) => {
      o.geometry?.dispose();
      o.material?.dispose?.();
    });
    this.root = null;
  }

  swapColliders(next, world) {
    this.colliders.length = 0;
    for (const c of next) this.colliders.push(c);
    this.controller.world = world;
    this.controller._colliderCells = null;
    this.shooter.grid = null;
    this.shooter.nearRefreshAt = 0;
  }

  /** The player on foot at (x, z). */
  place(x, z, heading) {
    const controller = this.controller;
    if (controller.activeMode !== 'person') controller.setMode('person', { follow: true });
    controller.moveBody('person', x, z, heading);
    const person = controller.entities.person;
    person.verticalVel = 0;
    person.rig?.reset(person.position.x, person.position.z, heading, () => person.position.y, controller);
  }

  save() {
    const controller = this.controller;
    const active = controller.getActiveEntity();
    this.saved = {
      x: active.position.x, z: active.position.z, heading: active.heading, civilians: this.shooter.civilians,
      traffic: controller.fleet?.traffic ?? null, spots: null, colliders: null, world: controller.world
    };
    this.shooter.civilians = null;
    if (controller.fleet) controller.fleet.traffic = null;
    if (controller.activeMode !== 'person') controller.setMode('person', { follow: true });
  }

  // Arena

  startArena({ game, map: id }, settings) {
    const map = arenaMap(id);
    const { shooter, controller } = this;
    this.save();
    this.saved.colliders = this.colliders.slice();
    this.saved.spots = controller.fleet ? [...controller.fleet.cells.values()].flat() : null;
    this.hide({ city: true, traffic: true });
    this.map = map;
    this.buildArena(map);
    const solids = map.obstacles.map((o) => (o.kind === 'pillar'
      ? roundSolid({ x: o.x, z: o.z, rx: o.w / 2, maxY: o.h })
      : boxSolid({ x: o.x, z: o.z, w: o.w, d: o.d, maxY: o.h })));
    this.swapColliders(solids, { ...this.saved.world, groundHeight: () => 0, shoreAt: null });
    controller.fleet?.setSpots(map.cars);

    shooter.startMatch({ mode: 'free' }, this.shared?.seed);
    this.arena = createArena(game, map);
    shooter.match = {
      mode: settings.mode, difficulty: settings.difficulty, rules: { cap: this.arena.entrants.length },
      entrants: this.arena.entrants, arena: this.arena, result: null, reported: false,
      center: { x: map.hill.x, z: map.hill.z }, startedAt: shooter.time
    };
    this.seatPlayers(this.arena.entrants);
    shooter.weaponLock = game === 'gun';
    if (game === 'gun') this.arm(0);
    shooter.nextSpawnAt = shooter.time + 0.5;
    this.spawnPlayer();
    this.drawObjectives();
  }

  buildArena(map) {
    const root = this.root = new THREE.Group();
    root.name = 'MatchArena';
    const add = (geometry, color, x, y, z) => {
      const mesh = new THREE.Mesh(geometry, paint(color));
      mesh.position.set(x, y, z);
      root.add(mesh);
    };
    add(new THREE.BoxGeometry(map.half.x * 2 + 4, 0.2, map.half.z * 2 + 4), COLORS.floor, map.hill.x, -0.1, map.hill.z);
    for (const o of map.obstacles) {
      const shape = o.kind === 'pillar' ? new THREE.CylinderGeometry(o.w / 2, o.w / 2, o.h, 12) : new THREE.BoxGeometry(o.w, o.h, o.d);
      add(shape, COLORS[o.kind], o.x, o.h / 2, o.z);
    }
    this.flagMeshes = [];
    this.hillMesh = null;
    this.scene.add(root);
    root.updateMatrixWorld(true);
  }

  /** The flags and the hill, where the rules have any. */
  drawObjectives() {
    const arena = this.arena;
    if (arena.hill && !this.hillMesh) {
      this.hillMesh = new THREE.Mesh(new THREE.TorusGeometry(arena.hill.r, 0.15, 6, 48).rotateX(Math.PI / 2),
        new THREE.MeshBasicNodeMaterial({ color: 0xffffff }));
      this.hillMesh.position.set(arena.hill.x, 0.15, arena.hill.z);
      this.root.add(this.hillMesh);
    }
    if (this.hillMesh) this.hillMesh.material.color.set(TEAM_COLORS[arena.hill.owner] ?? 0xffffff);
    arena.flags.forEach((flag, i) => {
      if (!this.flagMeshes[i]) {
        const group = new THREE.Group();
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.4, 6), paint(0xdddddd));
        pole.position.y = 1.2;
        const cloth = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.55, 0.04), new THREE.MeshBasicNodeMaterial({ color: TEAM_COLORS[i] }));
        cloth.position.set(0.47, 2.1, 0);
        group.add(pole, cloth);
        this.root.add(group);
        this.flagMeshes[i] = group;
      }
      // Carried, it rides over the carrier's head
      this.flagMeshes[i].position.set(flag.x, flag.holder === null ? 0 : 1.2, flag.z);
    });
    this.root.updateMatrixWorld(true);
  }

  /** Where somebody of `team` comes in: the spawn of their side (any side without teams) furthest from the player. */
  spawnAt(team) {
    // The sides of the map are the host's
    const side = this.shooter.net?.canonTeam(team) ?? team;
    const spawns = this.arena.rules.teams ? this.map.spawns[side] : this.map.spawns.flat();
    const from = this.shooter.player;
    const distance = (p) => Math.hypot(p.x - from.x, p.z - from.z);
    const picks = Array.from({ length: 3 }, () => spawns[Math.floor(Math.random() * spawns.length)]);
    const best = picks.reduce((a, b) => (distance(b) > distance(a) ? b : a));
    return { x: best.x + Math.random() * 2 - 1, z: best.z + Math.random() * 2 - 1 };
  }

  spawnPlayer() {
    const at = this.spawnAt(0);
    this.place(at.x, at.z, Math.PI);
  }

  /** A bot's or the player's weapon in a gun game, by the takedowns they have. */
  arm(id) {
    const shooter = this.shooter;
    const weapon = ladderWeapon(shooter.order, this.arena.entrants[id].kills);
    if (id === 0) {
      shooter.current = weapon;
      shooter.unarmed = false;
      shooter.inventory = { [weapon]: createWeaponState(shooter.weapons[weapon]) };
      shooter.anim.shown = null;
      return;
    }
    const member = shooter.crew.find((m) => m.alive && m.entrant === id);
    if (member) shooter.armMember(member, weapon);
  }

  /** The shooter brought a bot in. */
  spawned(member) {
    if (this.arena?.game === 'gun') this.arm(member.entrant);
  }

  kill(victim, killer) {
    arenaKill(this.arena, victim, killer);
    if (this.arena.game === 'gun' && killer !== null && killer !== undefined) this.arm(killer);
  }

  /** Where a bot must go whatever it is fighting, or null. */
  order(member) {
    const arena = this.arena;
    if (!arena) {
      const zone = this.royale?.zone;
      const center = this.dropCenter;
      return zone && Math.hypot(member.x - center.x, member.z - center.z) > zone.r ? center : null;
    }
    if (arena.flags.some((f) => f.holder === member.entrant)) return arena.flags[member.team].home;
    const hill = arena.hill;
    return hill && Math.hypot(member.x - hill.x, member.z - hill.z) > hill.r * 0.8 ? hill : null;
  }

  /** Where a bot with nothing to fight walks to. */
  wander(member) {
    const arena = this.arena;
    const jitter = (spread) => (Math.random() - 0.5) * spread;
    if (!arena) {
      const r = Math.max(5, this.royale.zone.r * 0.8) * Math.sqrt(Math.random());
      const angle = Math.random() * Math.PI * 2;
      const x = this.dropCenter.x + Math.sin(angle) * r, z = this.dropCenter.z + Math.cos(angle) * r;
      // A leg at a time, so a building in the way only costs one leg of the walk
      const leg = Math.min(1, 35 / (Math.hypot(x - member.x, z - member.z) || 1));
      return { x: member.x + (x - member.x) * leg + jitter(12), z: member.z + (z - member.z) * leg + jitter(12) };
    }
    if (arena.hill) return { x: arena.hill.x + jitter(arena.hill.r), z: arena.hill.z + jitter(arena.hill.r) };
    // Half of each side goes for the other flag
    if (arena.flags.length && member.id % 4 < 2) {
      const flag = arena.flags[1 - member.team];
      return { x: flag.x + jitter(2), z: flag.z + jitter(2) };
    }
    const { half, hill } = this.map;
    return { x: hill.x + jitter(half.x * 1.7), z: hill.z + jitter(half.z * 1.7) };
  }

  /** The point a bot comes in at: its side's spawn in an arena, where its parachute touched down in a royale. */
  spawnPoint(team) {
    if (this.arena) return this.spawnAt(team);
    const landing = this.royale?.landing;
    if (!landing) return undefined;
    return this.shooter.blocked(landing.x, landing.z) ? null : { x: landing.x, z: landing.z };
  }

  // Battle royale

  startRoyale(settings) {
    const shooter = this.shooter;
    this.save();
    this.hide({ city: false, traffic: true });
    shooter.startMatch(settings, this.shared?.seed);
    this.seatPlayers(shooter.match.entrants);
    const center = this.dropCenter;
    // Everybody drops at once, so nobody waits for a place
    shooter.match.rules = { ...shooter.match.rules, cap: shooter.match.entrants.length };
    shooter.match.center = { ...center };
    shooter.holdReinforce = true;
    // A follower's bots are the host's, and come with its word
    const own = shooter.net?.follower ? [] : shooter.match.entrants.filter((e) => !e.isPlayer);
    const bots = own.map((e) => ({
      entrant: e, diver: createDiver(center), jumpAt: DROP.earliest + Math.random() * (DROP.seconds - DROP.earliest),
      to: { x: center.x + (Math.random() - 0.5) * 360, z: center.z + (Math.random() - 0.5) * 360 }
    }));
    this.royale = { t: 0, tick: 0, diver: createDiver(center), bots, zone: zoneAt(0), jumpHeld: true, landing: null };
    this.buildDrop(shooter.match.entrants.length);
    this.hidePerson();
    this.movePerson(this.royale.diver, Math.PI / 2);
  }

  buildDrop(count) {
    const root = this.root = new THREE.Group();
    root.name = 'MatchDrop';
    const bus = this.bus = new THREE.Group();
    const part = (w, h, d, color, x, y, z) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), paint(color));
      mesh.position.set(x, y, z);
      bus.add(mesh);
    };
    part(12, 3, 3.4, 0xf2b416, 0, 0, 0);
    part(10.6, 1, 3.5, 0x24384a, -0.4, 0.5, 0);
    for (const x of [-4, 4]) for (const z of [-1.8, 1.8]) part(1.4, 1.4, 0.5, 0x17181b, x, -1.6, z);
    const balloon = new THREE.Mesh(new THREE.SphereGeometry(4, 12, 8), paint(0xd8452f));
    balloon.position.y = 7;
    bus.add(balloon);
    const pool = (geometry, color) => {
      const mesh = new THREE.InstancedMesh(geometry, paint(color, { side: THREE.DoubleSide }), count);
      mesh.frustumCulled = false;
      mesh.count = 0;
      root.add(mesh);
      return mesh;
    };
    this.chutes = pool(new THREE.SphereGeometry(1.8, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2.4).translate(0, 2, 0), 0x2f8fd8);
    this.bodies = pool(new THREE.CapsuleGeometry(0.28, 1, 3, 8).translate(0, 0.8, 0), 0x2b2f36);
    // The wall of the safe circle: one open cylinder, scaled as it closes
    this.ring = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 64, 1, true),
      new THREE.MeshBasicNodeMaterial({ color: 0x8a5cff, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false }));
    this.ring.position.set(this.dropCenter.x, 40, this.dropCenter.z);
    root.add(bus, this.ring);
    this.scene.add(root);
  }

  hidePerson() {
    const person = this.controller.entities.person;
    person.crowd?.begin();
    person.crowd?.end();
    if (person.mesh) person.mesh.visible = false;
  }

  movePerson(at, heading) {
    const person = this.controller.entities.person;
    person.position.set(at.x, at.y, at.z);
    person.heading = heading;
    person.mesh?.position.copy(person.position);
    person.mesh?.updateMatrixWorld(true);
  }

  /** What is under somebody in the air at (x, y, z): the street, or a roof. */
  ground(x, z, y) {
    const controller = this.controller;
    let top = controller.world.groundHeight(x, z);
    for (const c of controller.solidsAt(x, z)) {
      if (c.maxY > top && c.maxY <= y + 2 && controller.standsOver(c, x, z, 0.2)) top = c.maxY;
    }
    return top;
  }

  /** What the held keys say, in place of the controller's own update: steering by the view. */
  steering() {
    const keys = this.controller.keys;
    const jump = Boolean(keys.up) && !this.royale.jumpHeld;
    this.royale.jumpHeld = Boolean(keys.up);
    this.cameraSystem.camera.getWorldDirection(_look);
    const length = Math.hypot(_look.x, _look.z) || 1;
    const fx = _look.x / length, fz = _look.z / length;
    const ahead = (Number(keys.forward) || 0) - (Number(keys.backward) || 0);
    const right = (Number(keys.right) || 0) - (Number(keys.left) || 0);
    const x = fx * ahead - fz * right, z = fz * ahead + fx * right;
    const size = Math.max(1, Math.hypot(x, z));
    return { jump, x: x / size, z: z / size };
  }

  land(diver) {
    const controller = this.controller;
    const person = controller.entities.person;
    if (person.mesh) person.mesh.visible = true;
    person.verticalVel = 0;
    controller.pushOut(person.position, 0.48);
    person.rig?.reset(person.position.x, person.position.z, person.heading, () => diver.y, controller);
  }

  updateRoyale(dt) {
    const royale = this.royale;
    const shooter = this.shooter;
    const center = this.dropCenter;
    royale.t += dt;
    royale.zone = zoneAt(royale.t);
    const ground = (x, z, y) => this.ground(x, z, y);
    const bus = busAt(center, royale.t);
    this.bus.position.set(bus.x, bus.y + 2.5, bus.z);
    this.bus.visible = !bus.done;
    this.ring.scale.set(royale.zone.r, 80, royale.zone.r);

    let drawn = 0;
    const draw = (diver) => {
      _dummy.position.set(diver.x, diver.y, diver.z);
      _dummy.scale.setScalar(1);
      _dummy.updateMatrix();
      this.bodies.setMatrixAt(drawn, _dummy.matrix);
      _dummy.scale.setScalar(diver.phase === 'glide' ? 1 : 0);
      _dummy.updateMatrix();
      this.chutes.setMatrixAt(drawn++, _dummy.matrix);
    };

    if (this.dropping) {
      const input = this.steering();
      stepDiver(royale.diver, dt, royale.t, center, input, ground);
      this.movePerson(royale.diver, Math.atan2(_look.x, _look.z));
      if (royale.diver.phase === 'landed') this.land(royale.diver);
      else if (royale.diver.phase !== 'bus') draw(royale.diver);
    }
    for (let i = royale.bots.length - 1; i >= 0; i--) {
      const bot = royale.bots[i];
      const { diver } = bot;
      // A player who joined late took this one's place
      if (bot.entrant.human) {
        royale.bots.splice(i, 1);
        continue;
      }
      const dx = bot.to.x - diver.x, dz = bot.to.z - diver.z;
      const far = Math.hypot(dx, dz);
      const jump = diver.phase === 'bus' && royale.t >= bot.jumpAt;
      stepDiver(diver, dt, royale.t, center, { jump, x: far > 2 ? dx / far : 0, z: far > 2 ? dz / far : 0 }, ground);
      if (diver.phase !== 'landed') {
        if (diver.phase !== 'bus') draw(diver);
        continue;
      }
      royale.landing = diver;
      if (shooter.spawnCrew(shooter.player, { team: bot.entrant.team, entrant: bot.entrant.id })) {
        bot.entrant.state = 'active';
        royale.bots.splice(i, 1);
      } else {
        // Nowhere to stand there: up again and on towards the middle
        diver.phase = 'glide';
        diver.y += 3;
        bot.to = { x: center.x + (Math.random() - 0.5) * 60, z: center.z + (Math.random() - 0.5) * 60 };
      }
      royale.landing = null;
    }
    this.bodies.count = this.chutes.count = drawn;
    this.bodies.instanceMatrix.needsUpdate = this.chutes.instanceMatrix.needsUpdate = true;
    this.root.updateMatrixWorld(true);

    // Once a second the circle takes health from whoever on the ground is outside it
    royale.tick += dt;
    if (royale.tick < 1) return;
    royale.tick = 0;
    const outside = (p) => Math.hypot(p.x - center.x, p.z - center.z) > royale.zone.r;
    if (!this.dropping && outside(shooter.player)) shooter.hurtPlayer(ZONE_DAMAGE);
    if (shooter.net?.follower) return;
    for (const m of [...shooter.crew]) if (m.alive && outside(m)) shooter.damageCrew(m, ZONE_DAMAGE);
  }

  // Both

  /** Once a frame, after the shooter's own update. */
  update(dt) {
    const shooter = this.shooter;
    if (this.royale) {
      this.updateRoyale(dt);
      return;
    }
    const arena = this.arena;
    if (!arena || arena.result || shooter.net?.follower) return;
    const where = (id) => {
      if (id === 0) return shooter.deadUntil ? null : shooter.player;
      const human = arena.entrants[id]?.human;
      if (human) return shooter.net?.foes().find((p) => p.id === human) ?? null;
      return shooter.crew.find((m) => m.alive && m.entrant === id) ?? null;
    };
    const wasOut = arena.entrants[0].state !== 'active';
    if (arenaTick(arena, dt, where)) {
      shooter.respawn();
      shooter.deadUntil = 0;
      shooter.nextSpawnAt = shooter.time + 1;
      this.spawnPlayer();
      shooter.say(t('shooter.round', { round: arena.round }), 2);
    } else if (wasOut && arena.entrants[0].state === 'active') {
      shooter.revive();
      this.spawnPlayer();
      if (arena.game === 'gun') this.arm(0);
    }
    this.drawObjectives();
    if (arena.result) shooter.decide(arena.result);
  }

  /** The score line of an arena, the circle's or the drop's line in a royale, else null. */
  hudText() {
    const arena = this.arena;
    if (arena) {
      const line = t(arena.rules.teams ? 'shooter.score.teams' : 'shooter.score.solo', {
        you: Math.floor(arena.score[0]), them: Math.floor(Math.max(...arena.score.slice(1))), target: arena.rules.target
      });
      const round = arena.game === 'elim' ? ` · ${t('shooter.round', { round: arena.round })}` : '';
      return `${t(`lobby.games.${arena.game}`)} · ${line}${round} · ${clock(arena.left)}`;
    }
    const royale = this.royale;
    if (!royale) return null;
    if (this.dropping) return t(`shooter.drop.${royale.diver.phase}`);
    const { zone } = royale;
    return zone.in ? t(zone.closing ? 'shooter.zoneClosing' : 'shooter.zoneNext', { time: clock(zone.in) }) : t('shooter.zoneLast');
  }
}
