// The people drawn sitting in cars: one shared crowd, a rig per seat asked for, posed at the wheel and leaning out of
// their window while they aim.

import * as THREE from 'three/webgpu';
import { CAR_SEATS } from './glass.js';
import { createWeaponModel } from '../combat/weapon-models.js';
import { PersonCrowd, PersonRig } from '../characters/pedestrians.js';

const MOST = 20;

// Where a sitter's hands and feet go, about their own seat (characters/pedestrians.js `ride`)
const FRAME = Object.freeze({
  seat: new THREE.Vector3(0, 0.5, 0),
  bars: new THREE.Vector3(0, 0.86, 0.46),
  gripHalf: 0.17,
  bracket: new THREE.Vector3(0, 0.34, 0.62),
  crankLength: 0
});

export class SeatedPeople {
  /** @param {THREE.Object3D} root */
  constructor(root) {
    this.root = root;
    this.crowd = null;
    this.sitters = new Map(); // key -> { rig, anchor, gun, model }
    this.car = new THREE.Object3D();
  }

  /**
   * One frame. `list` is [{ key, x, y, z, heading, seat, aim?: yaw off the nose, weapon?: model }], the car's place and
   * the seat in it.
   */
  update(list) {
    if (!this.crowd) {
      if (!list.length) return;
      this.crowd = new PersonCrowd(MOST, { farDistance: 30, outline: false });
      this.root.add(...this.crowd.meshes);
    }
    const seen = new Set();
    this.crowd.begin();
    for (const sitter of list.slice(0, MOST)) {
      seen.add(sitter.key);
      let view = this.sitters.get(sitter.key);
      if (!view) {
        const seed = [...String(sitter.key)].reduce((sum, c) => sum + c.charCodeAt(0), 0) * 0.618;
        view = { rig: new PersonRig({ seed }), anchor: new THREE.Object3D(), gun: null, model: null };
        this.root.add(view.anchor);
        this.sitters.set(sitter.key, view);
      }
      const [dx, , dz] = CAR_SEATS[sitter.seat] ?? CAR_SEATS[0];
      // Leaning towards the window the aim goes out of
      const side = sitter.aim === undefined || sitter.aim === null ? 0 : Math.sin(sitter.aim) >= 0 ? 1 : -1;
      const sin = Math.sin(sitter.heading), cos = Math.cos(sitter.heading);
      const x = dx + side * 0.22;
      view.anchor.position.set(sitter.x + cos * x + sin * dz, sitter.y ?? 0, sitter.z - sin * x + cos * dz);
      view.anchor.rotation.set(0, sitter.heading, -side * 0.22, 'YXZ');
      view.rig.ride(view.anchor, 0, FRAME);
      view.rig.placed = false;
      this.arm(view, side ? sitter.weapon : null, sitter);
      this.crowd.add(view.rig, 0);
    }
    this.crowd.end();
    for (const [key, view] of this.sitters) {
      if (seen.has(key)) continue;
      this.root.remove(view.anchor);
      if (view.gun) this.root.remove(view.gun);
      this.sitters.delete(key);
    }
  }

  // The weapon held out of the window, pointing where the aim goes
  arm(view, model, sitter) {
    if (view.model !== model) {
      if (view.gun) this.root.remove(view.gun);
      view.gun = model ? createWeaponModel(model) : null;
      view.model = model;
      if (view.gun) this.root.add(view.gun);
    }
    if (!view.gun) return;
    const yaw = sitter.heading + sitter.aim;
    view.gun.position.copy(view.anchor.position);
    view.gun.position.x += Math.sin(yaw) * 0.5;
    view.gun.position.z += Math.cos(yaw) * 0.5;
    view.gun.position.y += 1.05;
    view.gun.rotation.set(0, yaw, 0);
  }
}
