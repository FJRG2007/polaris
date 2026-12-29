// The driver of a car that was just taken: out of the far door and away, then gone. A small fixed pool of people.

import { PersonCrowd, PersonRig } from './pedestrians.js';

const POOL = 2;
const SECONDS = 7;
const SPEED = 6.2;
const ground = (controller, x, z) => controller.getGroundHeight(x, z);

class FleeingDrivers {
  constructor(controller) {
    this.controller = controller;
    this.crowd = null;
    this.runners = [];
    this.next = 0;
  }

  /** A driver leaves the car `{ x, z, heading }`, running away from `from`. */
  start(car, from) {
    if (!this.crowd) {
      this.crowd = new PersonCrowd(POOL, { farDistance: Infinity, outline: true });
      for (const mesh of this.crowd.meshes) this.controller.scene.add(mesh);
      this.runners = Array.from({ length: POOL }, (_, i) => ({ rig: new PersonRig({ seed: 31.4 + i * 9.7 }), left: 0 }));
    }
    const runner = this.runners[this.next++ % POOL];
    // Out of the side the person taking it is not on
    const side = (from.x - car.x) * Math.cos(car.heading) - (from.z - car.z) * Math.sin(car.heading) > 0 ? -1 : 1;
    runner.x = car.x + Math.cos(car.heading) * 1.5 * side;
    runner.z = car.z - Math.sin(car.heading) * 1.5 * side;
    runner.heading = Math.atan2(runner.x - from.x, runner.z - from.z);
    runner.left = SECONDS;
    runner.rig.placed = false;
  }

  update(dt) {
    if (!this.crowd) return;
    this.crowd.begin();
    for (const runner of this.runners) {
      if (runner.left <= 0) continue;
      runner.left -= dt;
      const at = { x: runner.x + Math.sin(runner.heading) * SPEED * dt, z: runner.z + Math.cos(runner.heading) * SPEED * dt };
      at.y = this.controller.getGroundHeight(at.x, at.z);
      const wanted = { x: at.x, z: at.z };
      this.controller.pushOut(at, 0.4);
      // A wall turns the runner along it
      if (Math.hypot(at.x - wanted.x, at.z - wanted.z) > 0.01) runner.heading += 1.2;
      runner.x = at.x;
      runner.z = at.z;
      runner.rig.update(dt, at.x, at.z, runner.heading, ground, this.controller, 0, true, -1);
      this.crowd.add(runner.rig, 0);
    }
    this.crowd.end();
  }
}

export { FleeingDrivers };
