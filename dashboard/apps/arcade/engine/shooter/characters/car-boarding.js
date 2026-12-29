import * as THREE from 'three/webgpu';

// The short scene between on foot and the wheel: the driver's door swings open and the person's rig slides in (or
// out), posed against the car so it goes with it if the car is already moving. The cabin's glass is opaque, so this
// is where a driver is seen.

const BOARD_SECONDS = 0.9;
// The front door on the driver's side (+X), hinged at its front edge
const DOOR = { x: 0.93, y: 0.72, hingeZ: 0.5, length: 0.95, height: 0.68, swing: 1.15 };

class CarBoarding {
  /**
   * @param {object} car  the body boarded: its mesh, place and heading
   * @param {object} [options]
   * @param {import('three').Object3D} [options.anchor]  where the seat is measured from, when not the body's own frame
   * @param {boolean} [options.door]  whether a car door swings
   */
  constructor(car, { anchor = car.mesh, door = true } = {}) {
    this.car = car;
    this.anchor = anchor;
    this.door = door;
    this.active = false;
    this.entering = true;
    this.time = 0;
    this.hinge = new THREE.Group();
    this.hinge.position.set(DOOR.x, DOOR.y, DOOR.hingeZ);
    const panel = new THREE.Mesh(
      new THREE.BoxGeometry(0.05, DOOR.height, DOOR.length),
      new THREE.MeshStandardNodeMaterial({ color: 0xffbe14, roughness: 0.3, metalness: 0.3 })
    );
    panel.position.z = -DOOR.length / 2;
    this.panel = panel;
    this.hinge.add(panel);
    this.hinge.visible = false;
    car.mesh.add(this.hinge);
  }

  start(entering) {
    this.active = true;
    this.entering = entering;
    this.time = 0;
    this.hinge.visible = this.door;
    if (this.car.look?.color !== undefined) this.panel.material.color.set(this.car.look.color);
  }

  cancel() {
    this.active = false;
    this.hinge.visible = false;
  }

  /** Once a frame while it runs: the door and the driver. */
  pose(rig, dt) {
    this.time += dt;
    const share = Math.min(1, this.time / BOARD_SECONDS);
    // Open for the first part, shut behind them at the end
    this.hinge.rotation.y = -DOOR.swing * Math.min(1, share * 4, (1 - share) * 4);
    const sat = Math.min(1, Math.max(0, (share - 0.15) / 0.7));
    rig.drive(this.anchor, this.entering ? sat : 1 - sat);
    if (share >= 1) this.cancel();
  }
}

export { CarBoarding };
