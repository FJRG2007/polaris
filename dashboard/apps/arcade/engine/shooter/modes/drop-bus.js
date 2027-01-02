// The flying bus of a battle royale's drop: windows with the players still aboard behind them, wheels, a balloon on
// cables, propellers on struts, blinking lights and a trail. It flies towards +x.

import * as THREE from 'three/webgpu';

const TAU = Math.PI * 2;
const SEATS = 12;
const PUFFS = 20;
const SHIRTS = [0xe5484d, 0x2f8fd8, 0x3fd0a5, 0xffbe0b, 0x7a35d6, 0xf08c14];

const _dummy = new THREE.Object3D();
const _color = new THREE.Color();

const paint = (color, extra = {}) => new THREE.MeshStandardNodeMaterial({ color, roughness: 0.55, ...extra });
const glow = (color, extra = {}) => new THREE.MeshBasicNodeMaterial({ color, ...extra });

export class DropBus {
  /** @param {number} detail 1 leaves out the trail and rounds less */
  constructor(detail = 2) {
    this.detail = detail;
    this.group = new THREE.Group();
    this.group.name = 'DropBus';
    this.body = new THREE.Group(); // sways; the trail stays level
    this.group.add(this.body);
    this.propellers = [];
    this.lamps = [];
    this.materials = new Map();
    this.buildBody();
    this.buildBalloon();
    this.buildPropellers();
    this.buildPassengers();
    if (detail > 1) this.buildTrail();
  }

  material(color, make = paint) {
    const key = `${make === paint}:${color}`;
    let material = this.materials.get(key);
    if (!material) this.materials.set(key, material = make(color));
    return material;
  }

  add(geometry, color, x, y, z, { make = paint, parent = this.body } = {}) {
    const mesh = new THREE.Mesh(geometry, this.material(color, make));
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  }

  box(w, h, d, color, x, y, z, options) {
    return this.add(new THREE.BoxGeometry(w, h, d), color, x, y, z, options);
  }

  buildBody() {
    const yellow = 0xf6b91c, trim = 0x23303f, chrome = 0xd5dae0;
    // Below the windows, the roof above them, and the pillars between
    this.box(12, 1.35, 3.5, yellow, 0, -0.72, 0);
    this.box(12.05, 0.22, 3.55, trim, 0, -0.62, 0);
    this.box(12, 0.42, 3.5, yellow, 0, 1.25, 0);
    const roof = new THREE.CylinderGeometry(1.75, 1.75, 12, this.detail > 1 ? 16 : 8, 1, false, 0, Math.PI).rotateZ(Math.PI / 2);
    this.add(roof.scale(1, 0.32, 1), 0xfff4d6, 0, 1.46, 0);
    for (let i = 0; i <= 7; i++) {
      for (const z of [-1.69, 1.69]) this.box(0.18, 1.1, 0.12, yellow, -5.9 + i * 1.64, 0.5, z);
    }
    this.box(0.2, 1.1, 3.4, yellow, -5.9, 0.5, 0);
    // The inside, seen through the windows
    this.box(11.6, 0.08, 3.2, trim, 0, -0.05, 0);
    // Windscreen, nose, bumpers, door
    this.box(0.08, 1.05, 3.1, 0x9fe0ff, 6, 0.52, 0, { make: (color) => glow(color, { transparent: true, opacity: 0.35, depthWrite: false }) });
    this.box(1.5, 0.95, 3.2, yellow, 6.6, -0.9, 0);
    this.box(0.3, 0.35, 3.6, chrome, 7.45, -1.3, 0);
    this.box(0.3, 0.35, 3.6, chrome, -6.1, -1.3, 0);
    for (const z of [-1.1, 1.1]) this.box(0.08, 0.28, 0.5, 0xfff6c8, 7.38, -0.78, z, { make: glow });
    for (const z of [-1.77, 1.77]) this.box(1.1, 1.2, 0.04, trim, 4.6, -0.72, z);
    const wheel = new THREE.CylinderGeometry(0.72, 0.72, 0.45, this.detail > 1 ? 16 : 9).rotateX(Math.PI / 2);
    const hub = new THREE.CylinderGeometry(0.3, 0.3, 0.5, 8).rotateX(Math.PI / 2);
    for (const x of [-4.1, 4.4]) {
      for (const z of [-1.7, 1.7]) {
        this.add(wheel, 0x17181b, x, -1.55, z);
        this.add(hub, chrome, x, -1.55, z);
      }
    }
    // Beacons on the corners
    const bulb = new THREE.SphereGeometry(0.17, 8, 6);
    for (const [x, z, color] of [[5.8, 1.7, 0x37ff8b], [5.8, -1.7, 0xff3b30], [-5.9, 1.7, 0x37ff8b], [-5.9, -1.7, 0xff3b30], [0, 0, 0xffffff]]) {
      const lamp = new THREE.Mesh(bulb, glow(color));
      lamp.position.set(x, x ? 1.55 : 2.15, z);
      this.body.add(lamp);
      this.lamps.push(lamp);
    }
  }

  buildBalloon() {
    const gores = 14;
    const sphere = new THREE.SphereGeometry(4.6, gores * (this.detail > 1 ? 2 : 1), this.detail > 1 ? 14 : 8).toNonIndexed();
    const at = sphere.getAttribute('position');
    const colors = new Float32Array(at.count * 3);
    for (let i = 0; i < at.count; i += 3) {
      const x = (at.getX(i) + at.getX(i + 1) + at.getX(i + 2)) / 3;
      const z = (at.getZ(i) + at.getZ(i + 1) + at.getZ(i + 2)) / 3;
      _color.set(Math.floor(((Math.atan2(z, x) + Math.PI) / TAU) * gores) % 2 ? 0xe5484d : 0xfff1d0);
      for (let v = 0; v < 3; v++) _color.toArray(colors, (i + v) * 3);
    }
    sphere.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const balloon = new THREE.Mesh(sphere.scale(1.35, 1, 1), new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.65 }));
    balloon.position.y = 8.6;
    this.body.add(balloon);
    this.add(new THREE.CylinderGeometry(1.5, 1.1, 0.7, 12, 1, true), 0x23303f, 0, 4, 0);
    const cables = [];
    for (const x of [-4.6, 4.6]) {
      for (const z of [-1.5, 1.5]) cables.push(new THREE.Vector3(x, 1.6, z), new THREE.Vector3(x * 0.72, 5.9, z * 2));
    }
    this.body.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(cables), new THREE.LineBasicNodeMaterial({ color: 0x20242c })));
  }

  buildPropellers() {
    const blade = new THREE.BoxGeometry(0.06, 1.5, 0.22).translate(0, 0.75, 0);
    const propeller = (x, y, z, scale) => {
      const hub = new THREE.Group();
      hub.position.set(x, y, z);
      hub.scale.setScalar(scale);
      for (let i = 0; i < 3; i++) this.add(blade, 0x2b2d48, 0, 0, 0, { parent: hub }).rotation.x = (i / 3) * TAU;
      this.add(new THREE.ConeGeometry(0.22, 0.5, 10).rotateZ(-Math.PI / 2), 0xd5dae0, 0.15, 0, 0, { parent: hub });
      this.body.add(hub);
      this.propellers.push(hub);
    };
    for (const side of [-1, 1]) {
      this.box(0.35, 0.16, 1.7, 0x23303f, -1, 0.1, side * 2.5);
      this.add(new THREE.CylinderGeometry(0.34, 0.28, 1.4, 12).rotateZ(Math.PI / 2), 0xe5484d, -1, 0.1, side * 3.4);
      propeller(-0.2, 0.1, side * 3.4, 1);
    }
    this.box(1.4, 1.5, 0.12, 0xe5484d, -6.6, 1.5, 0);
    propeller(-6.9, 0.1, 0, 0.8);
  }

  buildPassengers() {
    const person = (geometry, color) => {
      const mesh = new THREE.InstancedMesh(geometry, paint(color), SEATS);
      mesh.frustumCulled = false;
      mesh.count = 0;
      this.body.add(mesh);
      return mesh;
    };
    this.torsos = person(new THREE.CapsuleGeometry(0.27, 0.35, 3, 8), 0xffffff);
    this.heads = person(new THREE.SphereGeometry(0.21, 10, 8), 0xd99a72);
    for (let i = 0; i < SEATS; i++) {
      this.torsos.setColorAt(i, _color.set(SHIRTS[i % SHIRTS.length]));
    }
  }

  /** The players still aboard, sat at the windows on both sides, the front seats first. */
  seat(count, time) {
    const shown = Math.max(0, Math.min(SEATS, count));
    for (let i = 0; i < shown; i++) {
      const x = 4.9 - Math.floor(i / 2) * 1.64 - 0.75;
      const z = i % 2 ? -1.35 : 1.35;
      const bob = Math.sin(time * 3 + i * 1.7) * 0.03;
      _dummy.position.set(x, 0.32 + bob, z);
      _dummy.updateMatrix();
      this.torsos.setMatrixAt(i, _dummy.matrix);
      _dummy.position.y = 0.83 + bob;
      _dummy.updateMatrix();
      this.heads.setMatrixAt(i, _dummy.matrix);
    }
    this.torsos.count = this.heads.count = shown;
    this.torsos.instanceMatrix.needsUpdate = this.heads.instanceMatrix.needsUpdate = true;
  }

  buildTrail() {
    this.puffs = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 7, 5),
      glow(0xffffff, { transparent: true, opacity: 0.28, depthWrite: false }), PUFFS);
    this.puffs.frustumCulled = false;
    this.group.add(this.puffs);
  }

  /** One frame at (x, y, z), `time` seconds into the flight, with `aboard` players still inside. */
  update(time, { x, y, z }, aboard) {
    this.group.position.set(x, y, z);
    this.body.position.y = Math.sin(time * 1.9) * 0.18;
    this.body.rotation.set(Math.sin(time * 1.3) * 0.03, 0, Math.sin(time * 0.9) * 0.018);
    for (const propeller of this.propellers) propeller.rotation.x = time * 26;
    this.lamps.forEach((lamp, i) => { lamp.visible = (time * 1.6 + i * 0.23) % 1 < 0.55; });
    this.seat(aboard, time);
    if (!this.puffs) return;
    for (let i = 0; i < PUFFS; i++) {
      const age = (time * 0.9 + i / PUFFS) % 1;
      const side = i % 2 ? 3.4 : -3.4;
      _dummy.position.set(-1.5 - age * 24, 0.1 + Math.sin(i * 2.3) * age * 0.9, side + Math.cos(i * 1.9) * age * 0.9);
      // Puffs from before the flight began are not there yet
      _dummy.scale.setScalar(age * 24 <= time * 30 ? 0.15 + Math.sin(Math.PI * Math.min(1, age)) * 0.6 * (1 - age * 0.5) : 0);
      _dummy.updateMatrix();
      this.puffs.setMatrixAt(i, _dummy.matrix);
    }
    _dummy.scale.setScalar(1);
    this.puffs.instanceMatrix.needsUpdate = true;
  }
}
