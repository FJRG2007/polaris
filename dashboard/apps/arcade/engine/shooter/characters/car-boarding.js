import { CarDoor, plainDoorShape } from '../vehicles/car-door.js';

// The short scene between on foot and a vehicle. A car's driver door swings open and the person's rig slides in (or
// out), posed against the car so it goes with it if the car is already moving; the cabin's glass is opaque, so this
// is where a driver is seen. A bicycle is stepped over.

const BOARD_SECONDS = 0.9;
const BIKE_SECONDS = 1;
const DOOR_SWING = 1.15;

class CarBoarding {
  /**
   * @param {object} car  the body boarded: its mesh, place and heading, and its `doorShape()` if it has one
   * @param {object} [options]
   * @param {import('three').Object3D} [options.anchor]  where the seat is measured from, when not the body's own frame
   * @param {boolean} [options.door]  whether a car door swings
   */
  constructor(car, { anchor = car.mesh, door = true } = {}) {
    this.car = car;
    this.anchor = anchor;
    this.hasDoor = door;
    this.door = null;
    this.look = null;
    this.active = false;
    this.entering = true;
    this.time = 0;
  }

  start(entering) {
    this.active = true;
    this.entering = entering;
    this.time = 0;
    if (!this.hasDoor) return;
    // The body changes with the car got into, and the door with it
    if (!this.door || this.look !== this.car.look) {
      this.door?.dispose();
      this.look = this.car.look;
      this.door = new CarDoor(this.car.doorShape?.() ?? plainDoorShape(this.car.look?.color));
      (this.car.chassisPivot ?? this.car.mesh).add(this.door.group);
    }
    this.door.open(0);
    this.door.show(true);
  }

  cancel() {
    this.active = false;
    if (this.door?.group.visible) this.door.show(false);
  }

  /** Once a frame while it runs: the door and the driver. */
  pose(rig, dt) {
    this.time += dt;
    const share = Math.min(1, this.time / BOARD_SECONDS);
    // Open for the first part, shut behind them at the end
    this.door?.open(DOOR_SWING * Math.min(1, share * 4, (1 - share) * 4));
    const sat = Math.min(1, Math.max(0, (share - 0.15) / 0.7));
    rig.drive(this.anchor, this.entering ? sat : 1 - sat);
    if (share >= 1) this.cancel();
  }
}

/** Getting on or off a bicycle: a leg over the frame, hands to the bars, feet to the pedals. */
class BikeBoarding {
  constructor(bike) {
    this.bike = bike;
    this.active = false;
    this.entering = true;
    this.side = 1;
    this.time = 0;
  }

  /** @param {number} [side]  the side it is got on from: 1 is +X, -1 is -X */
  start(entering, side = 1) {
    this.active = true;
    this.entering = entering;
    this.side = side;
    this.time = 0;
  }

  cancel() {
    this.active = false;
  }

  pose(rig, dt) {
    this.time += dt;
    const share = Math.min(1, this.time / BIKE_SECONDS);
    const { leanPivot, pedalPhase, bikeFrame } = this.bike;
    rig.ride(leanPivot, pedalPhase, bikeFrame, this.entering ? share : 1 - share, this.side);
    rig.placed = false;
    if (share >= 1) this.cancel();
  }
}

export { BikeBoarding, CarBoarding };
