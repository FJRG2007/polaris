import { t } from '../i18n.js';
import * as THREE from 'three/webgpu';
import { falloff, lineOfSight, resolveShot } from './hit-resolution.js';
import { addAmmo, createWeaponState, currentSpread, isReloading, pullTrigger, recoverRecoil, startReload } from './weapons.js';
import {
  AI, coolWanted, createCrewMember, createWanted, damageMember, raiseWanted, stars, think
} from './combat-ai.js';
import { WEAPON_POINTS, createWeaponModel } from './weapon-models.js';
import { ShotEffects, surfaceNormal } from './shot-effects.js';
import { PersonCrowd, PersonRig } from '../characters/pedestrians.js';

// js/shooter.js
// The GTA-style shooter on top of the city: on foot (and from the driver's seat) the player aims with the right
// mouse button or the left trigger (the camera moves over the shoulder and narrows), fires with the left button or
// the right trigger, reloads with R and switches weapon with the wheel or G. Shots are hitscan from the crosshair
// (weapons.js), stop at the first building (hit-resolution.js) and hurt crews by body part. Crews patrol, hear and
// see, fight, take cover and search (combat-ai.js); the wanted level brings more of them. Gunshots are synthesized
// with WebAudio, so nothing is downloaded.
// The weapons are models (weapon-models.js): in the hand in third person, on the screen in first person. Flashes,
// tracers, sparks and bullet holes are pooled (shot-effects.js).

import { bindings, canonical, nextState } from '../input/keybindings.js';
const EYE = 1.6;
const NEAR_RADIUS = 160;
const PLAYER_HEALTH = 100;
const SENSE_INTERVAL = 0.2;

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

// The first-person weapon is drawn this much smaller and nearer: it looks the same size and never reaches a wall
const VIEW_SCALE = 0.4;
const SWITCH_SECONDS = 0.25;

function crewMaterial(color, emissive = 0x000000) {
  return new THREE.MeshStandardNodeMaterial({ color, roughness: 0.7, metalness: 0.05, emissive });
}

// Enough for the highest wanted level and the bodies still lying about
const MAX_CREW_DRAWN = 24;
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
   */
  constructor({ scene, cameraSystem, controllerManager, colliders, canvas, damage, soundOn, theme, mode, quality = 'high' }) {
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
    this.soundOn = soundOn;
    this.root = new THREE.Group();
    this.root.name = 'Shooter';
    scene.add(this.root);

    this.current = this.order[0];
    this.inventory = { [this.current]: createWeaponState(this.weapons[this.current]) };
    this.health = PLAYER_HEALTH;
    this.lastHurtAt = -Infinity;
    this.hurt = 0;
    this.deadUntil = 0;
    this.wanted = createWanted();
    this.crew = [];
    this.nextCrewId = 1;
    this.nextSpawnAt = 4;
    this.senseTimer = 0;
    this.heardShotAt = null;
    this.pickups = [];
    this.time = 0;
    this.input = { fire: false, aim: false, padFire: false, padAim: false, touchFire: false, touchAim: false };
    this.pad = null; // () => the pad in use, the paired phone's included (main.js)
    this.padWas = { reload: false, weapon: false };
    this.audio = null;

    this.materials = {
      marker: new THREE.MeshBasicNodeMaterial({ color: 0xff4438 }),
      pickup: crewMaterial(0x203040, 0x2aa8ff),
      // Added onto the street, so it glows at any hour
      glow: new THREE.MeshBasicNodeMaterial({ color: 0x3fb8ff, transparent: true, opacity: 0.4, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })
    };
    this.geometry = {
      // Over a crew member's head, so they are told apart from the crowd at a distance
      marker: new THREE.ConeGeometry(0.08, 0.15, 4).rotateX(Math.PI),
      pickup: new THREE.CylinderGeometry(0.4, 0.4, 0.03, 16),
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
    // The crews are people, drawn and animated like the rest of the city's
    this.crewCrowd = new PersonCrowd(MAX_CREW_DRAWN, { farDistance: 40, outline: true });
    this.root.add(...this.crewCrowd.meshes);
    // Animation: the kick of the last shot, the walk's phase, the sway behind a turning view, the draw of a weapon
    this.anim = { kick: 0, punch: 0, bob: 0, stride: 0, swayX: 0, swayY: 0, aim: 0, raise: 0, switchAt: -1, shown: null, yaw: 0, pitch: 0 };
    this.raisedUntil = 0; // the weapon stays up a moment after the last shot
    this.reloadSoundFor = 0;

    this.buildHud();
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
      <div style="position:absolute;right:24px;top:84px;text-align:right;min-width:0;max-width:40vw">
        <div data-x="stars" style="font-size:22px;letter-spacing:2px"></div>
        <div data-x="weapon" style="margin-top:6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"></div>
        <div data-x="ammo" style="font-size:26px;font-variant-numeric:tabular-nums"></div>
        <div style="margin-top:6px;width:160px;height:6px;background:rgba(255,255,255,.2);border-radius:3px;margin-left:auto">
          <div data-x="health" style="height:100%;border-radius:3px;transform-origin:left"></div>
        </div>
      </div>
      <div data-x="look" style="position:absolute;left:50%;top:58%;transform:translateX(-50%);max-width:90vw;text-align:center;display:none"></div>
      <div data-x="message" style="position:absolute;left:50%;top:38%;transform:translateX(-50%);font-size:40px;letter-spacing:1px;opacity:0;max-width:90vw;text-align:center"></div>
      <div data-x="hint" style="position:absolute;left:50%;bottom:150px;transform:translateX(-50%);font-size:13px;opacity:.85;max-width:90vw;text-align:center"></div>`;
    document.body.appendChild(hud);
    this.hud = Object.fromEntries([...hud.querySelectorAll('[data-x]')].map((el) => [el.dataset.x, el]));
    this.hudRoot = hud;
    this.hud.stars.style.color = this.theme.hud.stars;
    this.hud.health.style.background = this.theme.hud.health;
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
    if (!enabled) return;
    const state = this.inventory[this.current];
    const level = stars(this.wanted);
    this.hud.stars.textContent = '★'.repeat(level) + '☆'.repeat(5 - level);
    this.hud.stars.setAttribute('aria-label', t('shooter.wanted', { level }));
    this.hud.weapon.textContent = t(`shooter.weapons.${this.current}`);
    this.hud.ammo.textContent = isReloading(state, this.time) ? t('shooter.reloading') : `${state.magazine} / ${state.reserve}`;
    this.hud.health.style.transform = `scaleX(${Math.max(0, this.health) / PLAYER_HEALTH})`;
    this.hud.health.style.background = this.health < 35 ? '#ef4444' : this.theme.hud.health;
    this.renderCrosshair(state);
    this.hud.look.style.display = document.body.dataset.input !== 'gamepad' && this.cameraSystem.needsLock?.() ? '' : 'none';
    if (this.time > this.messageUntil) this.hud.message.style.opacity = '0';
    if (this.time > this.hintUntil) this.hud.hint.style.opacity = '0';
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
      // An unlocked click on the city takes the mouse and fires nothing (cameras.js)
      if (code === 'Mouse0' && document.pointerLockElement !== canvas && !this.input.aim) return;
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
      if (code) this.press(code, true);
    });
    window.addEventListener('keyup', (e) => {
      const code = canonical(e.code);
      if (code === 'Mouse0' || code === 'Mouse2') this.press(code, false);
    });
  }

  /** A weapon action by its default code, from whichever key or button it is bound to. */
  press(code, down) {
    if (code === 'Mouse0') this.input.fire = down && this.enabled();
    else if (code === 'Mouse2') this.input.aim = nextState(bindings.modes.aim, this.input.aim, down);
    else if (!down || !this.enabled()) return;
    else if (code === 'KeyR') startReload(this.inventory[this.current], this.time);
    else if (code === 'KeyG') this.cycle(1);
    else if (/^Digit[1-4]$/.test(code)) this.equip(this.order[Number(code.slice(5)) - 1]);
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
    if (reload && !this.padWas.reload) startReload(this.inventory[this.current], this.time);
    if (step && !this.padWas.weapon) this.cycle(step);
    this.padWas = { reload, weapon: Boolean(step) };
  }

  /** A shooting button on the screen pressed or let go (touch-controls.js). */
  touch(action, down) {
    if (action === 'fire') this.input.touchFire = down;
    else if (action === 'aim') this.input.touchAim = down;
    else if (down && this.enabled()) {
      if (action === 'reload') startReload(this.inventory[this.current], this.time);
      else if (action === 'weapon') this.cycle(1);
    }
  }

  cycle(step) {
    const owned = this.order.filter((id) => this.inventory[id]);
    this.equip(owned[(owned.indexOf(this.current) + step + owned.length) % owned.length]);
  }

  /** Takes a carried weapon in hand; a reload left half done is given up. */
  equip(id) {
    if (!this.inventory[id] || id === this.current) return;
    this.inventory[this.current].reloadingUntil = 0;
    this.current = id;
  }

  enabled() {
    const mode = this.controllerManager.activeMode;
    return (mode === 'person' || mode === 'car') && this.cameraSystem.getActivePreset?.().category !== 'scenic';
  }

  isAiming() {
    return this.input.aim || this.input.padAim || this.input.touchAim;
  }

  // Sound: a noise crack through a band-pass plus a falling low thump

  audioContext() {
    if (!this.soundOn()) return null;
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) return null;
    if (!this.audio) {
      const context = new Context();
      const length = Math.floor(context.sampleRate * 0.35);
      const noise = context.createBuffer(1, length, context.sampleRate);
      const data = noise.getChannelData(0);
      for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length) ** 2;
      this.audio = { context, noise };
    }
    if (this.audio.context.state === 'suspended') this.audio.context.resume().catch(() => {});
    return this.audio;
  }

  /** A short mechanical tick: the reload's two clicks and the hit marker's. */
  click(frequency, delay = 0, volume = 0.12) {
    const audio = this.audioContext();
    if (!audio) return;
    const { context } = audio;
    const at = context.currentTime + delay;
    const tone = context.createOscillator();
    tone.type = 'square';
    tone.frequency.value = frequency;
    const gain = context.createGain();
    gain.gain.setValueAtTime(volume, at);
    gain.gain.exponentialRampToValueAtTime(0.001, at + 0.04);
    tone.connect(gain).connect(context.destination);
    tone.start(at);
    tone.stop(at + 0.05);
  }

  sound(kind, volume = 1) {
    if (volume < 0.02) return;
    const audio = this.audioContext();
    if (!audio) return;
    const { context, noise } = audio;
    const now = context.currentTime;
    const heavy = kind === 'shotgun' || kind === 'rifle';
    const out = context.createGain();
    out.gain.setValueAtTime(0.5 * volume, now);
    out.gain.exponentialRampToValueAtTime(0.001, now + (heavy ? 0.45 : 0.25));
    out.connect(context.destination);
    const crack = context.createBufferSource();
    crack.buffer = noise;
    const band = context.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = this.theme.gunTones[kind];
    band.Q.value = 0.7;
    crack.connect(band).connect(out);
    crack.start(now);
    // The sharp snap on top of the body of the shot
    const snap = context.createBufferSource();
    snap.buffer = noise;
    const high = context.createBiquadFilter();
    high.type = 'highpass';
    high.frequency.value = 4000;
    const snapGain = context.createGain();
    snapGain.gain.setValueAtTime(0.35 * volume, now);
    snapGain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
    snap.connect(high).connect(snapGain).connect(context.destination);
    snap.start(now);
    snap.stop(now + 0.06);
    const thump = context.createOscillator();
    thump.frequency.setValueAtTime(heavy ? 140 : 180, now);
    thump.frequency.exponentialRampToValueAtTime(40, now + 0.15);
    const thumpGain = context.createGain();
    thumpGain.gain.setValueAtTime(0.6 * volume, now);
    thumpGain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    thump.connect(thumpGain).connect(context.destination);
    thump.start(now);
    thump.stop(now + 0.2);
  }

  // Crew

  spawnCrew(player) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const angle = Math.random() * Math.PI * 2;
      const distance = 35 + Math.random() * 30;
      const x = player.x + Math.sin(angle) * distance;
      const z = player.z + Math.cos(angle) * distance;
      if (this.blocked(x, z)) continue;
      const member = createCrewMember(this.nextCrewId++, x, z);
      const [first, ...rest] = this.theme.crewWeapons;
      member.weapon = rest.length && Math.random() < 0.3 ? rest[0] : first;
      member.y = this.groundAt(x, z);
      member.rig = new PersonRig({
        ...this.theme.characters.crew, seed: member.id * 1.618 + 0.7,
        scale: this.theme.characters.crew.scale + Math.random() * this.theme.characters.crew.scaleRange
      });
      member.group = new THREE.Group();
      member.marker = new THREE.Mesh(this.geometry.marker, this.materials.marker);
      member.marker.position.y = 2.25;
      member.gun = createWeaponModel(this.weapons[member.weapon].model);
      member.group.add(member.marker);
      this.root.add(member.gun); // held where the rig's hand is (poseCrew)
      member.group.position.set(x, member.y, z);
      this.root.add(member.group);
      this.crew.push(member);
      return;
    }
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
      const down = m.alive ? -1 : Math.min(this.time - m.downAt, DOWN_POSE_SECONDS);
      const dist = Math.hypot(player.x - m.x, player.z - m.z);
      const up = m.alive && m.state === 'engage' && m.sees ? 1 : 0;
      m.rig.aim += (up - m.rig.aim) * Math.min(1, dt * 7);
      m.rig.aimPitch = Math.atan2(player.y - m.y, Math.max(1, dist));
      m.rig.weapon = this.weapons[m.weapon].model;
      m.rig.longGun = m.rig.weapon !== 'pistol';
      m.rig.update(dt, m.x, m.z, m.heading, crewGround, this, 0, true, down);
      if (m.alive) m.rig.hold(m.gun);
      // The same size on screen however near, shrinking away once it would only be in the way
      const near = this.cameraSystem.camera.position.distanceTo(m.group.position);
      m.marker.scale.setScalar(Math.min(1, near / MARKER_FULL_AT) * Math.min(1, Math.max(0, (near - 4) / 2)));
      m.marker.visible = m.alive && near > 4;
      this.crewCrowd.add(m.rig, Math.hypot(m.x - player.x, m.z - player.z));
    }
    this.crewCrowd.end();
  }

  blocked(x, z) {
    for (const c of this.near) {
      if ((c.maxY ?? Infinity) > 1 && (c.minY ?? 0) < 1.5 && x > c.minX - 0.3 && x < c.maxX + 0.3 && z > c.minZ - 0.3 && z < c.maxZ + 0.3) return true;
    }
    return false;
  }

  hitTargets() {
    this.targets ??= [];
    this.targets.length = 0;
    for (const m of this.crew) {
      if (!m.alive) continue;
      m.spheres ??= {
        id: m.id, member: m, alive: true,
        parts: [{ part: 'head', radius: 0.17 }, { part: 'body', radius: 0.34 }, { part: 'legs', radius: 0.3 }]
      };
      const [head, body, legs] = m.spheres.parts;
      head.x = body.x = legs.x = m.x;
      head.z = body.z = legs.z = m.z;
      head.y = m.y + 1.66;
      body.y = m.y + 1.12;
      legs.y = m.y + 0.45;
      this.targets.push(m.spheres);
    }
    return this.targets;
  }

  // The player's shots

  fire(camera, player) {
    const state = this.inventory[this.current];
    const moving = Math.abs(this.controllerManager.getActiveEntity().speed ?? 0) > 0.5;
    const shot = pullTrigger(state, this.time, {
      down: (this.input.fire || this.input.padFire || this.input.touchFire) && this.deadUntil <= this.time,
      aiming: this.isAiming(),
      moving
    });
    if (!shot) return;
    if (shot.empty) {
      this.click(180, 0, 0.1);
      this.say(t('shooter.outOfAmmo'), 1.4);
      return;
    }
    const weapon = state.weapon;
    camera.getWorldDirection(_forward);
    _right.crossVectors(_forward, camera.up).normalize();
    _up.crossVectors(_right, _forward).normalize();
    // The ray leaves from the crosshair, starting level with the player so nothing behind them is hit
    _start.set(player.x - camera.position.x, player.y + EYE - camera.position.y, player.z - camera.position.z);
    const ahead = Math.max(0, _start.dot(_forward));
    _start.copy(camera.position).addScaledVector(_forward, ahead);
    const first = this.viewRoot.visible;
    const holder = first ? this.viewModels[weapon.id] : this.handModels[weapon.id];
    holder.updateWorldMatrix(true, false);
    holder.localToWorld(_muzzle.fromArray(WEAPON_POINTS[weapon.model].muzzle));
    holder.getWorldQuaternion(_facing);
    const targets = this.hitTargets();
    let hitSomeone = false;
    let downed = false;
    for (const pellet of shot.pellets) {
      _dir.copy(_forward).addScaledVector(_right, pellet.yaw).addScaledVector(_up, pellet.pitch).normalize();
      const hit = resolveShot(_start, _dir, weapon.range, this.near, targets);
      _end.set(hit.point.x, hit.point.y, hit.point.z);
      // The street stops a bullet's marks too: nothing stands under it
      const street = hit.kind !== 'target' && _end.y < player.y && _dir.y < 0 && _start.y > player.y;
      if (street) _end.copy(_start).addScaledVector(_dir, (player.y - _start.y) / _dir.y);
      this.effects.tracer(_muzzle, _end);
      // Holes only where the flat face is the real surface: turned and polygon footprints only spark
      // What the round struck, for a game or a later effect to react to
      if (hit.kind !== 'target') this.onImpact?.(_end, this.controllerManager.world?.surfaceAt(_end.x, _end.z));
      if (street) this.effects.impact(_end, _street, true);
      else if (hit.kind === 'world') {
        const box = hit.collider;
        this.effects.impact(_end, surfaceNormal(box, _end, _normal), !box.obb && !box.polygon);
      }
      if (hit.kind === 'target') {
        hitSomeone = true;
        this.effects.impact(_end, _normal.copy(_dir).negate());
        const member = hit.target.member;
        const amount = weapon.damage * hit.multiplier * falloff(hit.distance, weapon.range);
        member.lastSeen = { x: player.x, z: player.z };
        member.rig.hit(Math.atan2(_dir.x, _dir.z));
        if (member.state !== 'engage') member.state = 'engage';
        if (damageMember(member, amount)) {
          downed = true;
          this.takedown(member);
        } else raiseWanted(this.wanted, 'hit');
      }
    }
    if (hitSomeone) {
      this.hud.hit.style.opacity = '1';
      this.hud.hit.style.color = downed ? '#ff5a4a' : '#fff';
      this.hud.hit.style.transform = downed ? 'scale(1.4)' : 'scale(1)';
      this.hitMarkUntil = this.time + (downed ? 0.3 : 0.14);
      this.click(downed ? 900 : 1500, 0, 0.08);
    }
    const big = weapon.model === 'shotgun' || weapon.model === 'rifle';
    // In first person the flash is as small and near as the weapon it leaves
    this.effects.muzzle(_muzzle, _facing, (big ? 0.55 : 0.36) * (first ? VIEW_SCALE : 1));
    this.anim.kick = Math.min(1.5, this.anim.kick + (big ? 1 : 0.6));
    this.anim.punch = Math.min(0.03, this.anim.punch + weapon.recoil * 0.35);
    this.heardShotAt = { x: player.x, z: player.z };
    if (this.crew.some((m) => m.alive && Math.hypot(m.x - player.x, m.z - player.z) < AI.hearing)) raiseWanted(this.wanted, 'shot');
    this.sound(weapon.sound, 1);
  }

  takedown(member) {
    raiseWanted(this.wanted, 'takedown');
    member.downAt = this.time;
    member.rig.fallBack = member.rig.hitSide > 0; // shot in the back, they go down on their face
    member.gun.visible = member.marker.visible = false;
    member.removeAt = this.time + 8;
    // What they carried is left where they fell
    this.dropPickup(member.x + 0.6, member.z, member.weapon, this.groundAt(member.x + 0.6, member.z));
  }

  dropPickup(x, z, weapon, y) {
    const mesh = new THREE.Group();
    const model = createWeaponModel(this.weapons[weapon].model);
    model.scale.setScalar(1.6);
    const ring = new THREE.Mesh(this.geometry.pickup, this.materials.pickup);
    ring.position.y = -0.38;
    const glow = new THREE.Mesh(this.geometry.glow, this.materials.glow);
    glow.position.y = -0.3;
    mesh.add(model, ring, glow);
    mesh.position.set(x, y + 0.4, z);
    this.root.add(mesh);
    this.pickups.push({ x, z, y: mesh.position.y, weapon, mesh });
  }

  collectPickups(player) {
    for (let i = this.pickups.length - 1; i >= 0; i--) {
      const p = this.pickups[i];
      p.mesh.rotation.y += 0.04;
      p.mesh.position.y = p.y + 0.08 * Math.sin(this.time * 2.4 + p.x);
      if (Math.hypot(p.x - player.x, p.z - player.z) > 1.6 || this.controllerManager.activeMode !== 'person') continue;
      if (this.inventory[p.weapon]) addAmmo(this.inventory[p.weapon], this.weapons[p.weapon].magazine * 2);
      else this.inventory[p.weapon] = createWeaponState(this.weapons[p.weapon]);
      this.say(t('shooter.picked', { weapon: t(`shooter.weapons.${p.weapon}`) }), 1.6);
      this.root.remove(p.mesh);
      this.pickups.splice(i, 1);
    }
  }

  // The crews' turn

  updateCrew(dt, player, inCar) {
    this.senseTimer += dt;
    const sense = this.senseTimer >= SENSE_INTERVAL;
    if (sense) this.senseTimer = 0;
    const eye = { x: player.x, y: player.y + EYE, z: player.z };
    let engaged = false;
    for (const m of this.crew) {
      if (!m.alive) continue;
      const dx = player.x - m.x, dz = player.z - m.z;
      const distance = Math.hypot(dx, dz);
      if (sense) {
        m.sees = distance < AI.sight && lineOfSight({ x: m.x, y: m.y + EYE, z: m.z }, eye, this.near);
        const heard = this.heardShotAt && Math.hypot(this.heardShotAt.x - m.x, this.heardShotAt.z - m.z) < AI.hearing;
        think(m, { seesPlayer: m.sees, player, heardShotAt: heard ? this.heardShotAt : null }, SENSE_INTERVAL);
      }
      if (m.state === 'engage') engaged = true;
      // Moving: towards the target, keeping 12-25 m in a fight, away from the player in cover
      let goal = m.target;
      let speed = m.state === 'patrol' ? 1.4 : 3.6;
      if (m.state === 'patrol') {
        if (!m.patrol || Math.hypot(m.patrol.x - m.x, m.patrol.z - m.z) < 1) {
          m.patrol = { x: m.home.x + (Math.random() - 0.5) * 30, z: m.home.z + (Math.random() - 0.5) * 30 };
        }
        goal = m.patrol;
      } else if (m.state === 'engage' && distance < 14) {
        goal = null;
      } else if (m.state === 'cover') {
        goal = { x: m.x - dx, z: m.z - dz };
        speed = 4.2;
      }
      if (goal) {
        const gx = goal.x - m.x, gz = goal.z - m.z;
        const gl = Math.hypot(gx, gz);
        if (gl > 0.5) {
          const nx = m.x + (gx / gl) * speed * dt, nz = m.z + (gz / gl) * speed * dt;
          if (!this.blocked(nx, nz)) {
            m.x = nx;
            m.z = nz;
          } else if (m.state === 'patrol') {
            m.patrol = null;
          }
          m.heading = Math.atan2(gx, gz);
        }
      }
      if (m.state === 'engage' || m.state === 'cover') m.heading = Math.atan2(dx, dz);
      // Their fire: worse with distance, worse at a moving car
      if (m.state === 'engage' && m.sees && this.time >= m.nextShotAt && this.deadUntil <= this.time) {
        const weapon = this.weapons[m.weapon];
        m.nextShotAt = this.time + (1 / weapon.rate) * (2.2 + Math.random() * 1.5);
        const chance = Math.min(0.5, Math.max(0.08, 0.55 - distance / 110)) * (inCar ? 0.55 : 1);
        const from = _muzzle.copy(m.rig.gripPos);
        const hit = Math.random() < chance;
        const to = _end.set(player.x + (hit ? 0 : (Math.random() - 0.5) * 3), player.y + 1.2, player.z + (hit ? 0 : (Math.random() - 0.5) * 3));
        this.effects.tracer(from, to);
        this.sound(weapon.sound, Math.max(0, 1 - distance / 90) * 0.7);
        if (hit) {
          this.hurtPlayer(weapon.damage * 0.22 * (inCar ? 0.6 : 1));
          this.controllerManager.entities?.person?.rig?.hit(Math.atan2(dx, dz));
        }
      }
    }
    // Bodies are cleared after a while; crew too far behind are dropped
    for (let i = this.crew.length - 1; i >= 0; i--) {
      const m = this.crew[i];
      const far = Math.hypot(m.x - player.x, m.z - player.z) > NEAR_RADIUS;
      if ((!m.alive && this.time > m.removeAt) || far) {
        this.root.remove(m.group, m.gun);
        this.crew.splice(i, 1);
      }
    }
    coolWanted(this.wanted, dt, engaged);
    this.heardShotAt = null;
  }

  hurtPlayer(amount) {
    this.health -= amount;
    this.lastHurtAt = this.time;
    this.hurt = Math.min(1, this.hurt + amount / 30);
    if (this.health > 0) return;
    this.health = 0;
    this.deadUntil = this.time + 3.5;
    this.say(t('shooter.wasted'), 3.5);
  }

  respawn() {
    this.health = PLAYER_HEALTH;
    this.wanted = createWanted();
    for (const m of this.crew) this.root.remove(m.group, m.gun);
    this.crew = [];
    this.nextSpawnAt = this.time + 8;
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
      this.click(320, 0.1);
      this.click(520, Math.max(0.2, state.reloadingUntil - this.time - 0.15));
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
    this.playerGun.visible = onFoot && !first && !this.controllerManager.personHidden && this.deadUntil <= this.time;
    // Drawing, recoil and reloading are in the body's pose (weaponPose), so the hands go with the weapon
    if (rig) rig.hold(this.playerGun);

    this.viewRoot.visible = first && this.deadUntil <= this.time;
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
      -0.68 + anim.kick * 0.07
    );
    this.viewGun.rotation.set(anim.kick * 0.14 - draw * 0.8 + reload * 0.5, anim.swayX * still, reload * 0.6);
    this.viewRoot.updateMatrixWorld(true);
  }

  /** Once a frame while the city runs, after the camera has moved. */
  update(dt) {
    this.time += dt;
    const on = this.enabled();
    this.readPad();
    const entity = this.controllerManager.getActiveEntity();
    const camera = this.cameraSystem.camera;
    const player = { x: entity.position.x, y: this.controllerManager.activeMode === 'helicopter' ? 0 : entity.position.y, z: entity.position.z };
    if (this.time > this.nearRefreshAt) {
      this.nearRefreshAt = this.time + 1;
      this.near = this.colliders.filter((c) => c.maxX > player.x - NEAR_RADIUS && c.minX < player.x + NEAR_RADIUS
        && c.maxZ > player.z - NEAR_RADIUS && c.minZ < player.z + NEAR_RADIUS);
      if (this.pickups.length === 0 && on) {
        for (const id of this.theme.pickups) {
          const a = Math.random() * Math.PI * 2, d = 12 + Math.random() * 25;
          const x = player.x + Math.sin(a) * d, z = player.z + Math.cos(a) * d;
          if (!this.blocked(x, z)) this.dropPickup(x, z, id, this.groundAt(x, z));
        }
      }
    }

    if (this.deadUntil && this.time > this.deadUntil) {
      this.deadUntil = 0;
      this.respawn();
    }
    if (this.time - this.lastHurtAt > 5 && this.health > 0) this.health = Math.min(PLAYER_HEALTH, this.health + 8 * dt);
    this.hurt = Math.max(0, this.hurt - dt * 0.8);
    this.damage.value = Math.max(this.hurt, this.health < 35 ? (35 - this.health) / 70 : 0);

    // Over the shoulder and narrower while aiming on foot; recoil kicks the view and eases back
    // The body faces the view while aiming or firing (controllers.js)
    const firing = this.input.fire || this.input.padFire || this.input.touchFire;
    this.controllerManager.aiming = on && (this.isAiming() || firing);
    this.controllerManager.zoomAim = on && this.isAiming() && this.controllerManager.activeMode === 'person';
    if (on && (this.isAiming() || firing)) this.raisedUntil = this.time + 0.9;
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
    this.controllerManager.weaponPose = {
      aim: this.anim.raise,
      pitch: this.cameraSystem.personLook?.pitch ?? 0,
      long: this.weapons[this.current].model !== 'pistol',
      model: this.weapons[this.current].model,
      reload: isReloading(state, this.time) ? Math.min(1, Math.max(0, 1 - (state.reloadingUntil - this.time) / state.weapon.reload)) : -1,
      kick: this.anim.kick,
      draw: Math.max(0, 1 - (this.time - this.anim.switchAt) / SWITCH_SECONDS)
    };
    this.controllerManager.personDown = this.deadUntil ? Math.max(0, 3.5 - (this.deadUntil - this.time)) : -1;

    this.placeWeapons(dt, camera, player, entity, on);

    if (on) {
      this.fire(camera, player);
      this.collectPickups(player);
      if (this.time > this.nextSpawnAt) {
        this.nextSpawnAt = this.time + this.mode.spawnInterval;
        if (this.crew.filter((m) => m.alive).length < this.mode.budget(this)) this.spawnCrew(player);
      }
    }
    this.updateCrew(dt, player, this.controllerManager.activeMode === 'car');
    this.poseCrew(dt, player);

    if (this.hitMarkUntil && this.time > this.hitMarkUntil) this.hud.hit.style.opacity = '0';
    this.effects.update(dt);
    this.root.updateMatrixWorld(true);
    this.renderHud(on);
  }
}

export { Shooter };
