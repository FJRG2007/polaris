import * as THREE from 'three/webgpu';
import { hurtVehicle, impactDamage } from '../vehicles/damage.js';
import { CHARACTERS } from '../combat/define-weapons.js';
import { isTypingInField } from '../dom.js';
import { PersonCrowd, PersonRig } from '../characters/pedestrians.js';
import { BikeBoarding, CarBoarding } from '../characters/car-boarding.js';
import { FleeingDrivers } from '../characters/fleeing.js';
import { VehicleFleet, doorPoint } from '../vehicles/fleet.js';
import { HEADLIGHTS } from '../world/vehicle-lights.js';
import {
  HELI_CRUISE_SPEED, KEY_BINDINGS, PERSON_MOVE, approachVelocity, arrivalFor, cameraRelativeMove, createJumpState, createTurnSignal,
  heliTopSpeed, playerBrakeLamp, settleBody, signalTurn, slideVelocity, staysCrouched, startSlide, stepSlide, stepJump, stepTurbo, stepTurnSignal, toggleHazard,
  turnLamps, turnToward, wrapAngle
} from './player-rules.js';
import { bindings, canonical, nextState } from '../input/keybindings.js';
import { polygonContact } from '../world/building-collision.js';
import { MANTLE, findLedge, mantleAt } from './mantle.js';
import { FAR_RING_MAX, mapClamp, overlapsBodies, overlapsFootprints, placeArrival } from '../world/arrival-placement.js';

// Player models, animation and movement for walking, driving, cycling and flying.

const groundCollider = { type: 'ground' };
// Faster than this (m/s) nobody steps out, nor higher than this above the ground (m)

const EXIT_HEIGHT = 1.2;
// Where a helicopter's cockpit seat sits, against the one a car's boarding is posed for
const HELI_SEAT = new THREE.Vector3(0.1, 0.35, 1.3);

function driveSpeed(speed, throttle, dt, drive) {
  // Turning can project tiny sideways motion back into speed after braking to zero.
  // Treat a crawl as stopped when changing direction, so this cannot hold the brakes forever.
  if (speed * throttle < 0 && Math.abs(speed) < 0.05) speed = 0;
  const braking = speed * throttle < 0;
  const magnitude = Math.abs(speed);
  // Extra resistance on release gives a stronger slowdown while coasting.
  const deceleration = drive.rolling + (!throttle ? drive.coast : braking ? Math.abs(throttle) * drive.brake : 0);
  // Constant rolling resistance and quadratic air drag, without crossing zero or large-dt instability.
  const coasting = Math.max(0, magnitude - deceleration * dt) / (1 + drive.drag * magnitude * dt);
  if (!throttle || braking) return Math.sign(speed) * coasting;

  const limit = throttle < 0 ? drive.reverseSpeed : drive.speed;
  let acceleration = drive.acceleration;
  if (drive.powerSpeed) acceleration *= drive.powerSpeed / Math.max(drive.powerSpeed, magnitude);
  // Collision momentum above the powered limit decays naturally instead of being clamped.
  return Math.sign(throttle) * Math.min(Math.max(limit, coasting), coasting + Math.abs(throttle) * acceleration * dt);
}

// Walking surface for the player's pedestrian (its rig samples it around its feet)
const personGround = (controllers, x, z) => controllers.getGroundHeight(x, z, 'person');

function collisionBody(mode, radius, heading, margin = 0) {
  const car = mode === 'car';
  const sin = Math.sin(heading), cos = Math.cos(heading);
  const hx = 0.86 + margin, hz = 2.18 + margin;
  return {
    car, sin, cos, hx, hz, radius: radius + margin,
    extX: car ? Math.abs(cos) * hx + Math.abs(sin) * hz : radius + margin,
    extZ: car ? Math.abs(sin) * hx + Math.abs(cos) * hz : radius + margin,
    bottom: mode === 'helicopter' ? -0.25 : 0,
    top: mode === 'helicopter' ? 3.2 : car ? 1.8 : 1.9
  };
}

// Movement and teleports share exact footprint checks after rejecting distant bounds.
// Walking/cycling/flying use circles; cars use oriented rectangles.
function buildingContact(c, x, y, z, body, contact) {
  if (y + body.bottom >= c.maxY || y + body.top <= (c.minY ?? 0)) return false;
  if (x + body.extX <= c.minX || x - body.extX >= c.maxX || z + body.extZ <= c.minZ || z - body.extZ >= c.maxZ) return false;
  if (c.polygon) return polygonContact(c.polygon, x, z, body, contact);
  const o = c.obb;
  const cs = o ? o.cs : 1, sn = o ? o.sn : 0;
  const hx = o ? o.hx : (c.maxX - c.minX) * 0.5;
  const hz = o ? o.hz : (c.maxZ - c.minZ) * 0.5;
  const dx = x - (o ? o.cx : (c.minX + c.maxX) * 0.5);
  const dz = z - (o ? o.cz : (c.minZ + c.maxZ) * 0.5);
  const lx = dx * cs - dz * sn, lz = dx * sn + dz * cs;
  let nx = 0, nz = 0, depth = Infinity;
  if (body.car) {
    const ls = body.sin * cs - body.cos * sn, lc = body.sin * sn + body.cos * cs;
    for (let axis = 0; axis < 4; axis++) {
      const ax = axis === 0 ? 1 : axis === 1 ? 0 : axis === 2 ? lc : ls;
      const az = axis === 0 ? 0 : axis === 1 ? 1 : axis === 2 ? -ls : lc;
      const distance = lx * ax + lz * az;
      const overlap = hx * Math.abs(ax) + hz * Math.abs(az)
        + body.hx * Math.abs(ax * lc - az * ls) + body.hz * Math.abs(ax * ls + az * lc) - Math.abs(distance);
      if (overlap <= 0) return false;
      if (overlap < depth) {
        depth = overlap;
        const sign = distance <= 0 ? -1 : 1;
        nx = ax * sign; nz = az * sign;
      }
    }
  } else {
    const qx = lx - Math.max(-hx, Math.min(hx, lx));
    const qz = lz - Math.max(-hz, Math.min(hz, lz));
    const distance = Math.hypot(qx, qz);
    if (distance >= body.radius) return false;
    if (distance > 0) {
      nx = qx / distance; nz = qz / distance;
      depth = body.radius - distance;
    } else if (hx - Math.abs(lx) <= hz - Math.abs(lz)) {
      nx = lx <= 0 ? -1 : 1;
      depth = hx - Math.abs(lx) + body.radius;
    } else {
      nz = lz <= 0 ? -1 : 1;
      depth = hz - Math.abs(lz) + body.radius;
    }
  }
  if (contact) {
    contact.nx = nx * cs + nz * sn;
    contact.nz = -nx * sn + nz * cs;
    contact.depth = depth;
  }
  return true;
}


/** Which side of a body a point is on: 1 its +X, -1 the other. */
const sideOf = (body, point) =>
  (Math.cos(body.heading) * (point.x - body.position.x) - Math.sin(body.heading) * (point.z - body.position.z) < 0 ? -1 : 1);

/**
 * The player's bodies: on foot and in the world's vehicles. The world (world/define-world.js) says where the ground is,
 * where bodies start and which vehicles there are.
 */
class PlayerController {
  constructor(scene, colliders, world, character = CHARACTERS.player) {
    this.world = world;
    this.character = character;
    this.scene = scene;
    this.colliders = colliders;
    this._colliderCells = null; // built on first use, see nearColliders()
    this.activeMode = world.startMode; // 'person' | 'car' | 'cyclist' | 'helicopter'

    this.keys = {
      forward: false,
      backward: false,
      left: false,
      right: false,
      up: false,
      down: false,
      turbo: false,
      handbrake: false
    };

    this.entities = { person: this.createPersonEntity() };
    for (const [mode, vehicle] of Object.entries(world.vehicles)) this.entities[mode] = vehicle.create(this);

    Object.values(this.entities).forEach((ent) => {
      // Parked bodies are never stepped, so they start on the ground rather than at the height they were built at
      if (ent.type !== 'helicopter') {
        ent.position.y = this.getGroundHeight(ent.position.x, ent.position.z);
        ent.mesh?.position.copy(ent.position);
      }
      // Where a body goes back to if its very first state is not finite (settleBodies)
      ent._spawn = { x: ent.position.x, y: ent.position.y, z: ent.position.z, heading: ent.heading };
      if (ent.mesh) {
        ent.mesh.traverse((child) => {
          if (
            child.isMesh &&
            !child.material?.isMeshBasicNodeMaterial &&
            child.material?.type !== 'MeshBasicNodeMaterial' &&
            !child.material?.transparent
          ) {
            child.castShadow = true;
            child.receiveShadow = true;
          }
        });
      }
    });

    this.fleet = new VehicleFleet(this);
    this.fleeing = new FleeingDrivers(this);
    this._boardings = new Map();
    this.riding = null; // { id, seat } while a passenger in somebody else's vehicle

    this.bindKeyboard();
  }

  /** Puts a vehicle's body at (x, z), at rest, without the player going with it. */
  moveBody(mode, x, z, heading) {
    const ent = this.entities[mode];
    ent.position.set(x, this.getGroundHeight(x, z) + (mode === 'helicopter' ? 0.25 : 0), z);
    ent.heading = heading;
    this.stopBody(ent);
    ent.mesh.position.copy(ent.position);
    ent.mesh.rotation.y = heading;
    ent.mesh.updateMatrixWorld(true);
  }

  stopBody(ent) {
    for (const field of ['speed', 'vx', 'vz', 'angularVel', 'steerAngle', 'verticalSpeed', 'turbo', 'pitchAngle', 'rollAngle', 'leanAngle']) {
      if (field in ent) ent[field] = 0;
    }
    ent.tiltPivot?.rotation.set(0, 0, 0);
    ent.leanPivot?.rotation.set(0, 0, 0);
    ent.turnSignal = null;
    ent.carState?.value.set(0, 0, 0, 0);
  }

  /** Why the player cannot step out right now: 'airborne', or null. */
  exitBlocked() {
    const ent = this.getActiveEntity();
    const height = ent.position.y - this.getGroundHeight(ent.position.x, ent.position.z);
    if (this.activeMode === 'helicopter' && height > EXIT_HEIGHT) return 'airborne';
    // A car or a bike can be jumped from at any speed, at a price (combat/shooter-cabin.js)
    return null;
  }

  /** Moves a standing person out of whatever solid they are in. */
  pushOut(pos, radius) {
    const mode = this.activeMode;
    this.activeMode = 'person';
    this.resolveHorizontalCollision(pos, radius);
    this.activeMode = mode;
  }

  /** Whether a person fits standing at (x, z). */
  personFits(x, z) {
    const at = { x, y: this.getGroundHeight(x, z), z };
    this.pushOut(at, 0.48);
    return Math.hypot(at.x - x, at.z - z) < 0.02;
  }

  /** Beside a vehicle's doors, the driver's first, else the nearest clear spot around it. */
  placeBeside(mode) {
    const ent = this.entities[mode];
    const body = { x: ent.position.x, z: ent.position.z, heading: ent.heading };
    const { doors } = this.world.vehicles[mode];
    for (const door of doors) {
      const point = doorPoint(body, door);
      if (this.personFits(point.x, point.z)) return { ...point, door };
    }
    for (let radius = 2.4; radius <= 12; radius += 1.2) {
      for (let i = 0; i < 16; i++) {
        const angle = body.heading + Math.PI / 2 + (i * Math.PI) / 8;
        const point = { x: body.x + Math.sin(angle) * radius, z: body.z + Math.cos(angle) * radius };
        if (this.personFits(point.x, point.z)) return { ...point, door: null };
      }
    }
    return { ...doorPoint(body, doors[0]), door: null };
  }

  /** The scene of getting into or out of `mode`'s body; `side` is the one a bicycle is got on from (1: its +X). */
  board(mode, entering, side = 1) {
    const ent = this.entities[mode];
    const { kind } = this.world.vehicles[mode];
    if (kind === 'bike' && !ent.bikeFrame) return;
    let scene = this._boardings.get(mode);
    if (!scene) {
      let anchor = ent.mesh;
      if (kind === 'heli') {
        anchor = new THREE.Object3D();
        anchor.position.copy(HELI_SEAT);
        ent.mesh.add(anchor);
      }
      scene = kind === 'bike' ? new BikeBoarding(ent) : new CarBoarding(ent, { anchor, door: kind === 'car' });
      this._boardings.set(mode, scene);
    }
    this.boarding = scene;
    scene.start(entering, side);
  }

  /** The driver of a car about to be taken gets out and runs. */
  driverFlees(car) {
    // A map with a crowd gives the driver to it (`ejectDriver`); otherwise they only run off
    if (!this.ejectDriver?.(car, this.entities.person.position)) this.fleeing.start(car, this.entities.person.position);
  }

  setCollisionListener(listener) {
    this._collisionListener = typeof listener === 'function' ? listener : null;
    this._collisionEvent ??= { a: null, b: null, kind: '', x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, speed: 0 };
  }

  // Reuse one synchronous event; consumers must copy retained fields. Normal points from b toward a.
  reportCollision(a, b, kind, x, y, z, nx, ny, nz, speed) {
    if (!this._collisionListener || speed <= 0.5) return;
    const event = this._collisionEvent;
    event.a = a; event.b = b; event.kind = kind;
    event.x = x; event.y = y; event.z = z;
    event.nx = nx; event.ny = ny; event.nz = nz; event.speed = speed;
    this._collisionListener(event);
  }

  bindKeyboard() {
    const actionsByCode = new Map(Object.entries(KEY_BINDINGS).flatMap(([action, codes]) => codes.map((code) => [code, action])));
    this._pressedCodes = new Set();
    this._keyboardKeys = {};
    this._touchKeys = {};
    this._gamepadKeys = {};

    const onKey = (e, isDown) => {
      // Ctrl arrives as the crouch's own code (keybindings.js)
      const code = canonical(e.code);
      if (!code) return;
      const action = actionsByCode.get(code);
      const typed = isDown && (e.metaKey || isTypingInField(e));
      // Held with Ctrl to crouch, a game key is not the browser's shortcut. Ctrl+W can only be kept in full screen,
      // where the host locks the keyboard
      if (isDown && !typed && e.ctrlKey && (action || code === 'KeyC')) e.preventDefault();
      if (code === 'KeyC' && !typed && !e.repeat) {
        if (bindings.modes.crouch === 'hold') this.setCrouch(isDown);
        else if (isDown) this.toggleCrouch();
      }
      // Space is also the handbrake
      if (code === 'Space' && !typed) {
        this._keyboardKeys.handbrake = isDown;
        this._blendInput('handbrake');
      }
      // A key pressed with Cmd is the system's shortcut, not a move
      if (!action || typed) return;
      // On foot a sprint may be switched on and off instead of held
      if (action === 'turbo' && this.activeMode === 'person' && bindings.modes.sprint === 'toggle') {
        this._sprintOn = nextState('toggle', this._sprintOn, isDown, e.repeat);
        this._keyboardKeys.turbo = this._sprintOn;
        this._blendInput('turbo');
        return;
      }
      if (isDown) this._pressedCodes.add(code);
      else this._pressedCodes.delete(code);
      // Releasing one binding must not cancel another key held for the same action.
      this._keyboardKeys[action] = KEY_BINDINGS[action].some((bound) => this._pressedCodes.has(bound));
      this._blendInput(action);
    };

    // Keys only reach the frame that has the focus, and the camera's drag cancels its pointerdown: any press in the
    // game hands it the keyboard, not just a press on one of its buttons
    window.addEventListener('pointerdown', () => window.focus(), { capture: true });
    window.addEventListener('keydown', (e) => onKey(e, true));
    window.addEventListener('keyup', (e) => onKey(e, false));
    window.addEventListener('blur', () => this.resetInput());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.resetInput();
    });
  }

  /** Crouches (held) or stands the player on foot. */
  setCrouch(on) {
    const p = this.entities.person;
    if (p && this.activeMode === 'person' && Boolean(p.crouching) !== on) this.toggleCrouch();
  }

  /** Crouches or stands the player on foot; nothing in a vehicle. */
  toggleCrouch() {
    if (this.activeMode !== 'person') return;
    const p = this.entities.person;
    p.crouching = !p.crouching;
    // A switched sprint ends with the crouch, so the next press of it stands up and runs
    if (p.crouching && this._sprintOn) {
      this._sprintOn = false;
      this._keyboardKeys.turbo = false;
      this._blendInput('turbo');
    }
    this._sprintHeld = Boolean(this.keys.turbo);
  }

  _blendInput(action) {
    const keyboard = this._keyboardKeys[action] || false;
    const touch = this._touchKeys[action] || false;
    const gamepad = this._gamepadKeys[action] || false;
    const strength = Math.max(keyboard, touch, gamepad);
    // Preserve digital button values while allowing either analog source to be strongest.
    this.keys[action] = keyboard === true || touch === true || gamepad === true ? true : strength || false;
  }

  _setAnalogInput(source, action, value) {
    if (!Object.hasOwn(this.keys, action)) return;
    const strength = Number(value);
    source[action] = typeof value === 'boolean' ? value : Number.isFinite(strength) ? Math.max(0, Math.min(1, strength)) : 0;
    this._blendInput(action);
  }

  setTouchInput(action, value) {
    this._setAnalogInput(this._touchKeys, action, value);
  }

  setGamepadInput(action, value) {
    this._setAnalogInput(this._gamepadKeys, action, value);
  }

  clearTouchInput() {
    this._touchKeys = {};
    for (const action of Object.keys(this.keys)) this._blendInput(action);
  }

  clearGamepadInput() {
    this._gamepadKeys = {};
    for (const action of Object.keys(this.keys)) this._blendInput(action);
  }

  resetInput() {
    this._sprintOn = false;
    this._pressedCodes.clear();
    this._keyboardKeys = {};
    this._touchKeys = {};
    this._gamepadKeys = {};
    for (const action of Object.keys(this.keys)) this.keys[action] = false;
  }

  /** `follow`: the player switched, so the new body arrives where they are (restoring a saved place does not). */
  setMode(mode, { follow = false, board = false } = {}) {
    if (!this.entities[mode]) return;
    const previous = this.entities[this.activeMode];
    const from = this.activeMode;
    const switching = follow && mode !== from;
    // Both bodies are settled first, so the new one never arrives at (or keeps) a NaN place
    this.settleBodies();
    this.activeMode = mode;
    this.boarding?.cancel();
    // The new body arrives where the player is, not where it was last left; where nothing is clear it stays put
    // Getting into a vehicle is going to where it stands, not fetching it
    const arrival = switching && !board ? arrivalFor(previous?.position && { ...previous.position, heading: previous.heading }, mode) : null;
    if (arrival) this.teleportActiveTo(arrival.x, arrival.z, arrival.heading, arrival.altitude, { preferLane: true });
    const active = this.entities[mode];
    if (active.mesh) active.mesh.visible = true;
    if (active.helmet) active.helmet.visible = true;
    if (mode === 'person') active._charHidden = false;
    else if (mode === 'cyclist') {
      active._riderHidden = false;
      active._posedX = NaN;
    }
    if (switching && from === 'person') {
      if (board) this.board(mode, true, sideOf(active, previous.position));
    } else if (switching && mode === 'person') {
      this.stepOut(from, active, board);
    }
    const car = this.entities.car;
    if (mode !== 'car' && car?.carState) {
      car.carState.value.set(0, 0, 0, 0); // brake, indicators & reverse off
      car.turnSignal = null;
    }
  }

  // Out beside the vehicle, facing the way it does, and the vehicle left at rest
  stepOut(from, person, board) {
    const vehicle = this.entities[from];
    this.stopBody(vehicle);
    const ground = this.getGroundHeight(vehicle.position.x, vehicle.position.z);
    vehicle.position.y = from === 'helicopter' ? ground + 0.25 : ground;
    const place = this.placeBeside(from);
    person.position.set(place.x, this.getGroundHeight(place.x, place.z, 'person'), place.z);
    person.heading = wrapAngle(vehicle.heading);
    person.vx = person.vz = person.speed = person.verticalVel = 0;
    person.rig.placed = false;
    if (!board || !place.door) return;
    // A car's scene is posed for the driver's door only; a bicycle is got off on either side
    const { kind, doors } = this.world.vehicles[from];
    if (kind === 'bike' || place.door === doors[0]) this.board(from, false, Math.sign(place.door[0]) || 1);
  }

  /**
   * Puts any body whose place or motion went non-finite back where it last was, at rest (settleBody), before its
   * transform, the camera or the HUD read it: a NaN there renders an empty view. Says which, once per body and field.
   */
  settleBodies() {
    for (const [mode, body] of Object.entries(this.entities)) {
      body._lastGood ??= {};
      const repaired = settleBody(body, body._lastGood, body._spawn);
      if (!repaired.length) continue;
      body._warned ??= new Set();
      const fresh = repaired.filter((field) => !body._warned.has(field));
      fresh.forEach((field) => body._warned.add(field));
      if (fresh.length) console.warn('[controllers] non-finite body state repaired', { mode, active: this.activeMode, fields: fresh });
    }
  }

  getActiveEntity() {
    return this.entities[this.activeMode];
  }

  /** The car's indicator stalk set by hand: 1 left, -1 right (the side already showing turns it off). Car only. */
  signalTurn(side) {
    const car = this.entities.car;
    if (this.activeMode !== 'car' || !car?.carState) return;
    signalTurn(car.turnSignal ??= createTurnSignal(), side);
  }

  /** The car's hazard lamps on or off. Car only. */
  toggleHazard() {
    const car = this.entities.car;
    if (this.activeMode !== 'car' || !car?.carState) return;
    toggleHazard(car.turnSignal ??= createTurnSignal());
  }

  /**
   * What arrivals keep clear of beyond the static colliders, set once the city is built: the road network's directed
   * edges (lanes to arrive on), the traffic's vehicles (`vehicles()` returns the live list) and street furniture
   * footprints (tree pits, kiosks, hydrants...).
   */
  setArrivalContext({ edges = [], vehicles = () => [], footprints = [] } = {}) {
    this._arrival = { edges, vehicles, footprints: footprints.filter((f) => !f.pedestrianOnly) };
  }

  /** `preferLane`: a car or bicycle arrives on the nearest clear lane, facing along it (a mode switch). */
  teleportActiveTo(x, z, heading = Math.PI, savedAltitude = null, { preferLane = false } = {}) {
    const ent = this.getActiveEntity();
    this.resetInput();
    if (!Number.isFinite(heading)) heading = ent.heading;
    const heli = this.activeMode === 'helicopter';
    const altitude = heli ? Math.max(0.25, Math.min(380, savedAltitude ?? Math.max(92, ent.position.y))) : 0;
    const destination = this.findTeleportPosition(x, z, heading, altitude, preferLane);
    if (destination && Number.isFinite(destination.x) && Number.isFinite(destination.z)) {
      ent.position.x = destination.x;
      ent.position.z = destination.z;
      ent.heading = heading = destination.heading ?? heading;
      ent.position.y = heli ? altitude : this.getGroundHeight(destination.x, destination.z, this.activeMode);
    }
    ent.speed = 0;
    if (this.activeMode === 'person') {
      ent.verticalVel = 0;
      ent.vx = 0;
      ent.vz = 0;
      ent.crouching = false;
      ent.crouch = ent.rig.crouch = 0;
      ent._charHidden = false;
      if (ent.mesh) ent.mesh.visible = true;
      ent.rig.reset(ent.position.x, ent.position.z, ent.heading, personGround, this);
      ent.crowd.begin();
      ent.crowd.add(ent.rig, 0);
      ent.crowd.end();
    } else if (this.activeMode === 'car') {
      ent.prevX = ent.position.x;
      ent.prevZ = ent.position.z;
      ent.vx = ent.vz = ent.angularVel = ent.steerAngle = 0;
      ent.pitchVel = ent.rollVel = ent.heaveY = ent.heaveVel = 0;
      ent.chassisPivot.rotation.x = ent.chassisPivot.rotation.z = 0;
      ent.chassisPivot.position.y = 0;
      ent.lastCollisionSpark = null;
      for (const wheel of ent.wheels) if (wheel.isFront) wheel.steerPivot.rotation.y = 0;
      if (ent.carState) ent.carState.value.set(0, 0, 0, 0);
      ent.turnSignal = null;
    } else if (this.activeMode === 'cyclist') {
      ent.leanAngle = ent.leanPivot.rotation.z = 0;
      ent._riderHidden = false;
      ent._posedX = NaN;
      if (ent.helmet) ent.helmet.visible = true;
    } else if (heli) {
      ent.verticalSpeed = ent.pitchAngle = ent.rollAngle = ent.turbo = 0;
      ent.tiltPivot.rotation.x = ent.tiltPivot.rotation.z = 0;
      ent.tiltPivot.position.y = 0;
    }
    this.settleBodies();
    ent.mesh.position.copy(ent.position);
    ent.mesh.rotation.y = ent.heading;
    return { x: ent.position.x, z: ent.position.z };
  }

  // Find a fully clear arrival before moving the player. Sequential collision pushes can leave a player trapped
  // between overlapping buildings, so test whole candidate footprints instead; retain the old position if none fits.
  findTeleportPosition(x, z, heading, altitude, preferLane = false) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
    const heli = this.activeMode === 'helicopter';
    const radius = heli ? 4.5 : this.activeMode === 'person' ? 0.48 : 0.65;
    const margin = heli ? 6000 : 0;
    const entity = this.getActiveEntity();
    // Conservative body cylinders, including the taxi's corners, bicycle wheels and helicopter tail/rotor.
    const body = { person: [0.48, 1.9], car: [2.4, 1.9], cyclist: [1.0, 1.9], helicopter: [6.2, 3.2] };
    const others = Object.values(this.entities).filter(e => e !== entity).map(e => ({
      x: e.position.x, z: e.position.z, radius: body[e.type][0],
      bottom: e.position.y - (e.type === 'helicopter' ? 0.7 : 0), top: e.position.y + body[e.type][1]
    }));
    const cameraBack = Math.cos(0.09) * entity.chaseDistance;
    const cameraUp = entity.chaseHeight + Math.sin(0.09) * entity.chaseDistance * 0.85;
    const clampPoint = mapClamp({
      bounds: this.world.bounds, margin, minZOffset: heli ? this.world.airMinZ : this.world.groundMinZ, shoreAt: heli ? null : this.world.shoreAt
    });
    const context = this._arrival;
    // Traffic as circles round each vehicle's centre (a bus's covers its length); only on the ground, and read once
    const traffic = heli && altitude > 8 ? [] : (context?.vehicles() || []).map((v) => ({ x: v.x, z: v.z, radius: v.bus ? 6.5 : 2.6 }));
    // Furniture within the search's reach only, so a long search stays a few milliseconds
    const span = FAR_RING_MAX + 64;
    const furniture = heli ? [] : (context?.footprints || []).filter((f) => f.maxX > x - span && f.minX < x + span && f.maxZ > z - span && f.minZ < z + span);
    const clear = (p, h) => {
      if (!p) return false;
      const sinH = Math.sin(h), cosH = Math.cos(h);
      const shape = collisionBody(this.activeMode, radius, h, 0.1);
      const reach = Math.max(shape.extX, shape.extZ);
      const footprint = Math.max(body[entity.type][0], 0.5);
      if (overlapsBodies(traffic, p.x, p.z, footprint)) return false;
      if (overlapsFootprints(furniture, p.x, p.z, footprint)) return false;
      const baseY = heli ? altitude : this.getGroundHeight(p.x, p.z, this.activeMode);
      // Keep other player models out of both the arrival and its default chase view. A corridor also prevents a
      // parked car between camera and character from hiding the character even when the camera itself is outside it.
      const viewTop = baseY + Math.max(body[entity.type][1], cameraUp);
      for (const other of others) {
        if (other.bottom > viewTop + 0.3 || other.top < baseY - (heli ? 0.7 : 0) - 0.3) continue;
        const dx = other.x - p.x, dz = other.z - p.z;
        const back = Math.max(0, Math.min(cameraBack, -dx * sinH - dz * cosH));
        if (Math.hypot(dx + sinH * back, dz + cosH * back) < other.radius + Math.max(body[entity.type][0], 0.5) + 0.1) return false;
      }
      for (const c of this.nearColliders(p.x, p.z, reach)) {
        if (buildingContact(c, p.x, baseY, p.z, shape)) return false;
      }
      return true;
    };
    // Lanes first for a road vehicle, then the spot itself, then widening rings (placeArrival); null keeps it in place
    return placeArrival({ x, z, heading, onRoad: preferLane && !heli && this.activeMode !== 'person', edges: context?.edges, clear, clamp: clampPoint });
  }

  // =========================================================================
  // 1. PERSON (SKINNED PEDESTRIAN WITH PLANTED-FOOTSTEP IK GAIT, see pedestrians.js)
  // =========================================================================
  createPersonEntity() {
    const root = new THREE.Group();
    root.name = 'PlayerPerson';

    // One skinned person, posed in world space every frame by its rig (walk, run, turn, jump)
    const crowd = new PersonCrowd(1, { farDistance: Infinity, outline: true });
    crowd.meshes.forEach((m) => this.scene.add(m));
    const rig = new PersonRig({ ...this.character });

    // Soft Under-Foot Contact Shadow (AO)
    const shadowGeo = new THREE.PlaneGeometry(0.95, 0.95);
    shadowGeo.rotateX(-Math.PI * 0.5);
    const pedShadow = new THREE.Mesh(shadowGeo, this.world.shadowMaterial());
    pedShadow.position.y = 0.02;
    pedShadow.renderOrder = 998;
    root.add(pedShadow);

    this.scene.add(root);

    return {
      type: 'person',
      mesh: root,
      crowd,
      rig,
      position: new THREE.Vector3(this.world.spawns.person.x, this.world.bounds.sidewalkHeight ?? 0, this.world.spawns.person.z),
      heading: 0,
      speed: 0,
      vx: 0,
      vz: 0,
      verticalVel: 0,
      cameraTargetOffset: new THREE.Vector3(0, 1.55, 0),
      // The arrival check keeps this much camera clear (findTeleportPosition); the on-foot rig is PERSON_CAMERA
      chaseDistance: 3.3,
      chaseHeight: 1.6
    };
  }

  // What every body stands on, on foot or on wheels: the surface drawn under it (lawn, plaza, median), else the
  // raised city block, else the road. The same answer for the player, the crews and the landing helicopter.
  // `mode` 'person' also stands them on whatever solid they have climbed onto.
  getGroundHeight(x, z, mode) {
    const ground = this.world.groundHeight(x, z);
    const feet = mode === 'person' ? this.entities?.person?.position.y : undefined;
    if (!(feet > ground + 0.3)) return ground;
    let top = ground;
    for (const c of this.solidsAt(x, z)) {
      if (c.maxY > top && c.maxY <= feet + 0.3 && this.standsOver(c, x, z, 0.2)) top = c.maxY;
    }
    return top;
  }

  /** The buildings and standing vehicles around (x, z); a list of its own, good until the next call. */
  solidsAt(x, z) {
    this._solids ??= [];
    this._solids.length = 0;
    for (const c of this.nearColliders(x, z, 1.5)) this._solids.push(c);
    for (const c of this.fleet?.colliders(x, z, 1.5) ?? []) this._solids.push(c);
    return this._solids;
  }

  /** Whether the footprint of `c` is within `radius` of (x, z), whatever its height. */
  standsOver(c, x, z, radius) {
    const body = { car: false, radius, extX: radius, extZ: radius, bottom: 0, top: Infinity };
    return buildingContact(c, x, (c.minY ?? 0), z, body, this._standing ??= { nx: 0, nz: 0, depth: 0 });
  }

  // Static colliders within `r` of (x, z), kept in their original order and indexed once into 48 m cells.
  nearColliders(x, z, r) {
    const CELL = 48;
    const key = (ix, iz) => (ix + 4096) * 8192 + (iz + 4096);
    if (!this._colliderCells) {
      this._colliderCells = new Map();
      this.colliders.forEach((c, i) => {
        c._order = i;
        for (let ix = Math.floor(c.minX / CELL); ix <= Math.floor(c.maxX / CELL); ix++) {
          for (let iz = Math.floor(c.minZ / CELL); iz <= Math.floor(c.maxZ / CELL); iz++) {
            const k = key(ix, iz);
            let list = this._colliderCells.get(k);
            if (!list) this._colliderCells.set(k, (list = []));
            list.push(c);
          }
        }
      });
      this._nearList = [];
      this._nearStamp = 0;
    }
    const out = this._nearList;
    out.length = 0;
    const stamp = ++this._nearStamp;
    for (let ix = Math.floor((x - r) / CELL); ix <= Math.floor((x + r) / CELL); ix++) {
      for (let iz = Math.floor((z - r) / CELL); iz <= Math.floor((z + r) / CELL); iz++) {
        const list = this._colliderCells.get(key(ix, iz));
        if (!list) continue;
        for (const c of list) {
          if (c._seen === stamp) continue;
          c._seen = stamp;
          out.push(c);
        }
      }
    }
    if (out.length > 1) out.sort((a, b) => a._order - b._order);
    return out;
  }

  /** A bicycle or helicopter run into something at `into` metres a second: hurt by it, and stopped short. */
  crash(vehicle, into) {
    const damage = impactDamage(into);
    if (!damage) return;
    hurtVehicle(vehicle, damage);
    vehicle.speed *= 0.4;
  }

  resolveHorizontalCollision(pos, radius, carEntity = null, entity = carEntity) {
    // The detailed island (the helicopter may roam out over the harbour & the boroughs)
    const heli = this.activeMode === 'helicopter';
    const m = heli ? 6000 : 0;
    const bounds = this.world.bounds;
    pos.x = Math.max(bounds.minX - m, Math.min(bounds.maxX + m, pos.x));
    pos.z = Math.max(bounds.minZ + (heli ? this.world.airMinZ : this.world.groundMinZ), Math.min(bounds.maxZ + m, pos.z));
    if (this.activeMode !== 'helicopter' && this.world.shoreAt) {
      const shore = this.world.shoreAt(pos.z);
      const minShoreX = shore.westX + 8.0;
      const maxShoreX = shore.eastX - 8.0;
      if (pos.x < minShoreX) {
        pos.x = minShoreX;
        if (carEntity && carEntity.speed) carEntity.speed *= 0.4;
      } else if (pos.x > maxShoreX) {
        pos.x = maxShoreX;
        if (carEntity && carEntity.speed) carEntity.speed *= 0.4;
      }
    }

    const body = collisionBody(this.activeMode, radius, carEntity ? carEntity.heading : 0);
    const { sin: sinH, cos: cosH, extX, extZ } = body;
    const contact = this._buildingContact ??= { nx: 0, nz: 0, depth: 0 };

    const reach = Math.max(extX, extZ) + 6;
    // Standing vehicles stop a body on the ground like any wall, without the crash
    for (const c of heli ? [] : this.fleet?.colliders(pos.x, pos.z, reach) ?? []) {
      if (!buildingContact(c, pos.x, pos.y, pos.z, body, contact)) continue;
      pos.x += contact.nx * contact.depth;
      pos.z += contact.nz * contact.depth;
      if (carEntity) {
        const into = -((sinH * carEntity.speed + (carEntity.vx || 0)) * contact.nx + (cosH * carEntity.speed + (carEntity.vz || 0)) * contact.nz);
        hurtVehicle(carEntity, impactDamage(into));
        carEntity.speed *= 0.6;
      } else if (entity?.speed) {
        this.crash(entity, -((Math.sin(entity.heading) * entity.speed) * contact.nx + (Math.cos(entity.heading) * entity.speed) * contact.nz));
      }
    }
    let gx = pos.x;
    let gz = pos.z;
    let near = this.nearColliders(gx, gz, reach);
    for (let i = 0; i < near.length; i++) {
      const c = near[i];
      if (buildingContact(c, pos.x, pos.y, pos.z, body, contact)) {
        const { nx, nz, depth } = contact;
        pos.x += nx * depth;
        pos.z += nz * depth;

        // A bicycle or a helicopter takes its knocks too (a car's are counted below)
        if (!carEntity && entity?.speed) {
          this.crash(entity, -((Math.sin(entity.heading) * entity.speed) * nx + (Math.cos(entity.heading) * entity.speed) * nz));
        }

        if (this._collisionListener && entity && entity.type !== 'person') {
          const sin = carEntity ? sinH : Math.sin(entity.heading);
          const cos = carEntity ? cosH : Math.cos(entity.heading);
          const approachSpeed = -((sin * entity.speed + (entity.vx || 0)) * nx + (cos * entity.speed + (entity.vz || 0)) * nz);
          const support = carEntity ? Math.abs(nx * cos - nz * sin) * 0.86 + Math.abs(nx * sin + nz * cos) * 2.18 : radius;
          this.reportCollision(entity, c, 'building', pos.x - nx * support, pos.y + (heli ? 1.1 : 0.56), pos.z - nz * support,
            nx, 0, nz, approachSpeed);
        }

        if (carEntity) {
          const totalVx = sinH * carEntity.speed + (carEntity.vx || 0);
          const totalVz = cosH * carEntity.speed + (carEntity.vz || 0);
          const vn = -(totalVx * nx + totalVz * nz);
          if (vn > 0.5) {
            hurtVehicle(carEntity, impactDamage(vn));
            const headOn = Math.abs(sinH * nx + cosH * nz);
            const sideDot = cosH * nx - sinH * nz;
            carEntity.vx = (carEntity.vx || 0) + nx * vn * 0.42;
            carEntity.vz = (carEntity.vz || 0) + nz * vn * 0.42;
            if (headOn > 0.72) {
              carEntity.speed = -carEntity.speed * 0.25;
            } else {
              carEntity.speed *= (1.0 - 0.62 * headOn);
              carEntity.angularVel = (carEntity.angularVel || 0) + sideDot * (sinH * nx + cosH * nz >= 0 ? -1 : 1) * Math.min(3.2, vn * 0.22);
            }
            carEntity.pitchVel = (carEntity.pitchVel || 0) + (sinH * nx + cosH * nz) * Math.min(14.0, vn) * 0.16;
            carEntity.rollVel = (carEntity.rollVel || 0) - sideDot * Math.min(14.0, vn) * 0.22;
            carEntity.heaveVel = (carEntity.heaveVel || 0) + Math.min(1.4, vn * 0.11);
            if (vn > 2.2) {
              carEntity.lastCollisionSpark = {
                x: pos.x - nx * extX * 0.92,
                y: 0.56,
                z: pos.z - nz * extZ * 0.92,
                nx,
                nz,
                speed: vn
              };
            }
          }
        }

        // A push that carried it far from where the candidates were gathered (dropped inside a building): gather
        // them again around where it is now, carrying on in the same order
        if (Math.abs(pos.x - gx) > 5 || Math.abs(pos.z - gz) > 5) {
          gx = pos.x;
          gz = pos.z;
          const order = c._order;
          near = this.nearColliders(gx, gz, reach);
          i = -1;
          while (i + 1 < near.length && near[i + 1]._order <= order) i++;
        }
      }
    }
  }

  // Pose the skinned characters once every entity has moved: the pedestrian's rig walks (or runs, turns, jumps) it to
  // where it now is, planting its feet on the ground; the cyclist sits on the bike, hands on the grips, feet on the
  // pedals, helmet on its head
  poseCharacters(dt, focusPos = null) {
    const focus = focusPos || this.getActiveEntity()?.position;
    const maxDistSq = 320 * 320;

    const p = this.entities.person;
    if (p) {
      const dx = focus ? p.position.x - focus.x : 0;
      const dz = focus ? p.position.z - focus.z : 0;
      if (this.activeMode === 'person' || (this.boarding?.active && dx * dx + dz * dz <= maxDistSq)) {
        p._charHidden = false;
        if (p.mesh) p.mesh.visible = true;
        const air = p.position.y - this.getGroundHeight(p.position.x, p.position.z, 'person');
        // Both hands are busy while getting on or off a vehicle
        const held = this.activeMode === 'person' && !this.boarding?.active ? this.weaponPose : null;
        p.rig.aim = held?.aim ?? 0;
        p.rig.aimPitch = held?.pitch ?? 0;
        p.rig.longGun = Boolean(held?.long);
        p.rig.weapon = held?.model ?? null;
        p.rig.reload = held?.reload ?? -1;
        p.rig.kick = held?.kick ?? 0;
        p.rig.draw = held?.draw ?? 0;
        p.rig.punch = held?.punch ?? -1;
        p.rig.punchHand = held?.hand ?? 1;
        const down = this.activeMode === 'person' ? this.personDown ?? -1 : -1;
        p.rig.fallBack = true;
        // At the car's door the rig is posed against the car instead (car-boarding.js)
        if (this.boarding?.active) this.boarding.pose(p.rig, dt);
        else p.rig.update(dt, p.position.x, p.position.z, p.heading, personGround, this, air > 0.02 ? air : 0, true, down);
        // Not drawn from inside its own head: first person, or the spring arm pulled in to the shoulder (cameras.js)
        const hidden = this.activeMode === 'person' && this.personHidden;
        if (p.mesh) p.mesh.visible = !hidden;
        p.crowd.begin();
        if (!hidden) p.crowd.add(p.rig, 0);
        p.crowd.end();
      } else if (!p._charHidden) {
        p.rig.placed = false;
        p.crowd.begin();
        p.crowd.end();
        if (p.crowd.updates > 2) {
          if (p.mesh) p.mesh.visible = false;
          p._charHidden = true;
        }
      }
    }

    const b = this.entities.cyclist;
    if (b) {
      const dx = focus ? b.position.x - focus.x : 0;
      const dz = focus ? b.position.z - focus.z : 0;
      // While it is being got on, the person is drawn by their own rig beside it
      if (this.activeMode === 'cyclist' && !this.boarding?.active) {
        if (b.helmet) b.helmet.visible = true;
        const moved =
          this.activeMode === 'cyclist' ||
          b._riderHidden ||
          b._posedX !== b.position.x ||
          b._posedY !== b.position.y ||
          b._posedZ !== b.position.z ||
          b._posedH !== b.heading ||
          b._posedLean !== b.leanAngle ||
          b._posedPedal !== b.pedalPhase;
        b._riderHidden = false;
        if (moved) {
          b.riderRig.ride(b.leanPivot, b.pedalPhase, b.bikeFrame);
          b.riderCrowd.begin();
          b.riderCrowd.add(b.riderRig, 0);
          b.riderCrowd.end();
          b.helmet.quaternion.copy(b.riderRig.headQuaternion);
          b.helmet.position.set(0, 0.175, -0.012).applyQuaternion(b.helmet.quaternion).add(b.riderRig.headPosition);
          b._posedX = b.position.x;
          b._posedY = b.position.y;
          b._posedZ = b.position.z;
          b._posedH = b.heading;
          b._posedLean = b.leanAngle;
          b._posedPedal = b.pedalPhase;
        }
      } else if (!b._riderHidden) {
        b.riderCrowd.begin();
        b.riderCrowd.end();
        if (b.riderCrowd.updates > 2) {
          if (b.helmet) b.helmet.visible = false;
          b._riderHidden = true;
          b._posedX = NaN;
        }
      }
    }
  }

  update(dt, elapsed, focusPos = null) {
    const heli = this.entities.helicopter;
    if (heli && this.activeMode === 'helicopter') {
      heli.mainRotorPivot.rotation.y += dt * 24.0;
      heli.tailRotorPivot.rotation.x += dt * 32.0;
    }

    if (this.activeMode === 'person') {
      this.updatePerson(dt, elapsed);
    } else {
      // In a vehicle the player goes where it goes
      const p = this.entities.person;
      const at = this.getActiveEntity().position;
      p.speed = p.vx = p.vz = p.verticalVel = 0;
      p.crouching = false;
      p.crouch = 0;
      if (p.rig) p.rig.crouch = 0;
      p.position.set(at.x, at.y, at.z);
    }

    // A passenger's vehicle goes where its driver takes it (net/shared-world.js)
    if (this.riding) {
      // Nothing to drive
    } else if (this.activeMode === 'car') {
      this.updateCar(dt, elapsed);
    } else if (this.activeMode === 'cyclist') {
      this.updateCyclist(dt, elapsed);
    } else if (this.activeMode === 'helicopter') {
      this.updateHelicopter(dt, elapsed);
    }

    this.settleBodies();
    for (const key of Object.keys(this.entities)) {
      const e = this.entities[key];
      e.mesh.position.copy(e.position);
      e.mesh.rotation.y = e.heading;
    }

    // Modulate clustered vehicle & bike lights by time of day (off during Midday & Golden Hour; fade in at Dusk & Night)
    const glow = this.world.glow();
    const beamScale = Math.min(1.28, Math.max(0.0, (glow - 0.60) * 1.45));
    const car = this.entities.car;
    if (car?.headLights) {
      for (const spot of car.headLights) {
        // Accelerating does not change the headlamp output or range.
        spot.intensity = HEADLIGHTS.intensity * beamScale;
      }
    }
    const bike = this.entities.cyclist;
    if (bike?.headLight) {
      const bikeActive = this.activeMode === 'cyclist';
      bike.headLight.intensity = bikeActive ? 115 * beamScale : 0;
    }

    this.fleet.update(dt, this.getActiveEntity().position);
    this.fleeing.update(dt);
    this.poseCharacters(dt, focusPos);
  }

  // On foot, as in GTA or Fortnite: WASD and the stick move relative to the camera (viewYaw, set by cameras.js each
  // frame) and the body swings round to face where it goes, or keeps facing the view in first person. The velocity
  // eases in and out (player-rules.js PERSON_MOVE), Shift or L3 sprints, and a jump has coyote time and a buffer.
  updatePerson(dt) {
    const p = this.entities.person;
    if (!(dt > 0)) return;
    const k = this.keys;
    const yaw = Number.isFinite(this.viewYaw) ? this.viewYaw : p.heading;
    const move = cameraRelativeMove(Number(k.forward || 0) - Number(k.backward || 0), Number(k.right || 0) - Number(k.left || 0), yaw);
    const jumpPressed = Boolean(k.up) && !this._jumpDown;
    this._jumpDown = Boolean(k.up);
    if (p.mantle) {
      this.climb(p, dt);
      return;
    }
    // Sprinting stands up; aiming or firing (shooter.js sets `aiming`) holds the pace to a run
    const sprinting = Boolean(k.turbo) && move.amount > 0.05;
    if (!k.turbo) this._sprintHeld = false;
    // Taken since the last frame with the sprint down, however the two presses arrived: the sprint does not undo it
    if (p.crouching && !p.wasCrouching && k.turbo) this._sprintHeld = true;
    p.crouching = staysCrouched(p.crouching, sprinting, this._sprintHeld);
    const top = p.crouching ? PERSON_MOVE.crouch : k.turbo && !this.aiming ? PERSON_MOVE.sprint : PERSON_MOVE.run;
    p.crouch = (p.crouch || 0) + (Number(Boolean(p.crouching)) - (p.crouch || 0)) * (1 - Math.exp(-PERSON_MOVE.crouchRate * dt));
    if (p.rig) p.rig.crouch = p.crouch;

    const groundBefore = this.getGroundHeight(p.position.x, p.position.z, 'person');
    const grounded = p.position.y <= groundBefore + 0.02 && p.verticalVel <= 0;
    const rate = (move.amount > 0 ? PERSON_MOVE.accel : PERSON_MOVE.decel) * (grounded ? 1 : PERSON_MOVE.airControl);
    // Crouching out of a sprint slides; standing up or leaving the ground ends it
    const fresh = p.crouching && !p.wasCrouching;
    p.wasCrouching = p.crouching;
    // A kerb or a step down does not end a slide, a jump or a drop does
    if (!p.crouching || p.verticalVel > 0 || p.position.y > groundBefore + 0.35) p.sliding = false;
    let v = null;
    if (fresh && grounded) {
      v = startSlide(p.vx || 0, p.vz || 0);
      p.sliding = Boolean(v);
    } else if (p.sliding) {
      v = stepSlide(p.vx || 0, p.vz || 0, dt);
      p.sliding = Boolean(v);
    }
    if (p.rig) p.rig.slide = p.sliding ? 1 : 0;
    v ??= approachVelocity(p.vx || 0, p.vz || 0, move.x * move.amount * top, move.z * move.amount * top, rate, dt);
    p.vx = v.vx;
    p.vz = v.vz;
    p.speed = Math.hypot(p.vx, p.vz);

    if (this.personView === 'first') p.heading = yaw;
    else if (this.aiming) p.heading = turnToward(p.heading, yaw, dt, PERSON_MOVE.aimTurnRate, PERSON_MOVE.aimTurnRate);
    else if (move.amount > 0.05) p.heading = turnToward(p.heading, Math.atan2(move.x, move.z), dt);
    p.heading = wrapAngle(p.heading);

    const prevX = p.position.x, prevZ = p.position.z;
    p.position.x += p.vx * dt;
    p.position.z += p.vz * dt;
    this.resolveHorizontalCollision(p.position, 0.48);
    // A wall takes the speed into it, so the body slides along instead of pressing on with a run
    const slid = slideVelocity(p.vx, p.vz, p.position.x - prevX, p.position.z - prevZ, dt);
    p.vx = slid.vx;
    p.vz = slid.vz;
    p.speed = Math.hypot(p.vx, p.vz);

    const groundY = this.getGroundHeight(p.position.x, p.position.z, 'person');
    p.jump ??= createJumpState();
    // Jumping at a ledge, or holding jump on the way past one, climbs it
    if (jumpPressed || (k.up && !grounded)) {
      const heading = move.amount > 0.05 ? Math.atan2(move.x, move.z) : p.heading;
      const ledge = findLedge(p.position, { x: Math.sin(heading), z: Math.cos(heading) },
        (x, z) => this.solidsAt(x, z), (c, x, z, radius) => this.standsOver(c, x, z, radius));
      if (ledge) {
        const { x, y, z } = p.position;
        p.mantle = { from: { x, y, z }, to: ledge, t: 0 };
        p.heading = heading;
        p.crouching = p.sliding = false;
        return;
      }
    }
    if (stepJump(p.jump, grounded, !!k.up, dt)) {
      // Jumping from a crouch stands up first, as in most third-person games
      if (p.crouching) p.crouching = false;
      else p.verticalVel = PERSON_MOVE.jumpSpeed;
    }
    p.verticalVel -= PERSON_MOVE.gravity * dt;
    p.position.y += p.verticalVel * dt;
    if (p.position.y < groundY) {
      p.position.y = groundY;
      p.verticalVel = 0;
    }
  }

  climb(p, dt) {
    const m = p.mantle;
    m.t = Math.min(1, m.t + dt / MANTLE.seconds);
    const at = mantleAt(m.from, m.to, m.t);
    p.position.set(at.x, at.y, at.z);
    p.vx = p.vz = p.speed = p.verticalVel = 0;
    if (m.t >= 1) p.mantle = null;
  }

  updateCar(dt) {
    const drive = this.world.vehicles.car.handling;
    if (dt <= 0) return;
    const c = this.entities.car;

    let throttle = 0;
    if (this.keys.forward) throttle = this.keys.forward;
    else if (this.keys.backward) throttle = -this.keys.backward;

    const pulled = Number(this.keys.handbrake || 0);
    // The handbrake cuts the drive
    if (pulled) throttle = 0;

    let steerInput = 0;
    if (this.keys.left) steerInput = this.keys.left;
    if (this.keys.right) steerInput = -this.keys.right;

    const prevX = c.position.x;
    const prevZ = c.position.z;
    c.prevX = prevX;
    c.prevZ = prevZ;
    // Short steps keep grip, impacts and suspension consistent at different display rates.
    const steps = Math.ceil(dt * 120);
    const step = dt / steps;
    const steerResponse = 1 - Math.exp(-10 * step);
    const yawResponse = 1 - Math.exp(-5 * step);
    const tireResponse = 1 - Math.exp(-4 * step);
    for (let i = 0; i < steps; i++) {
      const sin = Math.sin(c.heading), cos = Math.cos(c.heading);
      const vx = sin * c.speed + c.vx, vz = cos * c.speed + c.vz;
      const forward = vx * sin + vz * cos;
      const sideways = vx * cos - vz * sin;
      let speed = driveSpeed(forward, throttle, step, drive);
      if (pulled) speed = Math.sign(speed) * Math.max(0, Math.abs(speed) - drive.handbrake * pulled * step);
      const acceleration = (speed - forward) / step;
      // Braking and cornering share tire grip; air resistance does not use it.
      const tireAcceleration = acceleration + drive.drag * forward * Math.abs(forward);
      const grip = Math.sqrt(Math.max(0, drive.grip ** 2 - tireAcceleration ** 2));
      // A handbrake slide preserves steering while reducing lateral grip; fade it out at low speed.
      const braked = forward * throttle < 0 ? Math.abs(throttle) : pulled;
      const handbrake = braked * Math.min(1, Math.abs(forward) / 5);
      const lateralGrip = grip * (1 - 0.7 * handbrake);
      const steeringGrip = grip + (drive.grip - grip) * handbrake;

      // Full lock at parking speeds, progressively less steering at road speeds.
      const turn = drive.wheelbase * drive.cornering;
      const maxSteer = Math.atan(turn / Math.max(speed * speed, turn / Math.tan(0.60)));
      c.steerAngle += (steerInput * maxSteer - c.steerAngle) * steerResponse;
      const yawLimit = steeringGrip / Math.max(2, Math.abs(speed));
      const targetYaw = Math.max(-yawLimit, Math.min(yawLimit, speed * Math.tan(c.steerAngle) / drive.wheelbase));
      // Collision spin remains part of the yaw velocity; the tires gradually regain control.
      const yawStep = steeringGrip * 0.65 * step;
      c.angularVel += Math.max(-yawStep, Math.min(yawStep, (targetYaw - c.angularVel) * yawResponse));
      c.heading += c.angularVel * step;

      // Turning the chassis must not instantly rotate its momentum. Tires remove sideways slip
      // with a bounded force; longitudinal momentum, including impacts, stays in speed.
      const nextSin = Math.sin(c.heading), nextCos = Math.cos(c.heading);
      const worldX = sin * speed + cos * sideways;
      const worldZ = cos * speed - sin * sideways;
      c.speed = worldX * nextSin + worldZ * nextCos;
      const slip = worldX * nextCos - worldZ * nextSin;
      const correction = Math.max(-lateralGrip * step, Math.min(lateralGrip * step, -slip * tireResponse));
      c.vx = nextCos * (slip + correction);
      c.vz = -nextSin * (slip + correction);
      c.position.x += (nextSin * c.speed + c.vx) * step;
      c.position.z += (nextCos * c.speed + c.vz) * step;
      this.resolveHorizontalCollision(c.position, 1.35, c);

      const targetPitch = -Math.max(-1, Math.min(1, acceleration / drive.acceleration)) * 0.026;
      const targetRoll = Math.max(-0.09, Math.min(0.09, correction / step * 0.012));
      c.pitchVel += ((targetPitch - c.chassisPivot.rotation.x) * 68 - c.pitchVel * 11.2) * step;
      c.rollVel += ((targetRoll - c.chassisPivot.rotation.z) * 68 - c.rollVel * 11.2) * step;
      c.chassisPivot.rotation.x = Math.max(-0.22, Math.min(0.22, c.chassisPivot.rotation.x + c.pitchVel * step));
      c.chassisPivot.rotation.z = Math.max(-0.26, Math.min(0.26, c.chassisPivot.rotation.z + c.rollVel * step));
      c.heaveVel += (-c.heaveY * 85 - c.heaveVel * 12) * step;
      c.heaveY = Math.max(-0.08, Math.min(0.14, c.heaveY + c.heaveVel * step));
    }
    c.position.y = this.getGroundHeight(c.position.x, c.position.z, 'car');
    c.chassisPivot.position.y = c.heaveY;

    if (c.carState) {
      // Lit only while braking, as in the reference game (playerBrakeLamp in player-rules.js)
      c.carState.value.x = playerBrakeLamp(c.speed, pulled ? -Math.sign(c.speed) : throttle);
      c.carState.value.w = c.speed < -0.2 ? 1 : 0;
      // Indicators from the steering held (stepTurnSignal in player-rules.js)
      c.turnSignal ??= createTurnSignal();
      const lamps = turnLamps(stepTurnSignal(c.turnSignal, steerInput, c.speed, dt));
      c.carState.value.y = lamps.left;
      c.carState.value.z = lamps.right;
    }

    const forwardDist = (c.position.x - prevX) * Math.sin(c.heading) + (c.position.z - prevZ) * Math.cos(c.heading);
    const rawWheelStep = forwardDist / 0.35;
    const wheelStep = Math.sign(rawWheelStep) * Math.min(Math.abs(rawWheelStep), 0.48);
    c.wheelSpin = (c.wheelSpin + wheelStep) % (Math.PI * 2);
    for (const w of c.wheels) {
      w.tire.rotation.x = c.wheelSpin + (w.isFront ? 0.0 : 0.55);
      if (w.isFront) {
        w.steerPivot.rotation.y = c.steerAngle;
      }
    }
  }

  updateCyclist(dt) {
    const bikeDrive = this.world.vehicles.cyclist.handling;
    const b = this.entities.cyclist;

    let throttle = 0;
    if (this.keys.forward) throttle = this.keys.forward;
    else if (this.keys.backward) throttle = -0.6 * this.keys.backward;

    if (this.keys.handbrake) throttle = 0;
    b.speed = driveSpeed(b.speed, throttle, dt, bikeDrive);
    if (this.keys.handbrake) b.speed = Math.sign(b.speed) * Math.max(0, Math.abs(b.speed) - bikeDrive.brake * dt);

    let turnInput = 0;
    if (this.keys.left) turnInput = this.keys.left;
    if (this.keys.right) turnInput = -this.keys.right;

    if (Math.abs(b.speed) > 0.15) {
      const dirSign = b.speed >= 0 ? 1 : -1;
      b.heading += turnInput * 2.15 * dirSign * dt;
    }

    b.position.x += Math.sin(b.heading) * b.speed * dt;
    b.position.z += Math.cos(b.heading) * b.speed * dt;
    this.resolveHorizontalCollision(b.position, 0.65, null, b);
    b.position.y = this.getGroundHeight(b.position.x, b.position.z, 'cyclist');

    const targetLean = -turnInput * Math.min(1.0, Math.abs(b.speed) / 9.0) * 0.34;
    b.leanAngle += (targetLean - b.leanAngle) * Math.min(1, dt * 9);
    b.leanPivot.rotation.z = b.leanAngle;

    const wheelDelta = (b.speed / 0.35) * dt;
    b.frontWheel.rotation.x += wheelDelta;
    b.rearWheel.rotation.x += wheelDelta;

    // The cranks turn with the rear wheel through the gears while pedalling (~110 rpm at cruising speed) and
    // freewheel otherwise; the rider's feet follow the pedals (see poseCharacters)
    if (throttle > 0 && wheelDelta > 0) b.pedalPhase += wheelDelta / 3.2;
    b.crankPivot.rotation.x = b.pedalPhase;
    for (const pedal of b.pedals) pedal.rotation.x = -b.pedalPhase;
  }

  updateHelicopter(dt, elapsed) {
    const h = this.entities.helicopter;
    const maxVertSpeed = 16.0;
    // Turbo (Shift, or the left stick's click) ramps the top speed up and back down over about a second, never past
    // HELI_TURBO times cruise, so building collisions and the city's streaming keep up with it
    h.turbo = stepTurbo(h.turbo, this.keys.turbo, dt);
    const maxHorizSpeed = heliTopSpeed(h.turbo);

    let fwdInput = 0;
    if (this.keys.forward) fwdInput = this.keys.forward;
    else if (this.keys.backward) fwdInput = -this.keys.backward;

    let yawInput = 0;
    if (this.keys.left) yawInput = this.keys.left;
    if (this.keys.right) yawInput = -this.keys.right;

    let vertInput = 0;
    if (this.keys.up) vertInput = this.keys.up;
    else if (this.keys.down) vertInput = -this.keys.down;

    if (fwdInput !== 0) {
      h.speed += fwdInput * 24.0 * (1 + h.turbo) * dt;
      h.speed = Math.max(-HELI_CRUISE_SPEED * 0.6, Math.min(maxHorizSpeed, h.speed));
    } else if (h.speed > maxHorizSpeed) {
      // Letting go of turbo: back to cruise smoothly, not at once
      h.speed = Math.max(maxHorizSpeed, h.speed - 18.0 * dt);
    } else {
      h.speed *= Math.max(0, 1 - dt * 1.8);
    }

    if (vertInput !== 0) {
      h.verticalSpeed += vertInput * 22.0 * dt;
      h.verticalSpeed = Math.max(-maxVertSpeed, Math.min(maxVertSpeed, h.verticalSpeed));
    } else {
      h.verticalSpeed *= Math.max(0, 1 - dt * 3.5);
    }

    h.heading += yawInput * 1.45 * dt;

    h.position.x += Math.sin(h.heading) * h.speed * dt;
    h.position.z += Math.cos(h.heading) * h.speed * dt;
    h.position.y += h.verticalSpeed * dt;

    const floor = this.getGroundHeight(h.position.x, h.position.z) + 0.25;
    if (h.position.y < floor) {
      hurtVehicle(h, impactDamage(-h.verticalSpeed));
      this.reportCollision(h, groundCollider, 'ground', h.position.x, floor, h.position.z, 0, 1, 0, -h.verticalSpeed);
      h.verticalSpeed = 0;
    }
    h.position.y = Math.max(floor, Math.min(380, h.position.y));
    this.resolveHorizontalCollision(h.position, 4.5, null, h);

    const targetPitch = (h.speed / HELI_CRUISE_SPEED) * 0.24;
    const targetRoll = -yawInput * 0.28;
    h.pitchAngle += (targetPitch - h.pitchAngle) * Math.min(1, dt * 5);
    h.rollAngle += (targetRoll - h.rollAngle) * Math.min(1, dt * 5);

    h.tiltPivot.rotation.x = h.pitchAngle;
    h.tiltPivot.rotation.z = h.rollAngle;
    h.tiltPivot.position.y = Math.sin(elapsed * 2.6) * 0.18;
  }
}

export { PlayerController };
