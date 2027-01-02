// The shooter's side of the cars: windows that crack and shatter, rounds that find whoever sits behind them, who may
// fire from which seat, bailing out at speed, and the people drawn in the seats. Methods of Shooter.

import { damageAt } from './ballistics.js';
import { raySphere } from './hit-resolution.js';
import { pickTemperament } from './combat-ai.js';
import { SeatedPeople } from '../vehicles/seated.js';
import { BROKEN, cabinShare, canShootFromSeat, hitPane, mergeGlass, paneState, seatAt } from '../vehicles/glass.js';

// Metres around the player within which the traffic's drivers are drawn, and how many of them
const DRIVERS_NEAR = 45;
const DRIVERS_MOST = 10;
const DRIVER_HEALTH = 100;
// Above this speed, getting out hurts this much per m/s over it
const BAIL_SPEED = 8;
const BAIL_DAMAGE = 2.5;

export const cabinMethods = {
  initCabin() {
    this.seated = new SeatedPeople(this.root);
    this.rode = 0;
  },

  /** The seat this player is in: 0 at the wheel, null on foot or in anything without seats drawn. */
  seatIndex() {
    if (this.controllerManager.activeMode !== 'car') return null;
    return this.controllerManager.riding?.seat ?? 0;
  },

  /** Yaw of the view off the car's nose. */
  aimOffNose() {
    const view = this.viewForward();
    return Math.atan2(view.x, view.z) - this.controllerManager.getActiveEntity().heading;
  },

  /** On foot anything goes; from a seat, only what fits through its window. */
  canAim() {
    const seat = this.seatIndex();
    return seat === null || canShootFromSeat(seat, this.weapons[this.current].model, this.aimOffNose());
  },

  /** A round that met a car: its window takes it, and whoever is behind may. */
  strikeCar(hit, start, dir, weapon) {
    const ref = hit.vehicle.ref;
    let state = BROKEN;
    if (hit.surface === 'glass' && hit.pane !== undefined && ref) {
      const before = ref.glass ?? 0;
      state = paneState(before, hit.pane);
      ref.glass = hitPane(before, hit.pane);
      // A pane that gives way lets this round through
      state = paneState(ref.glass, hit.pane);
      if (ref.glass !== before) {
        this.showGlass(ref);
        this.sfx.at(state === BROKEN ? 'shatter' : 'ping', hit.point, 1);
        this.net?.glass(ref);
      }
    }
    let found = null, best = hit.distance + 3.2;
    for (const sitter of this.occupantsOf(hit.vehicle)) {
      const at = seatAt(hit.vehicle, sitter.seat);
      for (const [part, up, radius] of [['head', 0.75, 0.16], ['body', 0.35, 0.28]]) {
        const distance = raySphere(start.x, start.y, start.z, dir.x, dir.y, dir.z, at.x, at.y + up, at.z, radius);
        if (distance < best) [found, best] = [{ ...sitter, part }, distance];
      }
    }
    if (!found) return null;
    const amount = Math.round(damageAt(weapon, best, found.part) * cabinShare(hit.surface, state));
    if (amount > 0) this.hurtOccupant(found, amount, weapon);
    return found.part;
  },

  /** Puts a car's damaged windows on whatever draws it; traffic reads its own cars each frame. */
  showGlass(car) {
    const mesh = car.view?.mesh ?? this.controllerManager.fleet?.visible?.find((s) => s.id === car.id)?.view?.mesh ?? car.mesh;
    mesh?.traverse?.((part) => {
      part.userData.glass = car.glass;
    });
  },

  /** Who sits in a car a round can strike: the traffic's driver, or the players in a shared one. */
  occupantsOf(vehicle) {
    const ref = vehicle.ref;
    if (vehicle.players) return vehicle.players;
    if (ref?.edge && !ref.reacted) return [{ seat: 0, car: ref }];
    return [];
  },

  hurtOccupant(found, amount, weapon) {
    if (found.pid) {
      this.net?.hit(found.pid, amount, weapon.id, false);
      return;
    }
    const car = found.car;
    car.driverHealth = (car.driverHealth ?? DRIVER_HEALTH) - amount;
    if (car.driverHealth > 0) {
      this.occupants(car, false);
      return;
    }
    // The driver is gone: the car stops where it is
    car.reacted = 'wrecked';
    this.traffic?.halt(car);
    this.heat('takedown');
    this.feedback.hit('kill', this.time);
    this.net?.react({ x: car.x, z: car.z, heading: car.yaw, k: this.traffic?.indexOf?.(car) ?? -1, police: false, wrecked: false });
  },

  /** A driver who gets out to fight: one more gunman, as bold as their temperament. */
  angryDriver(at) {
    if (this.match || this.crew.length >= 24) return;
    const temperament = pickTemperament();
    const member = this.makeMember(this.nextCrewId, at.x + Math.cos(at.heading) * 1.7, at.z - Math.sin(at.heading) * 1.7, 1, null, temperament, this.theme.crewWeapons[0]);
    member.state = 'engage';
    member.target = { x: this.player.x, z: this.player.z };
    member.nextShotAt = this.time + 1.2;
  },

  /** Somebody else shot a window out: the same car here. */
  mirrorGlass({ k, id, g }) {
    const car = k >= 0 ? this.traffic?.at?.(k) : this.carById(id);
    if (!car || !Number.isInteger(g) || g < 0 || g > 728) return;
    const before = car.glass ?? 0;
    car.glass = mergeGlass(before, g);
    this.showGlass(car);
    if (car.glass !== before && car.x !== undefined) this.sfx.at('shatter', { x: car.x, y: 1.2, z: car.z }, 0.7);
  },

  /** A car that is not the traffic's: a player's (`car:<id>`, mine being the body I drive) or one left standing. */
  carById(id) {
    if (typeof id !== 'string') return null;
    if (id.startsWith('car:')) {
      if (id.slice(4) !== this.net?.me) return this.others?.({ all: true }).find((o) => `car:${o.id}` === id)?.ref ?? null;
      return this.controllerManager.activeMode === 'car' ? this.controllerManager.getActiveEntity() : null;
    }
    return this.controllerManager.fleet?.visible?.find((s) => s.id === id) ?? null;
  },

  /** Out of a car or off a bike at speed: the road does some harm. */
  bailOut() {
    const mode = this.controllerManager.activeMode;
    if (mode === 'car' || mode === 'cyclist') {
      this.rode = Math.abs(this.controllerManager.getActiveEntity().speed ?? 0);
      return;
    }
    if (mode === 'person' && this.rode > BAIL_SPEED) {
      const entity = this.controllerManager.getActiveEntity();
      this.hurtPlayer((this.rode - BAIL_SPEED) * BAIL_DAMAGE, null, 'vehicle');
      entity.rig?.hit(entity.heading);
    }
    this.rode = 0;
  },

  /** Whoever is drawn in a seat this frame: this player, the others at a wheel or riding along, and drivers nearby. */
  sitters(player) {
    const list = [];
    const controller = this.controllerManager;
    const seat = this.seatIndex();
    if (seat !== null && this.cameraSystem.activePresetId !== 'pov') {
      const body = controller.getActiveEntity();
      const aiming = (this.isAiming() || this.time < this.raisedUntil) && this.canAim();
      list.push({
        key: 'me', x: body.position.x, y: body.position.y, z: body.position.z, heading: body.heading, seat,
        aim: aiming ? this.aimOffNose() : null, weapon: this.weapons[this.current].model
      });
    }
    for (const other of this.others?.({ all: true }) ?? []) {
      if (other.seat === null || other.seat === undefined) continue;
      list.push({
        key: other.id, x: other.car.x, y: other.car.y, z: other.car.z, heading: other.car.heading, seat: other.seat,
        aim: other.aim ?? null, weapon: other.weapon
      });
    }
    let drivers = 0;
    for (const { ref, x, z, heading } of this.traffic?.around?.(player.x, player.z, DRIVERS_NEAR) ?? []) {
      if (drivers >= DRIVERS_MOST || ref.bus || ref.reacted) continue;
      drivers++;
      list.push({ key: `car${this.traffic.indexOf?.(ref) ?? drivers}`, x, y: this.groundAt(x, z), z, heading, seat: 0 });
    }
    return list;
  }
};
