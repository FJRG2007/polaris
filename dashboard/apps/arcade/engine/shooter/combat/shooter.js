import { t } from '../i18n.js';
import * as THREE from 'three/webgpu';
import { lineOfSight, resolveDropping, resolveShot } from './hit-resolution.js';
import { botAccuracy, damageAt, isCritical } from './ballistics.js';
import { applyDamage, createVitals, regenerate } from './vitals.js';
import { addDamageNumber, createDamageNumbers, liveDamageNumbers } from './damage-numbers.js';
import { CombatHud } from '../ui/combat-hud.js';
import { hudState } from '../ui/hud-state.js';
import { screenPoint } from '../ui/screen-point.js';
import { crouchProfile } from '../player/player-rules.js';
import { currentSpread, isReloading, pullTrigger, recoverRecoil, startReload } from './weapons.js';
import {
  AI, TEMPERAMENTS, createCrewMember, createWanted, damageMember, findCover, pickTarget, pickTemperament, stars, think
} from './combat-ai.js';
import { DIFFICULTIES, createMatch, eliminate, enter, isFriend, nextEntrant, playersAlive, teamsAlive } from '../modes/match.js';
import { findSpawnPoint } from './spawning.js';
import { RARITIES, ammoOf } from './loot.js';
import { ColliderGrid } from '../world/collider-grid.js';
import { BODY_RADIUS, separate } from '../characters/separation.js';
import { withinBox } from '../world/solids.js';
import { LootField } from '../world/loot-field.js';
import { WEAPON_POINTS, createWeaponModel } from './weapon-models.js';
import { ShotEffects, surfaceNormal, surfaceStyle } from './shot-effects.js';
import { CombatFeedback } from './combat-feedback.js';
import { MELEE, knockPose, meleeTarget } from './melee.js';
import { WeaponAudio } from '../audio/weapon-audio.js';
import { HITBOX, ramHit } from '../vehicles/ramming.js';
import { VEHICLE_HEALTH, burn, conditionOf, hurtVehicle, stageOf } from '../vehicles/damage.js';
import { createDamageFx } from '../vehicles/damage-fx.js';
import { createKillFeed, feedText } from '../ui/kill-feed.js';
import { createLootCard, lootLines } from '../ui/loot-card.js';
import * as bag from './inventory.js';
import { HELI_BOT, policeMethods } from './shooter-police.js';
import { cabinMethods } from './shooter-cabin.js';
import { Explosions, shakeAt } from '../vehicles/explosion.js';
import { HEALTH } from './balance.js';
import { CIVILIAN_HEALTH } from './civilians.js';
import { occupantPlan } from '../vehicles/occupants.js';
import { PersonCrowd, PersonRig } from '../characters/pedestrians.js';

// js/shooter.js
// The GTA-style shooter on top of the city: on foot (and from the driver's seat) the player aims with the right
// mouse button or the left trigger (the camera moves over the shoulder and narrows), fires with the left button or
// the right trigger, reloads with R and switches weapon with the wheel or G. Shots are hitscan from the crosshair
// (weapons.js), stop at the first building (hit-resolution.js) and hurt crews by body part. Crews patrol, hear and
// see, fight, take cover and search (combat-ai.js); the wanted level brings more of them. Gunshots are synthesized and
// placed with WebAudio (audio/weapon-audio.js), so nothing is downloaded. Every shot, yours, a crew's or one fed in
// from elsewhere (`remoteShot`), goes through `emitShot` and `emitRound`, so they look and sound alike.
// The weapons are models (weapon-models.js): in the hand in third person, on the screen in first person. Flashes,
// tracers, sparks and bullet holes are pooled (shot-effects.js).

import { bindings, canonical, keyLabel, nextState } from '../input/keybindings.js';
const EYE = 1.6;
const NEAR_RADIUS = 160;
const SENSE_INTERVAL = 0.2;

const _screen = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _start = new THREE.Vector3();
const _end = new THREE.Vector3();
const _muzzle = new THREE.Vector3();
const _normal = new THREE.Vector3();
const _facing = new THREE.Quaternion();
const _street = new THREE.Vector3(0, 1, 0);
const _side = new THREE.Vector3();
const _port = new THREE.Vector3();
const _aim = new THREE.Vector3();
const _tip = new THREE.Vector3();
const _turn = new THREE.Quaternion();
const _barrel = new THREE.Vector3(0, 0, 1);
const _head = { x: 0, y: 0, z: 0 };
const NO_TARGETS = [];

const isPoint = (p) => Number.isFinite(p?.x) && Number.isFinite(p?.y) && Number.isFinite(p?.z);

// The first-person weapon is drawn this much smaller and nearer: it looks the same size and never reaches a wall
const VIEW_SCALE = 0.4;
const SWITCH_SECONDS = 0.25;
// Metres from which a thing on the ground can be picked up
const PICK_REACH = 2;

function crewMaterial(color, emissive = 0x000000) {
  return new THREE.MeshStandardNodeMaterial({ color, roughness: 0.7, metalness: 0.05, emissive });
}

// Enough for a match's hostiles, the player's team and the bodies still lying about
const MAX_CREW_DRAWN = 32;
// A match is fought within this many metres of where it started; the circle bots wander closes in on its middle
const ARENA_RADIUS = 220;
const ARENA_CLOSE_SECONDS = 240;
// Share of a weapon's damage a bot deals: to the player, and to another bot (higher, so fights between them end)
// Seconds a hit still counts as help
const ASSIST_SECONDS = 10;
const BOT_DAMAGE = 0.3;
const BOT_ON_BOT_DAMAGE = 0.45;
// The prone pose of the dive (pedestrians.js) is how somebody taken down lies
const DOWN_POSE_SECONDS = 0.9;
// Metres from the lens within which a crew's marker stops growing on screen
const MARKER_FULL_AT = 9;
const crewGround = (shooter, x, z) => shooter.groundAt(x, z);

class Shooter {
  /**
   * @param {object} deps
   * @param {THREE.Scene} deps.scene
   * @param {object} deps.cameraSystem       cameras.js (camera, isPersonView())
   * @param {object} deps.controllerManager  controllers.js (getActiveEntity(), activeMode)
   * @param {object[]} deps.colliders        the city's axis-aligned colliders
   * @param {HTMLElement} deps.canvas
   * @param {{ value: number }} deps.damage  post-processing's damage uniform
   * @param {() => boolean} deps.soundOn     whether the game's sound is on
   * @param {string} [deps.quality]          the graphics level, which caps the effects
   * @param {() => number} [deps.volume]     the game's volume, 0..1
   */
  constructor({ scene, cameraSystem, controllerManager, colliders, canvas, damage, soundOn, theme, mode, quality = 'high', volume }) {
    this.theme = theme;
    this.mode = mode;
    this.weapons = theme.weapons;
    this.order = theme.order;
    this.scene = scene;
    this.cameraSystem = cameraSystem;
    this.controllerManager = controllerManager;
    this.colliders = colliders;
    this.near = [];
    this.nearRefreshAt = 0;
    this.damage = damage;
    this.sfx = new WeaponAudio({ soundOn, volume, tones: theme.gunTones, colliders: () => this.near });
    this.player = { x: 0, y: 0, z: 0 };
    this.root = new THREE.Group();
    this.root.name = 'Shooter';
    scene.add(this.root);

    // The number keys' order, which the inventory can rearrange
    this.slots = [...this.order];
    this.resetLoadout();
    this.vitals = createVitals(theme.vitals);
    this.damageNumbers = createDamageNumbers();
    this.hurt = 0;
    this.deadUntil = 0;
    this.wanted = createWanted();
    this.crew = [];
    this.nextCrewId = 1;
    this.initPolice();
    // The open city waits before anybody comes
    this.nextSpawnAt = 20;
    // Fists: the weapon put away, and the run of punches being thrown
    this.punchedAt = -Infinity;
    this.combo = 0;
    this.civilians = null; // the passers-by: { targets, hurt, punch, bodies, shove } (pedestrian-system.js)
    this.others = null; // () => the other players on foot, as { x, z }
    this.match = null;
    this.matchEndsAt = 0;
    this.director = null; // modes/director.js: arenas and the battle royale
    this.holdReinforce = false; // a royale's bots come in as they land
    this.weaponLock = false; // a gun game hands out the weapon
    this.onMatchEnd = null; // (result) => void, once a match is decided
    this.grid = null;
    this.senseTimer = 0;
    this.heardShotAt = null;
    this.pickups = [];
    this.time = 0;
    // What a passer-by hitting back goes for
    this.brawlTarget = { x: 0, z: 0, blocked: (x, z) => this.blocked(x, z) };
    this.input = { fire: false, aim: false, padFire: false, padAim: false, touchFire: false, touchAim: false };
    this.pad = null; // () => the pad in use, the paired phone's included (main.js)
    this.padWas = { reload: false, weapon: false, cell: false };
    // Called for each of the player's rounds as { weapon, from, to }, for a game to send to its room
    this.onShot = null;

    this.materials = {
      marker: new THREE.MeshBasicNodeMaterial({ color: 0xff4438 }),
      ally: new THREE.MeshBasicNodeMaterial({ color: 0x38d9ff }),
      // The second of the open city's gangs, which fights the first as much as the player
      rival: new THREE.MeshBasicNodeMaterial({ color: 0xffa02e }),
      ammo: crewMaterial(0x39424c, 0x101418),
      pickup: crewMaterial(0x203040, 0x2aa8ff),
      // Added onto the street, so it glows at any hour
      glow: new THREE.MeshBasicNodeMaterial({ color: 0x3fb8ff, transparent: true, opacity: 0.4, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })
    };
    this.geometry = {
      // Over a crew member's head, so they are told apart from the crowd at a distance
      marker: new THREE.ConeGeometry(0.08, 0.15, 4).rotateX(Math.PI),
      pickup: new THREE.CylinderGeometry(0.4, 0.4, 0.03, 16),
      ammo: new THREE.BoxGeometry(0.28, 0.18, 0.2),
      glow: new THREE.CylinderGeometry(0.5, 0.45, 0.16, 24, 1, true)
    };

    // In the player's right hand, seen from behind, and on the screen in first person: one model per weapon each
    this.playerGun = new THREE.Group();
    this.viewRoot = new THREE.Group();
    this.viewRoot.scale.setScalar(VIEW_SCALE);
    this.viewGun = new THREE.Group();
    this.viewRoot.add(this.viewGun);
    this.handModels = {};
    this.viewModels = {};
    for (const id of this.order) {
      this.handModels[id] = createWeaponModel(this.weapons[id].model);
      this.viewModels[id] = createWeaponModel(this.weapons[id].model);
      this.viewModels[id].rotation.y = Math.PI;
      for (const mesh of this.viewModels[id].children) mesh.frustumCulled = false;
      this.playerGun.add(this.handModels[id]);
      this.viewGun.add(this.viewModels[id]);
    }
    this.viewRoot.visible = false;
    this.root.add(this.playerGun, this.viewRoot);
    this.effects = new ShotEffects(this.root, quality);
    this.initCabin();
    this.wreckBody = null; // () => a burnt car's mesh, from the game
    this.explosions = new Explosions(this.root, quality, {
      groundAt: (x, z) => this.groundAt(x, z),
      body: () => this.wreckBody?.() ?? null
    });
    // The crews are people, drawn and animated like the rest of the city's
    this.crewCrowd = new PersonCrowd(MAX_CREW_DRAWN, { farDistance: 40, outline: true });
    this.root.add(...this.crewCrowd.meshes);
    // Animation: the kick of the last shot, the walk's phase, the sway behind a turning view, the draw of a weapon
    this.anim = { kick: 0, punch: 0, bob: 0, stride: 0, swayX: 0, swayY: 0, aim: 0, raise: 0, switchAt: -1, shown: null, yaw: 0, pitch: 0 };
    this.raisedUntil = 0; // the weapon stays up a moment after the last shot
    this.reloadSoundFor = 0;

    // Chests, ammo boxes and the supply drop, in a game whose theme asks for them
    this.loot = theme.loot ? new LootField({
      root: this.root, weapons: this.weapons, blocked: (x, z) => this.blocked(x, z), ground: (x, z) => this.groundAt(x, z)
    }) : null;
    // What the interact key finds here (vehicles/interaction.js)
    // What the interact key finds: a chest to open, or a thing on the ground to pick up
    controllerManager.loot = { find: () => this.lootAt(), open: (found) => (found.type === 'item' ? this.pickUp(found.pickup) : this.openLoot(found)) };

    this.buildHud();
    this.feedback = new CombatFeedback(this.hudRoot, this.hud.hit);
    this.bindInput(canvas);
  }

  // HUD

  buildHud() {
    const hud = document.createElement('div');
    hud.className = 'shooter-hud';
    hud.setAttribute('aria-live', 'polite');
    hud.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:5;font:600 14px/1.2 inherit;'
      + 'text-shadow:0 1px 2px rgba(0,0,0,.8)';
    hud.style.color = this.theme.hud.text;
    hud.innerHTML = `
      <div data-x="cross" style="position:absolute;left:50%;top:50%;width:0;height:0">
        <span style="position:absolute;left:-1.5px;top:-1.5px;width:3px;height:3px;background:#fff;box-shadow:0 0 0 1px rgba(0,0,0,.6);border-radius:2px"></span>
        <span data-x="north" style="position:absolute;left:0;top:0;width:2px;height:6px;background:#fff;box-shadow:0 0 0 1px rgba(0,0,0,.55);border-radius:1px"></span>
        <span data-x="south" style="position:absolute;left:0;top:0;width:2px;height:6px;background:#fff;box-shadow:0 0 0 1px rgba(0,0,0,.55);border-radius:1px"></span>
        <span data-x="west" style="position:absolute;left:0;top:0;width:6px;height:2px;background:#fff;box-shadow:0 0 0 1px rgba(0,0,0,.55);border-radius:1px"></span>
        <span data-x="east" style="position:absolute;left:0;top:0;width:6px;height:2px;background:#fff;box-shadow:0 0 0 1px rgba(0,0,0,.55);border-radius:1px"></span>
      </div>
      <div data-x="hit" style="position:absolute;left:50%;top:50%;width:0;height:0;color:#fff;opacity:0">
        <span style="position:absolute;left:-1px;top:-13px;width:2px;height:7px;background:currentColor;transform-origin:1px 13px;transform:rotate(45deg)"></span>
        <span style="position:absolute;left:-1px;top:-13px;width:2px;height:7px;background:currentColor;transform-origin:1px 13px;transform:rotate(135deg)"></span>
        <span style="position:absolute;left:-1px;top:-13px;width:2px;height:7px;background:currentColor;transform-origin:1px 13px;transform:rotate(225deg)"></span>
        <span style="position:absolute;left:-1px;top:-13px;width:2px;height:7px;background:currentColor;transform-origin:1px 13px;transform:rotate(315deg)"></span>
      </div>
      <div data-x="status" style="position:absolute;inset-inline-start:24px;top:84px;min-width:0;max-width:40vw">
        <div data-x="stars" style="font-size:22px;letter-spacing:2px"></div>
        <div data-x="standing" style="font-size:16px"></div>
      </div>
      <div data-x="board" style="position:absolute;right:24px;top:220px;max-width:30vw;overflow:hidden;white-space:pre;text-align:right;font-size:13px"></div>
      <div data-x="look" style="position:absolute;left:50%;top:58%;transform:translateX(-50%);max-width:90vw;text-align:center;display:none"></div>
      <div data-x="message" style="position:absolute;left:50%;top:38%;transform:translateX(-50%);font-size:40px;letter-spacing:1px;opacity:0;max-width:90vw;text-align:center"></div>
      <div data-x="hint" style="position:absolute;left:50%;transform:translateX(-50%);font-size:13px;opacity:.85;max-width:90vw;text-align:center"></div>`;
    document.body.appendChild(hud);
    this.hud = Object.fromEntries([...hud.querySelectorAll('[data-x]')].map((el) => [el.dataset.x, el]));
    this.hudRoot = hud;
    this.hud.stars.style.color = this.theme.hud.stars;
    this.combatHud = new CombatHud(hud, this.theme.hud);
    this.killFeed = createKillFeed(this.hud.status);
    this.lootCard = createLootCard(hud);
    this.damageFx = createDamageFx(this.scene);
    this.hud.hint.textContent = t('shooter.hint');
    this.hud.look.textContent = t('shooter.lookHint');
    this.hintUntil = 12;
    this.messageUntil = 0;
  }

  say(text, seconds = 2) {
    this.hud.message.textContent = text;
    this.hud.message.style.opacity = '1';
    this.messageUntil = this.time + seconds;
  }

  renderHud(enabled) {
    this.hudRoot.style.display = enabled ? '' : 'none';
    // The game's own panels make room for the bars and the slots
    document.body.classList.toggle('shooter-armed', enabled);
    if (!enabled) return;
    const state = this.inventory[this.current];
    const level = stars(this.wanted);
    this.hud.stars.style.display = this.match ? 'none' : '';
    // Blinking while they search for somebody they have lost sight of
    this.hud.stars.style.opacity = level && this.wanted.sinceSeen > 2 && this.time % 0.8 > 0.4 ? '0.25' : '1';
    this.hud.stars.textContent = '★'.repeat(level) + '☆'.repeat(5 - level);
    this.hud.stars.setAttribute('aria-label', t('shooter.wanted', { level }));
    this.renderStanding();
    this.renderBoard();
    this.combatHud.render(hudState({
      vitals: this.vitals, order: this.slots, inventory: this.inventory, current: this.unarmed ? null : this.current, time: this.time
    }));
    const ridden = this.controllerManager.activeMode;
    const driven = ridden === 'person' ? null : this.controllerManager.entities?.[ridden];
    this.combatHud.renderVehicle(driven ? conditionOf(driven) / VEHICLE_HEALTH : null);
    this.renderDamageNumbers();
    this.hud.cross.style.display = this.unarmed ? 'none' : '';
    this.renderCrosshair(state);
    this.hud.look.style.display = document.body.dataset.input !== 'gamepad' && this.cameraSystem.needsLock?.() ? '' : 'none';
    this.killFeed.update(this.time);
    this.renderLootCard();
    if (this.time > this.messageUntil) this.hud.message.style.opacity = '0';
    if (this.time > this.hintUntil) this.hud.hint.style.opacity = '0';
    // It is about shooting on foot: a driver has the game's own driving keys
    this.hud.hint.style.display = this.controllerManager.activeMode === 'person' ? '' : 'none';
  }

  /** With others: takedowns and times down, per player. */
  renderBoard() {
    const rows = this.net?.rows() ?? [];
    const text = rows.length ? [t('shooter.board'), ...rows.map((r) => `${r.name.slice(0, 18)}  ${r.k}/${r.d}`)].join('\n') : '';
    if (this.hud.board.textContent !== text) this.hud.board.textContent = text;
  }

  /** How many are left in the match, and the team still up. */
  renderStanding() {
    let text = '';
    const mode = this.director?.hudText() ?? null;
    if (this.match?.arena) text = mode ?? '';
    else if (this.match) {
      text = t('shooter.standing', { players: playersAlive(this.match), teams: teamsAlive(this.match) });
      const mates = this.match.entrants.filter((e) => e.team === 0 && !e.isPlayer);
      if (mates.length) text += ` · ${t('shooter.team', { alive: mates.filter((e) => e.state !== 'out').length, total: mates.length })}`;
      if (mode) text += ` · ${mode}`;
    }
    if (this.hud.standing.textContent !== text) this.hud.standing.textContent = text;
  }

  renderDamageNumbers() {
    const camera = this.cameraSystem.camera;
    this.combatHud.renderNumbers(liveDamageNumbers(this.damageNumbers, this.time),
      (n) => screenPoint(n, camera, window.innerWidth, window.innerHeight, _screen));
  }

  /** Damaged vehicles around smoke, burn and blow up, each with its health over it. */
  updateVehicles(dt, player) {
    const controller = this.controllerManager;
    const mode = controller.activeMode;
    const driven = mode === 'person' ? null : controller.entities?.[mode] ?? null;
    const around = this.vehiclesAround();
    if (driven) {
      const { x, y, z } = driven.position;
      around.push({
        x, y, z, ref: driven,
        wreck: () => {
          controller.setMode('person', { follow: true });
          controller.fleet?.respawn(mode);
        }
      });
    }
    const bars = [];
    for (const vehicle of around) {
      const { ref, x, y, z } = vehicle;
      if (!ref || conditionOf(ref) >= VEHICLE_HEALTH) continue;
      // A car somebody is driving: they answer for the damage
      if (ref.driver && ref.edge) this.occupants(ref, conditionOf(ref) <= 0);
      if (burn(ref, dt)) {
        vehicle.wreck?.();
        this.net?.wreck(ref);
        this.explode(x, y, z, vehicle.heading);
        const distance = Math.hypot(player.x - x, player.z - z);
        if (ref === driven || distance < 6) this.hurtPlayer(ref === driven ? 60 : Math.round(60 * (1 - distance / 6)), { x, z }, 'blast');
        for (const target of this.civilians?.targets({ x, z }, 5) ?? []) this.civilians.hurt(target.person, 100, { x, z });
        this.blastCrew(x, z, ref === driven);
        continue;
      }
      const stage = stageOf(ref);
      if (stage !== 'ok') this.damageFx.smoulder(x, y, z, stage);
      if (ref !== driven && Math.hypot(player.x - x, player.z - z) < 30) bars.push({ x, y: y + 2, z, ratio: conditionOf(ref) / VEHICLE_HEALTH });
    }
    this.damageFx.update(dt);
    const camera = this.cameraSystem.camera;
    this.combatHud.renderVehicleBars(bars, (n) => screenPoint(n, camera, window.innerWidth, window.innerHeight, _screen));
  }

  /** A car blowing up here: the sight, the sound and the shake. */
  explode(x, y, z, heading = 0, { car = true } = {}) {
    if (!this.explosions.blast(x, y, z, heading, { car })) return;
    const distance = Math.hypot(this.player.x - x, this.player.z - z);
    this.explosions.shake = Math.max(this.explosions.shake, shakeAt(distance));
    this.sfx.boom({ x, y: y + 1, z });
  }

  /** Burns, smoke and thrown pieces; shells are cleared away out of sight, and the view shakes. */
  updateExplosions(dt) {
    this.explosions.update(dt, (wreck) => this.inView(wreck));
    const shake = this.explosions.shake;
    if (shake <= 0) return;
    const camera = this.cameraSystem.camera;
    camera.position.x += (Math.random() - 0.5) * shake * 0.5;
    camera.position.y += (Math.random() - 0.5) * shake * 0.35;
    camera.updateMatrixWorld();
  }

  /** The people in a car of the traffic answer for being shot or rammed, once, and once more if it blows up. */
  occupants(car, wrecked) {
    if (car.reacted === 'wrecked' || (car.reacted && !wrecked)) return;
    const police = Boolean(car.isPolice);
    // Whoever already got out is not in it when it blows up
    if (wrecked && car.reacted === 'left') {
      car.reacted = 'wrecked';
      return;
    }
    const at = { x: car.x, z: car.z, heading: car.yaw };
    // A session's host decides what they do, so everybody sees the same
    if (this.net?.follower) {
      car.reacted = wrecked ? 'wrecked' : 'left';
      if (police && !wrecked) this.traffic?.halt(car);
      this.net.react({ ...at, k: this.traffic?.indexOf?.(car) ?? -1, police, wrecked });
      return;
    }
    const plan = occupantPlan({ police, wrecked, roll: Math.random() });
    car.reacted = wrecked ? 'wrecked' : plan.action === 'drive' ? 'drove' : 'left';
    if (plan.action === 'drive') this.traffic?.flee(car);
    else if (!wrecked) this.traffic?.halt(car);
    if (plan.action === 'run') this.ejectDriver(at);
    else if (plan.action === 'fight' && !police) this.angryDriver(at);
    this.heat(plan.wanted);
    if (plan.officers) this.officers(at, wrecked);
    else if (wrecked) {
      // The blast throws the driver out
      const driver = this.civilians?.eject?.(at, at);
      if (driver) this.civilians.hurt(driver, CIVILIAN_HEALTH, at);
    }
  }

  /** The driver of the car at `at` gets out and runs: one of the crowd, so they can be hurt like anybody. */
  ejectDriver(at, from = this.player) {
    if (this.net?.follower) {
      this.net.eject(at);
      return true;
    }
    return Boolean(this.civilians?.eject?.(at, from));
  }

  /** The police of a car, out on both sides of it: fighting, or lying where the blast left them. */
  officers(at, down) {
    // Bounded: a street full of wrecks does not fill it with police
    if (this.match || this.crew.length >= 24) return;
    const [first] = this.theme.crewWeapons;
    for (const side of [-1, 1]) {
      let x = at.x + Math.cos(at.heading) * 1.7 * side, z = at.z - Math.sin(at.heading) * 1.7 * side;
      if (this.blocked(x, z)) [x, z] = [at.x, at.z];
      const member = this.makeMember(this.nextCrewId, x, z, 1, null, 'steady', first, HEALTH.police);
      member.state = 'engage';
      member.target = { x: this.player.x, z: this.player.z };
      member.nextShotAt = this.time + 1.5;
      member.police = true;
      if (down) this.fall(member);
    }
  }

  fall(member) {
    member.alive = false;
    member.downAt = this.time;
    member.removeAt = this.time + 8;
    member.gun.visible = member.marker.visible = false;
  }


  // The kill feed

  /** This player's name in a line: their id in a session, 'me' alone. */
  get feedId() {
    return this.net?.me ?? 'me';
  }

  feedName(who) {
    if (who === this.feedId) return t('shooter.feed.you');
    return who === 'police' || who === 'gunman' ? t(`shooter.feed.${who}`) : this.net?.name(who) ?? '?';
  }

  showKill(line) {
    const mine = [line.k, line.v, ...(line.a ?? [])].includes(this.feedId);
    this.killFeed?.push(feedText(line, (who) => this.feedName(who)), mine, this.time);
  }

  /** Remembers who hurt a bot, for the line and the assists when it goes down. */
  mark(member, who, w) {
    member.hits ??= new Map();
    member.hits.set(who, this.time);
    member.last = { who, w };
  }

  /** Whoever else hurt somebody lately: `hits` is who -> when. */
  assists(hits, killer) {
    return [...(hits ?? [])].filter(([who, at]) => who !== killer && this.time - at < ASSIST_SECONDS && who !== 'gunman' && who !== 'police')
      .map(([who]) => who).slice(0, 8);
  }

  /** A bot went down: said by whoever simulates it, to everybody. In the open city only a player's doing is news. */
  reportKill(member) {
    const killer = member.last?.who ?? null;
    if (!this.match && (!killer || killer === 'gunman' || killer === 'police')) return;
    const line = {
      k: killer, v: member.police ? 'police' : 'gunman', w: member.last?.w ?? 'zone',
      a: this.assists(member.hits, killer), out: Boolean(this.match && !this.match.arena?.rules.respawn)
    };
    this.showKill(line);
    this.net?.feed(line);
  }

  /** This player went down to `source`: everybody is told who did it and who helped. */
  reportDown(source, cause) {
    const role = source?.rig ? (source.police ? 'police' : 'gunman') : null;
    const k = source?.pid ?? role;
    const line = {
      k, v: this.feedId, w: source?.w ?? (role ? source.weapon : cause ?? null), a: this.assists(this.damagers, k),
      out: Boolean(this.match && !this.match.arena?.rules.respawn)
    };
    this.damagers?.clear();
    this.showKill(line);
    this.net?.down(source, { w: line.w, a: line.a, npc: role, out: line.out });
  }

  /** A vehicle blowing up beside gunmen: the nearer, the worse. Teammates are spared. */
  blastCrew(x, z, byPlayer) {
    for (const m of [...this.crew]) {
      const distance = Math.hypot(m.x - x, m.z - z);
      if (!m.alive || distance >= 7 || (this.match && isFriend(m.team, 0))) continue;
      m.rig.hit(Math.atan2(m.x - x, m.z - z));
      if (byPlayer) this.mark(m, this.feedId, 'blast');
      const amount = Math.round(150 * (1 - distance / 7));
      // A follower's gunmen are the host's to hurt
      if (!this.net?.follower) this.damageCrew(m, amount, byPlayer);
      else if (byPlayer) this.net.botHit(m, amount, 'blast');
    }
  }

  damageCrew(member, amount, byPlayer = false, killer) {
    if (damageMember(member, amount)) this.takedown(member, byPlayer, killer);
  }

  /** The player's health, the shield not counted. */
  get health() {
    return this.vitals.health;
  }

  set health(value) {
    this.vitals.health = value;
  }

  /** How far down a crouch brings the player's eyes, and the share of the crews' hits still landing. */
  stance() {
    const onFoot = this.controllerManager.activeMode === 'person';
    return crouchProfile(onFoot ? this.controllerManager.entities?.person?.crouch : 0, EYE);
  }

  /** The four lines sit at the edge of the cone the next shot can leave within. */
  renderCrosshair(state) {
    const moving = Math.abs(this.controllerManager.getActiveEntity().speed ?? 0) > 0.5;
    const spread = currentSpread(state, { aiming: this.isAiming(), moving });
    const half = Math.tan((this.cameraSystem.camera.fov * Math.PI) / 360);
    const gap = Math.round(3 + (Math.tan(spread) / half) * (window.innerHeight / 2) + this.anim.kick * 10);
    this.hud.north.style.transform = `translate(-1px,${-gap - 6}px)`;
    this.hud.south.style.transform = `translate(-1px,${gap}px)`;
    this.hud.west.style.transform = `translate(${-gap - 6}px,-1px)`;
    this.hud.east.style.transform = `translate(${gap}px,-1px)`;
  }

  // Input

  bindInput(canvas) {
    // Mouse events, not pointer events: a second button pressed while one is held (fire while aiming) raises no
    // second pointerdown, only a mousedown
    canvas.addEventListener('mousedown', (e) => {
      const code = canonical(`Mouse${e.button}`);
      // An unlocked click on the city takes the mouse and fires nothing (cameras.js). Where the lock is refused, it fires
      if (code === 'Mouse0' && document.pointerLockElement !== canvas && !this.input.aim && !this.cameraSystem.lockRefused) return;
      this.press(code, true);
    });
    window.addEventListener('mouseup', (e) => this.press(canonical(`Mouse${e.button}`), false));
    window.addEventListener('blur', () => {
      this.input.fire = false;
      this.input.aim = false;
    });
    canvas.addEventListener('wheel', (e) => {
      if (this.enabled()) this.cycle(e.deltaY > 0 ? 1 : -1);
    }, { passive: true });
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.repeat) return;
      const code = canonical(e.code);
      if (!code) return;
      // Crouched with Ctrl, a weapon key is still the game's and not the browser's (Ctrl+R reloads the page)
      if (e.ctrlKey && this.enabled() && /^(KeyR|KeyG|KeyQ|Digit[1-5])$/.test(code)) e.preventDefault();
      this.press(code, true);
    });
    window.addEventListener('keyup', (e) => {
      const code = canonical(e.code);
      if (code === 'Mouse0' || code === 'Mouse2') this.press(code, false);
    });
  }

  /** A weapon action by its default code, from whichever key or button it is bound to. */
  press(code, down) {
    // Inside the gesture, where iOS lets sound start
    if (down && this.enabled()) this.sfx.ready();
    if (code === 'Mouse0') this.input.fire = down && this.enabled();
    else if (code === 'Mouse2') this.input.aim = nextState(bindings.modes.aim, this.input.aim, down);
    else if (!down || !this.enabled()) return;
    else if (code === 'KeyR') this.reload();
    else if (code === 'KeyG') this.cycle(1);
    else if (code === 'KeyQ') this.useCell();
    else if (/^Digit[1-5]$/.test(code)) this.equip(this.slots[Number(code.slice(5)) - 1]);
  }

  readPad() {
    const pad = this.pad?.();
    // Triggers drive the car, so the pad fires on foot only
    const onFoot = this.controllerManager.activeMode === 'person';
    const value = (i) => (onFoot ? (pad?.buttons[i]?.value ?? 0) : 0);
    this.input.padAim = value(6) > 0.4;
    this.input.padFire = value(7) > 0.4;
    // X reloads and the d-pad's sides change weapon, once a press
    const reload = value(2) > 0.5;
    const step = value(15) > 0.5 ? 1 : value(14) > 0.5 ? -1 : 0;
    if (reload && !this.padWas.reload) this.reload();
    if (step && !this.padWas.weapon) this.cycle(step);
    // Down on the d-pad uses a shield cell
    const cell = value(13) > 0.5;
    if (cell && !this.padWas.cell) this.useCell();
    this.padWas = { reload, weapon: Boolean(step), cell };
  }

  /** A shooting button on the screen pressed or let go (touch-controls.js). */
  touch(action, down) {
    if (down && this.enabled()) this.sfx.ready();
    if (action === 'fire') this.input.touchFire = down;
    else if (action === 'aim') this.input.touchAim = down;
    else if (down && this.enabled()) {
      if (action === 'reload') this.reload();
      else if (action === 'weapon') this.cycle(1);
    }
  }

  reload() {
    if (!this.unarmed) startReload(this.inventory[this.current], this.time);
  }

  /** The next of what is carried, bare fists among them. */
  cycle(step) {
    const slots = [...this.slots.filter((id) => this.inventory[id]), null];
    const held = slots.indexOf(this.unarmed ? null : this.current);
    const next = slots[(held + step + slots.length) % slots.length];
    if (next) this.equip(next);
    else this.holster();
  }

  /** Takes a carried weapon in hand, or puts away the one already there; a reload left half done is given up. */
  equip(id) {
    if (this.weaponLock || !this.inventory[id]) return;
    if (id === this.current && !this.unarmed) {
      this.holster();
      return;
    }
    this.inventory[this.current].reloadingUntil = 0;
    this.current = id;
    this.unarmed = false;
    this.anim.shown = null;
  }

  holster() {
    if (this.weaponLock) return;
    this.inventory[this.current].reloadingUntil = 0;
    this.unarmed = true;
  }

  enabled() {
    const mode = this.controllerManager.activeMode;
    return !this.director?.dropping && (mode === 'person' || mode === 'car' || Boolean(this.controllerManager.riding)) && this.cameraSystem.getActivePreset?.().category !== 'scenic';
  }

  isAiming() {
    return !this.unarmed && (this.input.aim || this.input.padAim || this.input.touchAim);
  }

  /** What the people about have to be afraid of: the player's weapon raised or just fired, or null. */
  threat() {
    const shot = this.time - (this.firedAt ?? -Infinity) < 1;
    const aiming = this.controllerManager.activeMode === 'person' && Boolean(this.isAiming());
    if (!(shot || aiming) || this.deadUntil > this.time) return null;
    const forward = this.viewForward();
    const length = Math.hypot(forward.x, forward.z) || 1;
    return { x: this.player.x, z: this.player.z, fx: forward.x / length, fz: forward.z / length, aiming, shot };
  }

  /** Somebody taking fright: their own voice screams, and one right after another only gasps. */
  scream(at) {
    const voiceType = (at.female ? 2 : 0) + (Math.abs(Math.floor((at.seed ?? 0) * 7)) % 2);
    const crowded = this.time - (this.screamedAt ?? -Infinity) < 0.7;
    if (!crowded) this.screamedAt = this.time;
    this.sfx.at(crowded ? `gasp${at.female ? 1 : 0}` : `scream${voiceType}`, at, 0.55);
  }

  /** The player's car or bike running into a gunman: thrown, hurt by how fast it came, and down if that was enough. */
  ram(m) {
    const mode = this.controllerManager.activeMode;
    if ((mode !== 'car' && mode !== 'cyclist') || this.time < (m.rammedUntil ?? 0) || (this.match && isFriend(m.team, 0))) return;
    const hit = ramHit(this.ridden(), m, HITBOX[mode]);
    if (!hit) return;
    m.rammedUntil = this.time + 1;
    const grid = this.colliderGrid();
    const x = m.x + hit.vx * 0.25, z = m.z + hit.vz * 0.25;
    if (!grid.blocked(x, z)) {
      m.x = x;
      m.z = z;
    }
    m.rig.hit(Math.atan2(hit.vx, hit.vz));
    this.mark(m, this.feedId, 'vehicle');
    if (this.net?.follower) this.net.botHit(m, hit.speed * 9, 'vehicle');
    else if (damageMember(m, hit.speed * 9)) this.takedown(m);
  }

  /** This player's vehicle as it is and where it was a frame ago. */
  ridden() {
    const body = this.controllerManager.getActiveEntity();
    return {
      x: body.position.x, z: body.position.z, heading: body.heading, speed: body.speed,
      px: this.rodeFrom?.x, pz: this.rodeFrom?.z
    };
  }

  /**
   * The other players this one drives into. Judged here, by whoever has the wheel, from where their own vehicle went;
   * the one struck has the last word on whether they were there (shared-world.js).
   */
  ramPlayers() {
    const mode = this.controllerManager.activeMode;
    if (!this.net || this.deadUntil > this.time || this.controllerManager.riding || (mode !== 'car' && mode !== 'cyclist')) return;
    const vehicle = this.ridden();
    this.rammedPlayers ??= new Map();
    for (const foe of this.net.foes()) {
      if (foe.mode !== 'person' || foe.team === 0 || this.time < (this.rammedPlayers.get(foe.id) ?? 0)) continue;
      if (!ramHit(vehicle, foe, HITBOX[mode])) continue;
      this.rammedPlayers.set(foe.id, this.time + 1);
      this.net.ram(foe.id, vehicle);
    }
  }

  // Shots: the one path they all take

  /** A weapon going off at `muzzle`: flash, spent case and report. */
  emitShot(weapon, muzzle, facing, side, floor, { own = false, first = false } = {}) {
    const big = weapon.model === 'shotgun' || weapon.model === 'rifle' || weapon.model === 'sniper';
    // In first person the flash and the case are as small and near as the weapon they leave
    const scale = first ? VIEW_SCALE : 1;
    this.effects.muzzle(muzzle, facing, (big ? 0.55 : 0.36) * scale);
    // The port sits back along the barrel (the view model is turned to face away)
    _port.set(0, 0, first ? 1 : -1).applyQuaternion(facing).multiplyScalar((big ? 0.35 : 0.12) * scale).add(muzzle);
    this.effects.eject(_port, side, floor, (weapon.model === 'shotgun' ? 1.8 : 1) * scale);
    this.sfx.report(weapon.sound, muzzle, own);
    this.landed = false;
  }

  /** One round's flight: its tracer, what it lands on and, when it is somebody else's, the whizz past your head. */
  emitRound(weapon, muzzle, end, { own = false, normal = null, surface = null, hole = false, atPlayer = false } = {}) {
    this.effects.tracer(muzzle, end);
    if (normal) {
      this.effects.impact(end, normal, hole, surface);
      // A blast of pellets lands as one sound
      if (!this.landed) this.sfx.at(surfaceStyle(surface).sound, end, 0.8);
      this.landed = true;
    }
    if (own || atPlayer) return;
    _head.x = this.player.x;
    _head.y = this.player.y + this.stance().eye;
    _head.z = this.player.z;
    this.sfx.passing(muzzle, end, _head, weapon.model === 'rifle' || weapon.model === 'sniper');
  }

  /**
   * What the world shows where a round that hit no one stops, or undefined in mid air. A round that would go under the
   * street stops at it, and `end` is moved there.
   */
  worldImpact(hit, start, dir, end, floor) {
    if (end.y < floor && dir.y < 0 && start.y > floor) {
      end.copy(start).addScaledVector(dir, (floor - start.y) / dir.y);
      return { normal: _street, surface: this.controllerManager.world?.surfaceAt?.(end.x, end.z) ?? 'concrete', hole: true };
    }
    if (hit.kind !== 'world') return undefined;
    // A vehicle says itself which face was struck
    if (hit.vehicle) return { normal: _normal.copy(hit.normal), surface: hit.surface, hole: hit.hole };
    const box = hit.collider;
    // Holes only where the flat face is the real surface: turned and polygon footprints only spark
    return { normal: surfaceNormal(box, end, _normal), surface: box.surface ?? 'wall', hole: !box.obb && !box.polygon };
  }

  /**
   * A shot fired by somebody this engine does not simulate (another player in a room): `from` is their muzzle and `to`
   * where the round was headed. It is seen and heard here; damage stays with whoever decides it (`hurtPlayer`).
   * The values come from the network, so anything malformed is dropped. Returns whether it was played.
   */
  remoteShot({ weapon: id, from, to } = {}) {
    const weapon = Object.hasOwn(this.weapons, id) ? this.weapons[id] : null;
    if (!weapon || !isPoint(from) || !isPoint(to)) return false;
    _aim.set(to.x - from.x, to.y - from.y, to.z - from.z);
    const length = _aim.length();
    if (!Number.isFinite(length) || length < 0.01) return false;
    _aim.divideScalar(length);
    _tip.set(from.x, from.y, from.z);
    _turn.setFromUnitVectors(_barrel, _aim);
    _side.crossVectors(_aim, _street).normalize();
    const hit = resolveShot(_tip, _aim, Math.min(length, weapon.range), this.near, NO_TARGETS, this.vehiclesAround());
    _end.set(hit.point.x, hit.point.y, hit.point.z);
    this.emitShot(weapon, _tip, _turn, _side, this.player.y);
    this.emitRound(weapon, _tip, _end, this.worldImpact(hit, _tip, _aim, _end, this.player.y));
    return true;
  }

  /** A bot's shot at the player or at another bot: a miss carries on past, so it is heard going by. */
  crewShot(member, weapon, hit, foe = { ...this.player, isPlayer: true }) {
    member.gun.updateWorldMatrix(true, false);
    member.gun.localToWorld(_tip.fromArray(WEAPON_POINTS[weapon.model].muzzle));
    member.gun.getWorldQuaternion(_turn);
    const p = foe;
    const miss = () => (hit ? 0 : (Math.random() < 0.5 ? -1 : 1) * (0.5 + Math.random() * 1.5));
    _aim.set(p.x + miss(), p.y + (foe.isPlayer ? this.stance().eye : EYE) * 0.75 + Math.abs(miss()) * 0.4, p.z + miss()).sub(_tip);
    const distance = _aim.length();
    _aim.normalize();
    _side.crossVectors(_aim, _street).normalize();
    const reach = hit ? distance : Math.min(weapon.range, distance + 20);
    const stop = resolveShot(_tip, _aim, reach, this.near, NO_TARGETS, this.vehiclesAround());
    _end.set(stop.point.x, stop.point.y, stop.point.z);
    const mark = this.worldImpact(stop, _tip, _aim, _end, p.y);
    this.emitShot(weapon, _tip, _turn, _side, member.y);
    // A car in the way takes the round meant for them
    const stopped = Boolean(stop.vehicle) && stop.distance < distance - 0.4;
    if (stopped && stop.vehicle.ref) this.roundHits(stop.vehicle.ref, weapon, stop.distance);
    this.emitRound(weapon, _tip, _end, hit && !stopped && foe.isPlayer ? { atPlayer: true } : mark);
    return stopped;
  }

  roundHits(vehicle, weapon, distance) {
    const amount = Math.max(1, Math.round(damageAt(weapon, distance, 'body') / 4));
    hurtVehicle(vehicle, amount);
    this.net?.hurtSpot(vehicle, amount);
  }

  /** A takedown of another player is this player's. */
  scored() {
    this.feedback.hit('kill', this.time);
    this.sfx.feedback('kill');
  }

  /** The vehicles a round can strike around the player; never the one they are in. */
  vehiclesAround() {
    const out = this.controllerManager.fleet?.targets(this.player.x, this.player.z, NEAR_RADIUS) ?? [];
    // The cars the others drive, with who is in each
    // A burnt shell is as solid as any car
    for (const { x, y, z, heading } of this.explosions.wrecks) out.push({ x, y, z, heading, look: { body: 'sedan' } });
    const cars = new Map();
    for (const other of this.others?.({ all: true }) ?? []) {
      if (other.seat === null || other.seat === undefined || this.riddenWith() === other.id) continue;
      const key = `${Math.round(other.car.x)},${Math.round(other.car.z)}`;
      let car = cars.get(key);
      if (!car) {
        car = { ref: other.ref, x: other.car.x, y: other.car.y, z: other.car.z, heading: other.car.heading, look: { body: 'sedan' }, players: [] };
        cars.set(key, car);
        out.push(car);
      }
      if (!this.net?.friend?.(other.id)) car.players.push({ seat: other.seat, pid: other.id });
    }
    return out;
  }

  // Crew

  colliderGrid() {
    if (this.grid?.size !== this.colliders.length) this.grid = new ColliderGrid(this.colliders);
    return this.grid;
  }

  /** Where the camera looks, on the ground. */
  viewForward() {
    this.cameraSystem.camera.getWorldDirection(_dir);
    return { x: _dir.x, z: _dir.z };
  }

  inArena(x, z) {
    return !this.match || Boolean(this.director?.quiet) || Math.hypot(x - this.match.center.x, z - this.match.center.z) <= ARENA_RADIUS;
  }

  /**
   * One more armed bot, far from the player and out of their sight (spawning.js). A teammate (`team` 0 in a match)
   * comes in beside them instead. Returns it, or null when nowhere would do yet.
   */
  spawnCrew(player, { team = 1, entrant = null } = {}) {
    const grid = this.colliderGrid();
    const ally = Boolean(this.match) && isFriend(team, 0);
    // The director says where in an arena or under a parachute; undefined leaves it to the city's own rule
    const placed = this.director?.spawnPoint(team);
    let at = placed ?? null;
    if (placed !== undefined) {
      if (!at) return null;
    } else if (ally) {
      for (let i = 0; i < 12 && !at; i++) {
        const angle = Math.random() * Math.PI * 2;
        const x = player.x + Math.sin(angle) * 4, z = player.z + Math.cos(angle) * 4;
        if (!grid.blocked(x, z)) at = { x, z };
      }
    } else {
      const eye = { x: player.x, y: (player.y ?? 0) + EYE, z: player.z };
      at = findSpawnPoint({
        player, forward: this.viewForward(),
        blocked: (x, z) => grid.blocked(x, z),
        visible: (x, z) => grid.sees({ x, y: this.groundAt(x, z) + EYE, z }, eye),
        // Somebody who left the arena is still found by those who come after them
        inside: (x, z) => !this.inArena(player.x, player.z) || this.inArena(x, z)
      });
    }
    if (!at) return null;
    const { x, z } = at;
    // A teammate stands by the player whatever happens
    const [first, ...rest] = this.theme.crewWeapons;
    const weapon = rest.length && Math.random() < 0.3 ? rest[0] : first;
    return this.makeMember(this.nextCrewId++, x, z, team, entrant, ally ? 'steady' : pickTemperament(), weapon);
  }

  makeMember(id, x, z, team, entrant, temperament, weapon, health = HEALTH.gunman) {
    const ally = Boolean(this.match) && isFriend(team, 0);
    const member = createCrewMember(id, x, z, { health, temperament });
    member.team = team;
    member.entrant = entrant;
    member.weapon = weapon;
    this.nextCrewId = Math.max(this.nextCrewId, id + 1);
    member.y = this.groundAt(x, z);
    member.rig = new PersonRig({
      ...this.theme.characters.crew, seed: member.id * 1.618 + 0.7,
      scale: this.theme.characters.crew.scale + Math.random() * this.theme.characters.crew.scaleRange
    });
    member.group = new THREE.Group();
    member.marker = new THREE.Mesh(this.geometry.marker, ally ? this.materials.ally : !this.match && team === 2 ? this.materials.rival : this.materials.marker);
    member.marker.position.y = 2.25;
    member.gun = createWeaponModel(this.weapons[member.weapon].model);
    member.group.add(member.marker);
    this.root.add(member.gun); // held where the rig's hand is (poseCrew)
    member.group.position.set(x, member.y, z);
    this.root.add(member.group);
    this.crew.push(member);
    this.director?.spawned(member);
    return member;
  }

  /** Another weapon in a bot's hands. */
  armMember(member, weapon) {
    this.root.remove(member.gun);
    member.weapon = weapon;
    member.gun = createWeaponModel(this.weapons[weapon].model);
    this.root.add(member.gun);
  }

  removeCrew(entrant) {
    for (let i = this.crew.length - 1; i >= 0; i--) {
      const m = this.crew[i];
      if (m.entrant !== entrant) continue;
      this.root.remove(m.group, m.gun);
      this.crew.splice(i, 1);
    }
  }

  /** The host's bots as they stand now: made, moved, felled and cleared to match. */
  puppets(bots) {
    const seen = new Set(bots.map((b) => b.id));
    for (let i = this.crew.length - 1; i >= 0; i--) {
      const m = this.crew[i];
      if (seen.has(m.id)) continue;
      this.root.remove(m.group, m.gun);
      this.crew.splice(i, 1);
    }
    for (const bot of bots) {
      if (!Object.hasOwn(this.weapons, bot.weapon)) continue;
      const team = this.match?.entrants[bot.entrant]?.team ?? 1;
      const member = this.crew.find((m) => m.id === bot.id) ?? (bot.alive ? this.makeMember(bot.id, bot.x, bot.z, team, bot.entrant, 'steady', bot.weapon) : null);
      if (!member) continue;
      if (member.weapon !== bot.weapon) this.armMember(member, bot.weapon);
      member.to = { x: bot.x, z: bot.z, heading: bot.heading };
      member.crouching = bot.crouching;
      member.state = bot.engaged ? 'engage' : 'patrol';
      member.sees = bot.engaged;
      if (member.alive && !bot.alive) {
        member.alive = false;
        member.downAt = this.time;
        member.removeAt = this.time + 8;
        member.gun.visible = member.marker.visible = false;
      }
    }
  }

  // Matches

  /** A fresh last-team-standing match where the player stands, or the open city again with `mode: 'free'`. */
  startMatch(settings, seed) {
    this.match = null;
    this.respawn();
    this.deadUntil = 0;
    this.matchEndsAt = 0;
    this.resetLoadout();
    for (const p of this.pickups) this.root.remove(p.mesh);
    this.pickups = [];
    this.loot?.reset(this.time, seed);
    if (settings.mode === 'free') return null;
    const body = this.controllerManager.getActiveEntity().position;
    this.match = { ...createMatch(settings), center: { x: body.x, z: body.z }, startedAt: this.time, reported: false };
    this.nextSpawnAt = this.time + 2;
    return this.match;
  }

  /** Brings in whoever is due: the player's team first, then one hostile at a time. */
  reinforce(player) {
    if (this.holdReinforce || this.net?.follower || this.time < this.nextSpawnAt) return;
    if (this.match) {
      const entrant = nextEntrant(this.match);
      this.nextSpawnAt = this.time + (entrant?.team === 0 || this.match.arena ? 0.3 : 3);
      if (entrant && this.spawnCrew(player, { team: entrant.team, entrant: entrant.id })) enter(this.match, entrant.id);
      return;
    }
    this.nextSpawnAt = this.time + this.mode.spawnInterval;
    // The police are sent for, not part of who roams the city
    if (this.crew.filter((m) => m.alive && !m.police).length < this.mode.budget(this)) this.spawnCrew(player, { team: Math.random() < 0.5 ? 1 : 2 });
  }

  /** Somebody is out of the match; says how it ended the first time it is decided. */
  knockedOut(entrant, killer = null) {
    // A follower's match is judged by the host
    if (!this.match || this.net?.follower || entrant === null || entrant === undefined) return;
    if (this.match.arena) {
      this.director.kill(entrant, killer);
      return;
    }
    const result = eliminate(this.match, entrant);
    if (result) this.decide(result);
  }

  /** Says how the match ended, once, and shows the match screen a moment later. */
  decide(result) {
    if (this.match.reported) return;
    this.match.result = result;
    this.match.reported = true;
    this.say(result.draw ? t('lobby.result.draw') : t(result.won ? 'shooter.victory' : 'shooter.defeat', { place: result.place }), 4);
    this.matchEndsAt = this.time + 4;
  }

  /** Dots for a map: the player's team and the supply drop. */
  mapMarkers() {
    const marks = this.match ? this.crew.filter((m) => m.alive && isFriend(m.team, 0)).map((m) => ({ x: m.x, z: m.z, color: '#38d9ff' })) : [];
    const drop = this.loot?.schedule.drop;
    if (drop) marks.push({ x: drop.x, z: drop.z, color: '#ffb020', drop: true });
    return marks;
  }

  // Loot

  /** What the interact key would open or take where the player stands. */
  lootAt() {
    if (this.deadUntil > this.time || this.controllerManager.activeMode !== 'person') return null;
    const at = this.controllerManager.entities.person.position;
    const chest = this.loot?.find(at);
    if (chest) return chest;
    const pickup = this.nearestPickup(at, PICK_REACH);
    return pickup ? { type: 'item', pickup, x: pickup.x, z: pickup.z } : null;
  }

  nearestPickup(at, reach) {
    let near = null, best = reach;
    for (const p of this.pickups) {
      const distance = Math.hypot(p.x - at.x, p.z - at.z);
      if (distance <= best) [near, best] = [p, distance];
    }
    return near;
  }

  /** Takes one thing off the ground; in a session it is this player's only once the host says so. */
  pickUp(pickup) {
    const i = this.pickups.indexOf(pickup);
    if (i < 0) return;
    if (pickup.kind === 'shield' && bag.cellCount(this.cells) >= bag.MOST_CELLS) {
      this.say(t('shooter.inventory.full'), 1.6);
      return;
    }
    this.sfx.feedback('magIn');
    if (this.net) {
      this.net.take(pickup);
      return;
    }
    this.pickups.splice(i, 1);
    this.root.remove(pickup.mesh);
    this.grant(pickup);
  }

  // The inventory

  /** The weapon a match (or a gun game's ladder) starts with, and nothing else carried. */
  resetLoadout(weapon = this.order[0]) {
    this.ammo = {};
    this.cells = {};
    this.current = weapon;
    this.unarmed = false;
    this.inventory = { [weapon]: bag.carriedWeapon(this.weapons[weapon], this.ammo) };
    if (this.anim) this.anim.shown = null;
  }

  moveSlot(id, step) {
    this.slots = bag.moveSlot(this.slots, id, step);
  }

  /** The last weapon stays: something is always there to put back in hand. */
  canDrop(id) {
    return Boolean(this.inventory[id]) && !this.weaponLock && Object.keys(this.inventory).length > 1 && this.deadUntil <= this.time;
  }

  dropWeapon(id) {
    if (!this.canDrop(id)) return;
    const { rarity = 'common', magazine } = this.inventory[id];
    delete this.inventory[id];
    if (this.current === id) {
      this.current = this.slots.find((slot) => this.inventory[slot]);
      this.anim.shown = null;
    }
    this.throwDown({ kind: 'weapon', weapon: id, rarity, rounds: magazine });
  }

  dropAmmo(ammo, rounds) {
    if (this.deadUntil > this.time) return;
    const out = bag.takeRounds(this.ammo, ammo, rounds);
    if (out) this.throwDown({ kind: 'ammo', ammo, rounds: out });
  }

  canUseCell() {
    return this.deadUntil <= this.time && this.vitals.shield < this.vitals.rules.shield && bag.cellCount(this.cells) > 0;
  }

  useCell(amount = Object.keys(this.cells)[0]) {
    if (!this.canUseCell() || !bag.removeCell(this.cells, amount)) return;
    this.vitals.shield = Math.min(this.vitals.rules.shield, this.vitals.shield + Number(amount));
    this.say(t('shooter.shieldPicked'), 1.6);
  }

  dropCell(amount) {
    if (this.deadUntil > this.time || !bag.removeCell(this.cells, amount)) return;
    this.throwDown({ kind: 'shield', amount: Number(amount) });
  }

  /** Puts a thing on the ground a step ahead, for anybody in the session to take. */
  throwDown(item) {
    const forward = this.viewForward();
    const length = Math.hypot(forward.x, forward.z) || 1;
    const scatter = (Math.random() - 0.5) * 0.8;
    let x = this.player.x + (forward.x * 1.5 - forward.z * scatter) / length;
    let z = this.player.z + (forward.z * 1.5 + forward.x * scatter) / length;
    if (this.blocked(x, z)) [x, z] = [this.player.x, this.player.z];
    if (this.net) this.net.spawn([{ ...item, x, z }]);
    else this.dropItem(x, z, item, this.groundAt(x, z));
  }

  /** Spills what a chest holds on the ground in front of it, towards the player. */
  openLoot(found) {
    // In a session the host opens it, and everybody gets what was inside
    if (this.net) {
      this.net.openChest(found);
      this.sfx.feedback('magIn');
      return;
    }
    const items = this.loot.open(found, this.time);
    const towards = Math.atan2(this.player.x - found.x, this.player.z - found.z);
    items.forEach((item, i) => {
      const angle = towards + (i - (items.length - 1) / 2) * 0.55;
      const x = found.x + Math.sin(angle) * 1.3, z = found.z + Math.cos(angle) * 1.3;
      this.dropItem(x, z, item, this.groundAt(x, z));
    });
    if (items.length) this.sfx.feedback('magIn');
  }

  groundAt(x, z) {
    return this.controllerManager.getGroundHeight?.(x, z) ?? 0;
  }

  /** Every crew member on the ground where they now are: walking, running, or lying where they fell. */
  poseCrew(dt, player) {
    this.crewCrowd.begin();
    for (const m of this.crew) {
      m.y = this.groundAt(m.x, m.z);
      m.group.position.set(m.x, m.y, m.z);
      m.group.rotation.y = m.heading;
      // Too far to be seen: neither posed nor drawn
      const away = Math.hypot(m.x - player.x, m.z - player.z) > 220;
      m.group.visible = !away;
      if (m.alive) m.gun.visible = !away;
      if (away) continue;
      const down = !m.alive ? Math.min(this.time - m.downAt, DOWN_POSE_SECONDS)
        : m.knockedAt === undefined ? -1 : knockPose(this.time - m.knockedAt) ?? -1;
      const up = m.alive && m.state === 'engage' && m.sees ? 1 : 0;
      m.rig.aim += (up - m.rig.aim) * Math.min(1, dt * 7);
      const foe = m.foe ?? player;
      m.rig.aimPitch = Math.atan2(foe.y - m.y, Math.max(1, Math.hypot(foe.x - m.x, foe.z - m.z)));
      m.crouch = (m.crouch ?? 0) + ((m.alive && m.crouching ? 1 : 0) - (m.crouch ?? 0)) * Math.min(1, dt * 8);
      m.rig.crouch = m.crouch;
      m.rig.weapon = this.weapons[m.weapon].model;
      m.rig.longGun = m.rig.weapon !== 'pistol';
      m.rig.update(dt, m.x, m.z, m.heading, crewGround, this, 0, true, down);
      if (m.alive) m.rig.hold(m.gun);
      // The same size on screen however near, shrinking away once it would only be in the way
      const near = this.cameraSystem.camera.position.distanceTo(m.group.position);
      m.marker.scale.setScalar(Math.min(1, near / MARKER_FULL_AT) * Math.min(1, Math.max(0, (near - 4) / 2)));
      // A teammate is marked however near
      const mate = Boolean(this.match) && isFriend(m.team, 0);
      if (mate) m.marker.scale.setScalar(1);
      m.marker.visible = m.alive && (near > 4 || mate);
      this.crewCrowd.add(m.rig, Math.hypot(m.x - player.x, m.z - player.z));
    }
    this.crewCrowd.end();
  }

  /** Whether a gunman or a brawler standing at (x, z) would be inside something solid, parked vehicles too. */
  blocked(x, z) {
    return this.colliderGrid().blocked(x, z)
      || Boolean(this.controllerManager.fleet?.colliders(x, z, 1).some((c) => withinBox(c, x, z, 0.3)));
  }

  hitTargets() {
    this.targets ??= [];
    this.targets.length = 0;
    for (const m of this.crew) {
      // A teammate's body never takes the player's rounds
      if (!m.alive || (this.match && isFriend(m.team, 0))) continue;
      m.spheres ??= {
        id: m.id, member: m, alive: true,
        parts: [
          { part: 'head', radius: 0.17 }, { part: 'body', radius: 0.3 }, { part: 'legs', radius: 0.3 },
          { part: 'limb', radius: 0.12 }, { part: 'limb', radius: 0.12 }
        ]
      };
      const [head, body, legs, leftArm, rightArm] = m.spheres.parts;
      // The arms hang either side of the chest, across the way they face
      const ax = Math.cos(m.heading) * 0.36, az = -Math.sin(m.heading) * 0.36;
      leftArm.x = m.x + ax;
      leftArm.z = m.z + az;
      rightArm.x = m.x - ax;
      rightArm.z = m.z - az;
      leftArm.y = rightArm.y = m.y + 1.15;
      head.x = body.x = legs.x = m.x;
      head.z = body.z = legs.z = m.z;
      // Crouched, the head and chest come down with the body
      const low = m.crouch ?? 0;
      leftArm.y -= 0.4 * low;
      rightArm.y -= 0.4 * low;
      head.y = m.y + 1.66 - 0.55 * low;
      body.y = m.y + 1.12 - 0.4 * low;
      legs.y = m.y + 0.45 - 0.1 * low;
      this.targets.push(m.spheres);
    }
    for (const foe of this.net?.foes() ?? []) {
      if (foe.team === 0 || foe.id === this.riddenWith()) continue;
      const driving = foe.mode !== 'person';
      const at = (part, radius, up) => ({ part, radius, x: foe.x, y: foe.y + up, z: foe.z });
      this.targets.push({
        id: `player:${foe.id}`, remote: foe, alive: true,
        parts: driving ? [at('head', 0.25, 1.75), at('body', 1.1, 1)] : [at('head', 0.17, 1.66), at('body', 0.3, 1.12), at('legs', 0.3, 0.45)]
      });
    }
    return this.targets;
  }

  /** Whoever drives the vehicle this player is a passenger in, who is never their target. */
  riddenWith() {
    const riding = this.controllerManager.riding;
    return riding ? this.net?.table.get(riding.id)?.seats[0] : null;
  }

  // The player's shots

  /** A punch thrown while the fire button is down, at whoever stands in reach: a gunman first, then a passer-by. */
  punch(player) {
    const down = this.input.fire || this.input.padFire || this.input.touchFire;
    if (!down || this.deadUntil > this.time || this.controllerManager.activeMode !== 'person') return;
    if (this.time - this.punchedAt < MELEE.cooldown) return;
    this.combo = this.time - this.punchedAt < MELEE.combo ? (this.combo + 1) % MELEE.finisher : 0;
    this.punchedAt = this.time;
    const heavy = this.combo === MELEE.finisher - 1;
    const view = this.viewForward();
    const length = Math.hypot(view.x, view.z) || 1;
    const forward = { x: view.x / length, z: view.z / length };
    const foe = meleeTarget(player, forward, this.crew.filter((m) => m.alive && !(this.match && isFriend(m.team, 0))));
    const amount = heavy ? MELEE.heavyDamage : MELEE.damage;
    const struck = foe ?? this.civilians?.punch({ x: player.x, z: player.z }, forward, amount, heavy);
    if (!struck) return;
    const at = { x: struck.x, y: this.groundAt(struck.x, struck.z) + 1.4, z: struck.z };
    this.sfx.at(surfaceStyle('body').sound, at, 1);
    if (!foe) {
      addDamageNumber(this.damageNumbers, { target: struck.person, point: at, amount, head: false, critical: heavy }, this.time);
      this.feedback.hit(struck.dead ? 'kill' : 'hit', this.time);
      if (!this.net?.follower) this.heat(struck.dead ? 'takedown' : 'hit');
      return;
    }
    foe.rig.hit(Math.atan2(forward.x, forward.z));
    addDamageNumber(this.damageNumbers, { target: foe, point: at, amount, head: false, critical: heavy }, this.time);
    foe.lastSeen = { x: player.x, z: player.z };
    this.mark(foe, this.feedId, 'melee');
    if (this.net?.follower) {
      this.net.botHit(foe, amount, 'melee');
      this.heat('hit');
      this.feedback.hit('hit', this.time);
      return;
    }
    const fell = damageMember(foe, amount);
    this.feedback.hit(fell ? 'kill' : 'hit', this.time);
    if (fell) {
      this.takedown(foe);
      return;
    }
    if (heavy) {
      foe.knockedAt = this.time;
      foe.rig.fallBack = true;
    }
    // Their temperament decides: the timid run, everybody else fights
    foe.state = TEMPERAMENTS[foe.temperament]?.flees ? 'flee' : 'engage';
    foe.stateTime = 0;
    foe.target = foe.lastSeen;
    this.heat('hit');
  }

  fire(camera, player) {
    if (this.unarmed) {
      this.punch(player);
      return;
    }
    // From a seat only what fits through its window, and only round that side
    if (!this.canAim()) {
      if ((this.input.fire || this.input.padFire || this.input.touchFire) && this.time >= this.messageUntil) this.say(t('shooter.window'), 1.4);
      return;
    }
    const state = this.inventory[this.current];
    const moving = Math.abs(this.controllerManager.getActiveEntity().speed ?? 0) > 0.5;
    const shot = pullTrigger(state, this.time, {
      down: (this.input.fire || this.input.padFire || this.input.touchFire) && this.deadUntil <= this.time,
      aiming: this.isAiming(),
      moving
    });
    if (!shot) return;
    if (shot.empty) {
      this.sfx.feedback('empty');
      this.say(t('shooter.outOfAmmo'), 1.4);
      return;
    }
    this.firedAt = this.time;
    const weapon = state.weapon;
    camera.getWorldDirection(_forward);
    _right.crossVectors(_forward, camera.up).normalize();
    _up.crossVectors(_right, _forward).normalize();
    // The ray leaves from the crosshair, starting level with the player so nothing behind them is hit
    _start.set(player.x - camera.position.x, player.y + this.stance().eye - camera.position.y, player.z - camera.position.z);
    const ahead = Math.max(0, _start.dot(_forward));
    _start.copy(camera.position).addScaledVector(_forward, ahead);
    const first = this.viewRoot.visible;
    const holder = first ? this.viewModels[weapon.id] : this.handModels[weapon.id];
    holder.updateWorldMatrix(true, false);
    holder.localToWorld(_muzzle.fromArray(WEAPON_POINTS[weapon.model].muzzle));
    holder.getWorldQuaternion(_facing);
    // A passenger has no body of their own drawn here: the rounds leave from the seat
    if (this.controllerManager.riding) {
      _muzzle.set(player.x, player.y + 0.6, player.z);
      _facing.setFromUnitVectors(_barrel, _forward);
    }
    const targets = this.hitTargets();
    for (const person of this.civilians?.targets(player, Math.min(weapon.range, 90)) ?? []) targets.push(person);
    targets.push(...this.heliTargets());
    const vehicles = [...this.vehiclesAround(), ...this.unitTargets()];
    let marked = null;
    _side.crossVectors(_forward, camera.up).normalize();
    this.emitShot(weapon, _muzzle, _facing, _side, player.y, { own: true, first });
    for (const pellet of shot.pellets) {
      _dir.copy(_forward).addScaledVector(_right, pellet.yaw).addScaledVector(_up, pellet.pitch).normalize();
      const hit = weapon.drop
        ? resolveDropping(_start, _dir, weapon.range, this.near, targets, vehicles, weapon.drop)
        : resolveShot(_start, _dir, weapon.range, this.near, targets, vehicles);
      _end.set(hit.point.x, hit.point.y, hit.point.z);
      const mark = hit.kind === 'target' ? undefined : this.worldImpact(hit, _start, _dir, _end, player.y);
      if (hit.vehicle?.ref) this.roundHits(hit.vehicle.ref, weapon, hit.distance);
      if (hit.vehicle && this.strikeCar(hit, _start, _dir, weapon)) marked ??= 'hit';
      // What the round struck, for a game or a later effect to react to
      if (hit.kind !== 'target') this.onImpact?.(_end, mark?.surface ?? this.controllerManager.world?.surfaceAt?.(_end.x, _end.z));
      this.emitRound(weapon, _muzzle, _end, { own: true, ...mark });
      this.net?.shot({ weapon: weapon.id, from: { x: _muzzle.x, y: _muzzle.y, z: _muzzle.z }, to: { x: _end.x, y: _end.y, z: _end.z } });
      this.onShot?.({ weapon: weapon.id, from: { x: _muzzle.x, y: _muzzle.y, z: _muzzle.z }, to: { x: _end.x, y: _end.y, z: _end.z } });
      if (hit.kind === 'target') {
        this.effects.impact(_end, _normal.copy(_dir).negate(), false, 'body');
        marked ??= 'hit';
        if (hit.part === 'head' && marked !== 'kill') marked = 'head';
        const member = hit.target.member ?? hit.target.person ?? hit.target.remote;
        const amount = Math.round(damageAt(weapon, hit.distance, hit.part) * RARITIES[state.rarity ?? 'common'].damage);
        addDamageNumber(this.damageNumbers, {
          target: member, point: _end, amount, head: hit.part === 'head', critical: isCritical(weapon, hit.distance, hit.part)
        }, this.time);
        if (hit.target.heli) {
          this.hitHeli(hit.target.heli, amount);
          continue;
        }
        if (hit.target.remote) {
          this.net.hit(member.id, amount, weapon.id, member.mode !== 'person');
          continue;
        }
        if (hit.target.person) {
          const dead = this.civilians.hurt(member, amount, player);
          if (dead) marked = 'kill';
          // The host of a session judges a follower's hits on the crowd
          if (!this.net?.follower) this.heat(dead ? 'takedown' : 'hit');
          continue;
        }
        member.lastSeen = { x: player.x, z: player.z };
        this.mark(member, this.feedId, weapon.id);
        member.rig.hit(Math.atan2(_dir.x, _dir.z));
        if (member.state !== 'engage') member.state = 'engage';
        // A follower's bots are the host's: it is told, and says who fell
        if (this.net?.follower) {
          this.net.botHit(member, amount, weapon.id);
          this.heat('hit');
          continue;
        }
        if (damageMember(member, amount)) {
          marked = 'kill';
          this.takedown(member);
        } else this.heat('hit');
      }
    }
    if (marked) {
      this.feedback.hit(marked, this.time);
      this.sfx.feedback(marked);
    }
    this.anim.kick = Math.min(2.5, this.anim.kick + (weapon.kick ?? 1));
    this.anim.punch = Math.min(0.09, this.anim.punch + weapon.recoil * 0.6);
    this.heardShotAt = { x: player.x, z: player.z };
    // Asked about a few times a second at most: who heard a burst does not change within it
    if (this.time - (this.heardAt ?? -Infinity) > 0.35) {
      this.heardAt = this.time;
      this.heat('shot');
    }
  }

  takedown(member, byPlayer = true, killer = byPlayer ? 0 : null) {
    if (byPlayer) this.heat('takedown');
    this.knockedOut(member.entrant, killer);
    this.reportKill(member);
    member.downAt = this.time;
    member.rig.fallBack = member.rig.hitSide > 0; // shot in the back, they go down on their face
    member.gun.visible = member.marker.visible = false;
    member.removeAt = this.time + 8;
    // What they carried is left where they fell, except in an arena
    if (this.match?.arena) return;
    if (this.net) this.net.spawn([{ kind: 'weapon', weapon: member.weapon, rarity: 'common', x: member.x + 0.6, z: member.z }]);
    else this.dropPickup(member.x + 0.6, member.z, member.weapon, this.groundAt(member.x + 0.6, member.z));
  }

  dropPickup(x, z, weapon, y, rarity = 'common', rounds) {
    const mesh = new THREE.Group();
    const model = createWeaponModel(this.weapons[weapon].model);
    model.scale.setScalar(1.6);
    const ring = new THREE.Mesh(this.geometry.pickup, this.materials.pickup);
    ring.position.y = -0.38;
    const glow = new THREE.Mesh(this.geometry.glow, this.rarityGlow(rarity));
    glow.position.y = -0.3;
    mesh.add(model, ring, glow);
    mesh.position.set(x, y + 0.4, z);
    this.root.add(mesh);
    this.pickups.push({ kind: 'weapon', x, z, y: mesh.position.y, weapon, rarity, rounds, mesh });
  }

  rarityGlow(rarity) {
    if (rarity === 'common') return this.materials.glow;
    this.glows ??= {};
    if (!this.glows[rarity]) {
      this.glows[rarity] = this.materials.glow.clone();
      this.glows[rarity].color.set(RARITIES[rarity].color);
    }
    return this.glows[rarity];
  }

  /** One thing out of a chest, lying where it can be walked over. */
  /** One of the host's things on the ground, unless it is here already. */
  addItem(item) {
    if (this.pickups.some((p) => p.id === item.id) || (item.kind === 'weapon' && !Object.hasOwn(this.weapons, item.weapon))) return;
    if (item.kind === 'weapon') this.dropPickup(item.x, item.z, item.weapon, this.groundAt(item.x, item.z), Object.hasOwn(RARITIES, item.rarity ?? '') ? item.rarity : 'common', item.rounds);
    else this.dropItem(item.x, item.z, item, this.groundAt(item.x, item.z));
    this.pickups.at(-1).id = item.id;
  }

  /** Takes a thing off the ground, and hands it to this player when `mine`. False when it was already gone. */
  takeItem(id, mine) {
    const i = this.pickups.findIndex((p) => p.id === id);
    if (i < 0) return false;
    const [p] = this.pickups.splice(i, 1);
    this.root.remove(p.mesh);
    if (mine) this.grant(p);
    return true;
  }

  clearPickups() {
    for (const p of this.pickups) this.root.remove(p.mesh);
    this.pickups = [];
  }

  dropItem(x, z, item, y) {
    if (item.kind === 'weapon') {
      this.dropPickup(x, z, item.weapon, y, item.rarity, item.rounds);
      return;
    }
    const mesh = new THREE.Group();
    mesh.add(new THREE.Mesh(this.geometry.ammo, item.kind === 'shield' ? this.materials.ally : this.materials.ammo));
    mesh.position.set(x, y + 0.3, z);
    this.root.add(mesh);
    this.pickups.push({ ...item, x, z, y: mesh.position.y, mesh });
  }

  /**
   * A weapon taken: a new one, or the one already carried swapped for a copy of another rarity (the old one is left
   * on the ground). A copy of the same rarity is only worth its rounds. `rounds` is what a dropped one had loaded;
   * without it the weapon is fresh loot and brings its own reserve.
   */
  takeWeapon(id, rarity = 'common', rounds) {
    const weapon = this.weapons[id];
    const fresh = rounds === undefined || rounds === null;
    const magazine = fresh ? weapon.magazine : Math.min(rounds, weapon.magazine);
    const state = this.inventory[id];
    if (!state) {
      this.inventory[id] = bag.carriedWeapon(weapon, this.ammo, { magazine, rarity, fresh });
    } else if ((state.rarity ?? 'common') !== rarity) {
      const old = { kind: 'weapon', weapon: id, rarity: state.rarity ?? 'common', rounds: state.magazine };
      state.rarity = rarity;
      state.magazine = magazine;
      state.reloadingUntil = 0;
      this.throwDown(old);
    } else this.takeAmmo(ammoOf(weapon), fresh ? weapon.magazine * 2 : magazine);
  }

  /** Rounds go into their type's pool, up to what can be carried. */
  takeAmmo(ammo, rounds) {
    this.ammo[ammo] = Math.min(bag.ammoCap(this.weapons, ammo), (this.ammo[ammo] ?? 0) + rounds);
  }

  /** What picking a thing up gives. */
  grant(p) {
    if (p.kind === 'ammo') {
      this.takeAmmo(p.ammo, p.rounds);
      this.say(t(`shooter.ammo.${p.ammo}`, { rounds: p.rounds }), 1.6);
    } else if (p.kind === 'shield') {
      // A session may hand over one more than fits: it is put back down
      if (bag.addCell(this.cells, p.amount)) this.say(t('shooter.inventory.stowed', { key: keyLabel(bindings.keys.shield, t) }), 2);
      else this.throwDown({ kind: 'shield', amount: p.amount });
    } else {
      this.takeWeapon(p.weapon, p.rarity, p.rounds);
      const name = t(`shooter.weapons.${p.weapon}`);
      const weapon = p.rarity && p.rarity !== 'common' ? `${name} (${t(`shooter.rarity.${p.rarity}`)})` : name;
      this.say(t('shooter.picked', { weapon }), 1.6);
    }
  }

  /** Says what the nearest thing on the ground is, over it, measured against the same slot or what is in hand. */
  renderLootCard() {
    const near = this.nearestPickup(this.player, 7);
    const at = near && screenPoint({ x: near.x, y: near.y + 0.8, z: near.z }, this.cameraSystem.camera, window.innerWidth, window.innerHeight, _screen);
    if (!at) {
      this.lootCard.show(null);
      return;
    }
    const carried = near.kind === 'weapon' ? this.inventory[near.weapon] : null;
    const held = carried ?? (this.unarmed ? null : this.inventory[this.current]);
    const reach = Math.hypot(near.x - this.player.x, near.z - this.player.z) <= PICK_REACH;
    this.lootCard.show(lootLines(near, this.weapons, held, reach ? keyLabel(bindings.keys.interact, t) : null), at, near.rarity);
  }

  /** The scrape and the dust of this player's slide. */
  slideEffects(player, entity) {
    const sliding = this.controllerManager.activeMode === 'person' && Boolean(entity.sliding);
    if (sliding && !this.slid) this.sfx.at('slide', player, 1);
    this.slid = sliding;
    if (!sliding || this.time < (this.dustAt ?? 0)) return;
    this.dustAt = this.time + 0.07;
    _end.set(player.x, player.y + 0.08, player.z);
    this.effects.impact(_end, _street, false, 'soil');
  }

  /** Things on the ground turn and float, to be seen. Nothing is taken by walking over it. */
  animatePickups() {
    for (const p of this.pickups) {
      p.mesh.rotation.y += 0.04;
      p.mesh.position.y = p.y + 0.08 * Math.sin(this.time * 2.4 + p.x);
    }
  }

  // The crews' turn

  /** A follower's bots walk to where the host last said they are. */
  glideCrew(dt) {
    const ease = 1 - Math.exp(-dt * 10);
    for (let i = this.crew.length - 1; i >= 0; i--) {
      const m = this.crew[i];
      if (!m.alive) {
        if (this.time > m.removeAt) {
          this.root.remove(m.group, m.gun);
          this.crew.splice(i, 1);
        }
        continue;
      }
      if (!m.to) continue;
      m.x += (m.to.x - m.x) * ease;
      m.z += (m.to.z - m.z) * ease;
      m.heading = m.to.heading;
      this.ram(m);
    }
  }

  updateCrew(dt, player, inCar) {
    if (this.net?.follower) {
      this.glideCrew(dt);
      this.heardShotAt = null;
      return;
    }
    this.senseTimer += dt;
    const sense = this.senseTimer >= SENSE_INTERVAL;
    if (sense) this.senseTimer = 0;
    const stance = this.stance();
    const grid = this.colliderGrid();
    // Everybody a bot could fight: the player and every other bot of another team
    const me = { x: player.x, y: player.y, z: player.z, eye: stance.eye, team: 0, alive: this.deadUntil <= this.time && !this.director?.dropping, isPlayer: true };
    // The other players, for the bots the host shoots for
    const others = this.net ? this.net.foes().map((p) => ({
      x: p.x, y: p.y, z: p.z, eye: EYE, team: p.team, alive: true, remote: p.id, entrant: p.entrant
    })) : [];
    const bodies = [me, ...others, ...this.crew];
    // The police are only after the wanted, gunmen included in nobody's war of theirs
    const wantedBodies = bodies.filter((b) => this.isHunted(b));
    const canSee = (m, c) => grid.sees({ x: m.x, y: m.y + EYE, z: m.z }, { x: c.x, y: c.y + (c.eye ?? EYE), z: c.z });
    const skill = DIFFICULTIES[this.match?.difficulty ?? 'normal'];
    for (const m of this.crew) {
      if (!m.alive) continue;
      this.ram(m);
      if (!m.alive) continue;
      // Knocked down, they neither look nor move until they are up
      if (m.knockedAt !== undefined) {
        if (knockPose(this.time - m.knockedAt) !== null) continue;
        delete m.knockedAt;
      }
      // The player moves between two looks: a foe that is the player is where they are now
      if (m.foe?.isPlayer) m.foe = me;
      else if (m.foe?.remote) m.foe = others.find((o) => o.remote === m.foe.remote) ?? null;
      if (sense) {
        const foe = pickTarget(m, m.police && !this.match ? wantedBodies : bodies, canSee, m.foe);
        // Nobody fires the instant they see somebody
        if (foe && !m.sees) m.nextShotAt = Math.max(m.nextShotAt, this.time + skill.reaction);
        m.foe = foe;
        m.sees = Boolean(foe);
        const mate = Boolean(this.match) && isFriend(m.team, 0);
        const heard = !mate && this.heardShotAt && Math.hypot(this.heardShotAt.x - m.x, this.heardShotAt.z - m.z) < AI.hearing;
        think(m, { seesPlayer: m.sees, player: foe, heardShotAt: heard ? this.heardShotAt : null }, SENSE_INTERVAL);
        // An officer who has lost sight of their suspect goes to where the police last had them
        if (m.police && !foe && m.suspect) {
          const last = m.suspect === (this.net?.me ?? 'me') ? this.lastSeenAt : this.suspects.get(m.suspect)?.lastSeen;
          if (last && Math.hypot(last.x - m.x, last.z - m.z) > 4) {
            m.state = 'investigate';
            m.stateTime = 0;
            m.target = last;
          }
        }
      }
      const foe = m.foe?.alive ? m.foe : null;
      const dx = foe ? foe.x - m.x : 0, dz = foe ? foe.z - m.z : 0;
      const distance = Math.hypot(dx, dz);
      // Moving: towards the target, keeping 12-25 m in a fight, away from it in cover
      let goal = m.target;
      let speed = m.state === 'patrol' ? 1.4 : 3.6;
      if (m.state === 'patrol') {
        if (this.match && isFriend(m.team, 0)) {
          // Teammates stay with the player
          const angle = m.id * 2.4;
          goal = { x: player.x + Math.sin(angle) * 5, z: player.z + Math.cos(angle) * 5 };
          speed = Math.hypot(goal.x - m.x, goal.z - m.z) > 8 ? 5 : 2;
        } else {
          if (!m.patrol || Math.hypot(m.patrol.x - m.x, m.patrol.z - m.z) < 1) m.patrol = this.wanderPoint(m);
          goal = m.patrol;
          if (this.match) speed = 2.6;
        }
      } else if (m.state === 'engage' && foe && distance < 14) {
        goal = null;
      } else if (m.state === 'cover' && foe) {
        // Looked for once per stay in cover; backing away where there is nothing to get behind
        m.cover ??= findCover(m, foe, (x, z) => grid.blocked(x, z), (p, f) => canSee({ ...p, y: m.y }, f))
          ?? { x: m.x - dx, z: m.z - dz };
        goal = m.cover;
        speed = 4.2;
      } else if (m.state === 'flee' && m.target) {
        goal = { x: m.x * 2 - m.target.x, z: m.z * 2 - m.target.z };
        speed = 4.8;
      }
      const order = this.director?.order(m);
      if (order) {
        goal = order;
        speed = 4.2;
      }
      if (m.state !== 'cover') m.cover = null;
      // Down behind their cover, and the careful ones down to shoot as well
      m.crouching = (m.state === 'cover' && Boolean(m.cover) && Math.hypot(m.cover.x - m.x, m.cover.z - m.z) <= 0.5)
        || (m.state === 'engage' && !goal && m.temperament === 'careful');
      // How fast they are going this frame, which spoils aim from both ends
      m.pace = 0;
      if (goal) {
        const gx = goal.x - m.x, gz = goal.z - m.z;
        const gl = Math.hypot(gx, gz);
        if (gl > 0.5) m.pace = speed;
        if (gl > 0.5) {
          const nx = m.x + (gx / gl) * speed * dt, nz = m.z + (gz / gl) * speed * dt;
          // Along the wall when it cannot go straight
          if (!this.blocked(nx, nz)) {
            m.x = nx;
            m.z = nz;
          } else {
            m.patrol = null;
            if (!this.blocked(nx, m.z)) m.x = nx;
            else if (!this.blocked(m.x, nz)) m.z = nz;
          }
          m.heading = Math.atan2(gx, gz);
        }
      }
      if (foe && (m.state === 'engage' || m.state === 'cover')) m.heading = Math.atan2(dx, dz);
      if (m.state === 'engage' && foe && this.time >= m.nextShotAt) this.botShot(m, foe, distance, inCar, stance);
    }
    // Bodies are cleared after a while; in the open city, crew too far behind are dropped
    for (let i = this.crew.length - 1; i >= 0; i--) {
      const m = this.crew[i];
      const far = !this.match && [player, ...others].every((p) => Math.hypot(m.x - p.x, m.z - p.z) > NEAR_RADIUS);
      if ((!m.alive && this.time > m.removeAt) || far) {
        this.root.remove(m.group, m.gun);
        this.crew.splice(i, 1);
      }
    }
    this.heardShotAt = null;
  }

  /** Nobody stands inside anybody: one pass over the player, the gunmen, the passers-by and the other players. */
  keepApart(player) {
    const bodies = [];
    const add = (who, x, z, weight) => bodies.push({ who, x, z, fromX: x, fromZ: z, radius: BODY_RADIUS, weight });
    const onFoot = this.controllerManager.activeMode === 'person' && this.deadUntil <= this.time;
    const body = onFoot ? this.controllerManager.entities?.person : null;
    if (body) add(body, player.x, player.z, 2);
    for (const other of this.others?.() ?? []) add(null, other.x, other.z, 0);
    // A burnt shell is two posts nobody walks through
    for (const wreck of this.explosions.wrecks) {
      for (const ahead of [-1.2, 1.2]) {
        add(null, wreck.x + Math.sin(wreck.heading) * ahead, wreck.z + Math.cos(wreck.heading) * ahead, 0);
      }
    }
    for (const m of this.crew) if (m.alive && m.knockedAt === undefined) add(m, m.x, m.z, 1.5);
    const passers = this.civilians?.bodies(player.x, player.z, 50) ?? [];
    for (const p of passers) add(p, p.x, p.z, 1);
    separate(bodies);
    for (const b of bodies) {
      const dx = b.x - b.fromX, dz = b.z - b.fromZ;
      if (!b.who || (!dx && !dz)) continue;
      if (b.who === body) {
        // Never pushed into a wall
        const at = { x: b.x, y: body.position.y, z: b.z };
        this.controllerManager.pushOut?.(at, 0.48);
        body.position.x = at.x;
        body.position.z = at.z;
      } else if (this.blocked(b.x, b.z)) continue;
      else if (this.crew.includes(b.who)) {
        b.who.x = b.x;
        b.who.z = b.z;
      } else this.civilians.shove(b.who, dx, dz);
    }
  }

  /** A bot with nothing to fight wanders; in a match, around a circle that closes on the arena's middle. */
  wanderPoint(m) {
    if (this.director?.quiet) return this.director.wander(m);
    if (!this.match) return { x: m.home.x + (Math.random() - 0.5) * 30, z: m.home.z + (Math.random() - 0.5) * 30 };
    const closed = Math.min(1, (this.time - this.match.startedAt) / ARENA_CLOSE_SECONDS);
    const radius = Math.random() * Math.max(25, ARENA_RADIUS * (1 - closed));
    const angle = Math.random() * Math.PI * 2;
    const x = this.match.center.x + Math.sin(angle) * radius, z = this.match.center.z + Math.cos(angle) * radius;
    // A leg at a time, so a building in the way only costs one leg of the walk
    const leg = Math.min(1, 35 / (Math.hypot(x - m.x, z - m.z) || 1));
    return { x: m.x + (x - m.x) * leg + (Math.random() - 0.5) * 12, z: m.z + (z - m.z) * leg + (Math.random() - 0.5) * 12 };
  }

  /** One round from a bot at its foe: worse with distance, worse at a moving car. */
  botShot(m, foe, distance, inCar, stance) {
    const weapon = this.weapons[m.weapon];
    const skill = DIFFICULTIES[this.match?.difficulty ?? 'normal'];
    m.nextShotAt = this.time + (1 / weapon.rate) * (2.2 + Math.random() * 1.5) * skill.pace;
    const targetSpeed = foe.isPlayer ? this.controllerManager.getActiveEntity().speed ?? 0 : foe.pace ?? 0;
    let chance = botAccuracy({ distance, targetSpeed, moving: (m.pace ?? 0) > 0.5 }) * skill.aim;
    if (foe.isPlayer) chance *= (inCar ? 0.55 : 1) * stance.hitChance;
    const hit = Math.random() < chance;
    const stopped = this.crewShot(m, weapon, hit, foe);
    if (foe.remote) this.net.shot({ weapon: m.weapon, from: { x: m.x, y: m.y + 1.4, z: m.z }, to: { x: foe.x, y: foe.y + 1.2, z: foe.z } });
    if (!hit || stopped) return;
    const damage = damageAt(weapon, distance, 'body');
    if (foe.remote) {
      this.net.hit(foe.remote, damage * BOT_DAMAGE, m.weapon, false, { x: m.x, y: m.y, z: m.z });
      return;
    }
    if (foe.isPlayer) {
      // A round that finds the player at the wheel finds the vehicle too
      const ridden = this.controllerManager.activeMode;
      if (ridden !== 'person') hurtVehicle(this.controllerManager.entities[ridden], Math.max(1, Math.round(damage / 5)));
      this.hurtPlayer(damage * BOT_DAMAGE * (inCar ? 0.6 : 1), m);
      this.controllerManager.entities?.person?.rig?.hit(Math.atan2(foe.x - m.x, foe.z - m.z));
      return;
    }
    foe.rig.hit(Math.atan2(foe.x - m.x, foe.z - m.z));
    // Hit from somewhere unseen: they go and look
    if (foe.state === 'patrol') {
      foe.state = 'investigate';
      foe.stateTime = 0;
      foe.target = { x: m.x, z: m.z };
    }
    this.mark(foe, m.police ? 'police' : 'gunman', m.weapon);
    if (damageMember(foe, damage * BOT_ON_BOT_DAMAGE)) this.takedown(foe, false, m.entrant);
  }

  /** @param {{ x: number, z: number }} [source] where it came from, for the HUD's arc */
  hurtPlayer(amount, source, cause) {
    if (this.deadUntil > this.time) return;
    if (source?.pid) (this.damagers ??= new Map()).set(source.pid, this.time);
    if (source) this.feedback.damage(source, this.time);
    this.sfx.feedback('hurt');
    const { dead } = applyDamage(this.vitals, amount, this.time);
    this.hurt = Math.min(1, this.hurt + amount / 30);
    if (!dead) return;
    this.reportDown(source, cause);
    // Going down clears the slate
    this.pardon();
    if (this.match?.arena) {
      this.deadUntil = Infinity;
      this.say(t(this.match.arena.rules.respawn ? 'shooter.wasted' : 'shooter.eliminated'), 3);
      this.knockedOut(0, source?.entrant ?? null);
      return;
    }
    if (this.match) {
      // Out for the rest of the match; the team, if any is left, fights on
      this.deadUntil = Infinity;
      this.say(t('shooter.eliminated'), 3.5);
      this.knockedOut(0);
      return;
    }
    this.deadUntil = this.time + 3.5;
    this.say(t('shooter.wasted'), 3.5);
  }

  /** The player back on their feet in an arena, the bots left as they are. */
  revive() {
    this.vitals = createVitals(this.theme.vitals);
    this.damageNumbers.length = 0;
    this.feedback.reset();
    this.deadUntil = 0;
  }

  respawn() {
    this.vitals = createVitals(this.theme.vitals);
    this.damageNumbers.length = 0;
    this.pardon();
    this.police.reset();
    this.explosions.reset();
    this.feedback.reset();
    for (const m of this.crew) this.root.remove(m.group, m.gun);
    this.crew = [];
    this.nextSpawnAt = this.time + 20;
  }

  /** The weapon in the hand and on the screen: draw, kick, walk bob, sway behind the view and the reload's dip. */
  placeWeapons(dt, camera, player, entity, on) {
    const anim = this.anim;
    const state = this.inventory[this.current];
    const onFoot = on && this.controllerManager.activeMode === 'person';
    const first = onFoot && this.cameraSystem.activePresetId === 'pov';
    if (anim.shown !== this.current) {
      anim.shown = this.current;
      anim.switchAt = this.time;
      for (const id of this.order) this.handModels[id].visible = this.viewModels[id].visible = id === this.current;
    }
    anim.kick *= Math.exp(-14 * dt);
    anim.punch *= Math.exp(-18 * dt);
    const speed = onFoot ? Math.abs(entity.speed ?? 0) : 0;
    anim.stride += speed * dt * 2.2;
    anim.bob += (Math.min(1, speed / 3) - anim.bob) * Math.min(1, dt * 8);
    anim.aim += ((this.isAiming() ? 1 : 0) - anim.aim) * Math.min(1, dt * 14);

    const reloading = isReloading(state, this.time);
    if (reloading && state.reloadingUntil !== this.reloadSoundFor) {
      this.reloadSoundFor = state.reloadingUntil;
      this.sfx.feedback('magOut', 0.1);
      this.sfx.feedback('magIn', Math.max(0.2, state.reloadingUntil - this.time - 0.15));
    }
    const done = reloading ? 1 - (state.reloadingUntil - this.time) / state.weapon.reload : 0;
    const reload = Math.sin(Math.PI * Math.min(1, Math.max(0, done)));
    const draw = Math.max(0, 1 - (this.time - anim.switchAt) / SWITCH_SECONDS);

    const look = this.cameraSystem.personLook ?? { yaw: 0, pitch: 0 };
    const turn = Math.atan2(Math.sin(look.yaw - anim.yaw), Math.cos(look.yaw - anim.yaw));
    const rise = look.pitch - anim.pitch;
    anim.yaw = look.yaw;
    anim.pitch = look.pitch;
    const ease = Math.min(1, dt * 10);
    anim.swayX += (Math.max(-0.05, Math.min(0.05, turn * 0.6)) - anim.swayX) * ease;
    anim.swayY += (Math.max(-0.05, Math.min(0.05, -rise * 0.6)) - anim.swayY) * ease;

    // In the rig's right hand, which the body raises along the aim (posed this frame, controllers.js)
    const rig = this.controllerManager.entities?.person?.rig;
    this.playerGun.visible = onFoot && !this.director?.dropping && !this.unarmed && !first && !this.controllerManager.personHidden && this.deadUntil <= this.time;
    // Drawing, recoil and reloading are in the body's pose (weaponPose), so the hands go with the weapon
    if (rig) rig.hold(this.playerGun);

    this.viewRoot.visible = first && !this.director?.dropping && !this.unarmed && this.deadUntil <= this.time;
    if (!this.viewRoot.visible) return;
    this.viewRoot.position.copy(camera.position);
    this.viewRoot.quaternion.copy(camera.quaternion);
    const still = 1 - anim.aim * 0.85;
    const sight = WEAPON_POINTS[this.weapons[this.current].model].sight;
    this.viewGun.position.set(
      0.2 * (1 - anim.aim) + (Math.cos(anim.stride) * 0.014 * anim.bob + anim.swayX) * still,
      -0.23 * (1 - anim.aim) - (sight + 0.012) * anim.aim
        + (Math.abs(Math.sin(anim.stride)) * 0.014 * anim.bob + Math.sin(this.time * 1.7) * 0.003 + anim.swayY) * still
        - draw * 0.3 - reload * 0.14,
      -0.68 + anim.kick * 0.11
    );
    this.viewGun.rotation.set(anim.kick * 0.24 - draw * 0.8 + reload * 0.5, anim.swayX * still, reload * 0.6);
    this.viewRoot.updateMatrixWorld(true);
  }

  /** Once a frame while the city runs, after the camera has moved. */
  update(dt) {
    this.time += dt;
    const on = this.enabled();
    this.readPad();
    const entity = this.controllerManager.getActiveEntity();
    const camera = this.cameraSystem.camera;
    const player = this.net?.seat() ?? { x: entity.position.x, y: this.controllerManager.activeMode === 'helicopter' ? 0 : entity.position.y, z: entity.position.z };
    Object.assign(this.player, player);
    this.brawlTarget.x = player.x;
    this.brawlTarget.z = player.z;
    camera.updateMatrixWorld();
    this.sfx.listen(camera);
    if (on) this.sfx.warm();
    if (this.time > this.nearRefreshAt) {
      this.nearRefreshAt = this.time + 1;
      this.near = this.colliders.filter((c) => c.maxX > player.x - NEAR_RADIUS && c.minX < player.x + NEAR_RADIUS
        && c.maxZ > player.z - NEAR_RADIUS && c.minZ < player.z + NEAR_RADIUS);
      // A game with chests has nothing lying about: it is found in them
      if (!this.loot && !this.net?.follower && this.pickups.length === 0 && on && !this.director?.quiet) {
        for (const id of this.theme.pickups) {
          const a = Math.random() * Math.PI * 2, d = 12 + Math.random() * 25;
          const x = player.x + Math.sin(a) * d, z = player.z + Math.cos(a) * d;
          if (!this.blocked(x, z)) this.dropPickup(x, z, id, this.groundAt(x, z));
        }
      }
    }

    if (this.matchEndsAt && this.time > this.matchEndsAt) {
      this.matchEndsAt = 0;
      this.onMatchEnd?.(this.match.result);
    }
    if (this.deadUntil && this.time > this.deadUntil) {
      this.deadUntil = 0;
      // In a shared open city the police stay where they are: only this player is back
      if (this.net && !this.match) this.revive();
      else this.respawn();
    }
    regenerate(this.vitals, dt, this.time);
    this.hurt = Math.max(0, this.hurt - dt * 0.8);
    this.damage.value = Math.max(this.hurt, this.health < 35 ? (35 - this.health) / 70 : 0);

    // Over the shoulder and narrower while aiming on foot; recoil kicks the view and eases back
    // The body faces the view while aiming or firing (controllers.js)
    const firing = this.input.fire || this.input.padFire || this.input.touchFire;
    this.controllerManager.aiming = on && (this.isAiming() || firing);
    this.controllerManager.zoomAim = on && this.isAiming() && this.controllerManager.activeMode === 'person';
    if (on && !this.unarmed && (this.isAiming() || firing)) this.raisedUntil = this.time + 0.9;
    const state = this.inventory[this.current];
    const back = recoverRecoil(state, dt);
    if (on) {
      // Narrower while aiming; the camera itself moves over the shoulder (cameras.js)
      if (this.anim.aim > 0.001 && this.controllerManager.activeMode === 'person' && this.cameraSystem.isPersonView?.()) {
        camera.fov *= 1 + (state.weapon.aimFov - 1) * this.anim.aim;
        camera.updateProjectionMatrix();
      }
      camera.rotateX(state.recoilPitch + this.anim.punch);
      camera.rotateY(-state.recoilYaw);
      camera.updateMatrixWorld();
    }
    void back;

    // What the body does with its hands next frame (controllers.js)
    this.anim.raise += ((on && this.time < this.raisedUntil ? 1 : 0) - this.anim.raise) * Math.min(1, dt * 12);
    const punching = (this.time - this.punchedAt) / MELEE.thrown;
    this.controllerManager.weaponPose = this.unarmed ? {
      aim: 0, punch: punching < 1 ? punching : -1, hand: this.combo % 2 === 0 ? 1 : 0
    } : {
      aim: this.anim.raise,
      pitch: this.cameraSystem.personLook?.pitch ?? 0,
      long: this.weapons[this.current].model !== 'pistol',
      model: this.weapons[this.current].model,
      reload: isReloading(state, this.time) ? Math.min(1, Math.max(0, 1 - (state.reloadingUntil - this.time) / state.weapon.reload)) : -1,
      kick: this.anim.kick,
      draw: Math.max(0, 1 - (this.time - this.anim.switchAt) / SWITCH_SECONDS)
    };
    // Down for good in a match: the body stays where it fell
    const down = this.deadUntil === Infinity ? 3.5 : Math.max(0, 3.5 - (this.deadUntil - this.time));
    this.controllerManager.personDown = this.deadUntil ? down : -1;

    this.placeWeapons(dt, camera, player, entity, on);

    if (on) {
      this.fire(camera, player);
    }
    this.animatePickups();
    this.bailOut();
    this.slideEffects(player, entity);
    // A match goes on whatever the player is looking at; the open city's crews come only while they can be fought
    if (on || this.match) this.reinforce(player);
    if (!this.match?.arena && this.loot?.update(this.time, dt, player, (x, z) => this.inArena(x, z)) === 'announce') {
      this.say(t('shooter.supplyDrop'), 3);
    }
    this.updateCrew(dt, player, this.controllerManager.activeMode === 'car');
    this.ramPlayers();
    this.rodeFrom = this.controllerManager.activeMode === 'person' ? null : { x: player.x, z: player.z };
    this.keepApart(player);
    this.updatePolice(dt);
    this.updateVehicles(dt, player);
    this.updateExplosions(dt);
    this.poseCrew(dt, player);
    this.seated.update(this.sitters(player));

    camera.getWorldDirection(_forward);
    this.feedback.update(this.time, _forward, player);
    this.effects.update(dt);
    this.root.updateMatrixWorld(true);
    this.renderHud(on);
  }
}

Object.assign(Shooter.prototype, policeMethods, cabinMethods);

export { HELI_BOT, Shooter };
