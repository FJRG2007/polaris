// A car blowing up, in stages: a flash, the fireball and shockwave, panels and wheels thrown about, a column of smoke,
// a scorch on the road, and the burnt shell left solid and burning. The shell goes only once nobody is looking.

import * as THREE from 'three/webgpu';

/** Seconds a shell burns, and how many are kept at once. */
export const BURNS = 25;
export const MOST_WRECKS = 6;
// How long a shell stays at least
const STAYS = 30;
const SHAKE_REACH = 45;
const GRAVITY = 14;

const LIMITS = {
  low: { fire: 18, debris: 6, smoke: 24, light: false },
  medium: { fire: 30, debris: 10, smoke: 48, light: false },
  high: { fire: 48, debris: 16, smoke: 80, light: true },
  ultra: { fire: 64, debris: 20, smoke: 96, light: true }
};

const _dummy = new THREE.Object3D();
const _color = new THREE.Color();
const HOT = new THREE.Color(0xffd27a);
const FLAME = new THREE.Color(0xff6a12);
const SOOT = new THREE.Color(0x2a2a2e);

/** How hard the camera is shaken, 0..1, this far from a blast. */
export function shakeAt(distance) {
  return distance >= SHAKE_REACH ? 0 : (1 - distance / SHAKE_REACH) ** 2;
}

/**
 * Which shells may go now: burnt out and out of sight, and the oldest out of sight beyond the cap. `seen(wreck)` says
 * whether anybody could be looking.
 */
export function spentWrecks(wrecks, time, seen) {
  let over = wrecks.length - MOST_WRECKS;
  return wrecks.filter((wreck) => {
    const spent = time - wreck.at > STAYS;
    if (!(spent || over > 0) || seen(wreck)) return false;
    over--;
    return true;
  });
}

function pool(root, geometry, material, count) {
  const mesh = new THREE.InstancedMesh(geometry, material, count);
  mesh.frustumCulled = false;
  _dummy.position.set(0, -50, 0);
  _dummy.scale.setScalar(0);
  _dummy.updateMatrix();
  for (let i = 0; i < count; i++) {
    mesh.setMatrixAt(i, _dummy.matrix);
    mesh.setColorAt(i, SOOT);
  }
  root.add(mesh);
  return { mesh, items: Array.from({ length: count }, () => ({ life: 0 })), next: 0 };
}

export class Explosions {
  /** @param {THREE.Object3D} root */
  constructor(root, quality, { groundAt, body = null }) {
    this.root = root;
    this.limits = LIMITS[quality] ?? LIMITS.medium;
    this.groundAt = groundAt;
    this.body = body;
    this.wrecks = [];
    this.recent = [];
    this.time = 0;
    this.shake = 0;
    this.flash = 0;
    this.ringAge = null;
    this.built = false;
  }

  // Built at the first blast, so a game with none pays nothing
  build() {
    this.built = true;
    const glow = new THREE.MeshBasicNodeMaterial({ transparent: true, opacity: 0.85, depthWrite: false });
    const haze = new THREE.MeshBasicNodeMaterial({ transparent: true, opacity: 0.55, depthWrite: false });
    const metal = new THREE.MeshStandardNodeMaterial({ roughness: 0.8 });
    const mark = new THREE.MeshBasicNodeMaterial({ transparent: true, opacity: 0.6, depthWrite: false });
    this.fire = pool(this.root, new THREE.IcosahedronGeometry(1, 1), glow, this.limits.fire);
    this.smoke = pool(this.root, new THREE.IcosahedronGeometry(1, 0), haze, this.limits.smoke);
    this.debris = pool(this.root, new THREE.BoxGeometry(0.5, 0.08, 0.35), metal, this.limits.debris);
    this.wheels = pool(this.root, new THREE.CylinderGeometry(0.35, 0.35, 0.24, 12).rotateZ(Math.PI / 2), metal, 8);
    this.scorches = pool(this.root, new THREE.CircleGeometry(3.4, 20).rotateX(-Math.PI / 2), mark, MOST_WRECKS * 2);
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.85, 1, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicNodeMaterial({ color: 0xffe2b0, transparent: true, opacity: 0, depthWrite: false }));
    this.ring.visible = false;
    this.root.add(this.ring);
    if (this.limits.light) {
      this.light = new THREE.PointLight(0xff9a3c, 0, 40, 1.6);
      this.root.add(this.light);
    }
  }

  emit(into, values) {
    const item = into.items[into.next];
    into.next = (into.next + 1) % into.items.length;
    Object.assign(item, { vx: 0, vy: 0, vz: 0, spin: 0, angle: 0, floor: undefined }, values, { max: values.life });
  }

  /**
   * One blast. Told twice about the same car (here and by the host) it happens once. With `car` false there is no
   * shell, wheels or scorch: something that blew up in the air.
   */
  blast(x, y, z, heading = 0, { car = true } = {}) {
    if (this.recent.some((r) => this.time - r.at < 3 && Math.hypot(r.x - x, r.z - z) < 3)) return false;
    this.recent.push({ x, z, at: this.time });
    if (!this.built) this.build();
    const floor = this.groundAt(x, z);
    const spread = (size) => (Math.random() - 0.5) * size;
    for (let i = 0; i < this.limits.fire; i++) {
      this.emit(this.fire, {
        x: x + spread(1.6), y: y + 0.8 + spread(0.8), z: z + spread(1.6), vx: spread(9), vy: 1 + Math.random() * 6,
        vz: spread(9), size: 0.5 + Math.random() * 0.7, life: 0.35 + Math.random() * 0.7
      });
    }
    for (let i = 0; i < this.limits.debris; i++) {
      this.emit(this.debris, { x, y: y + 1, z, vx: spread(14), vy: 3 + Math.random() * 8, vz: spread(14), spin: spread(12), life: 4, floor });
    }
    if (car) {
      const cos = Math.cos(heading), sin = Math.sin(heading);
      for (const side of [1, -1]) {
        this.emit(this.wheels, {
          x: x + cos * side * 0.8 + sin * side * 1.4, y: y + 0.4, z: z - sin * side * 0.8 + cos * side * 1.4,
          vx: cos * side * 6 + spread(3), vy: 4 + Math.random() * 3, vz: -sin * side * 6 + spread(3), spin: spread(10), life: 9, floor
        });
      }
      this.emit(this.scorches, { x, y: floor + 0.03, z, life: 90 });
      this.leaveWreck(x, floor, z, heading);
    }
    this.ring.position.set(x, floor + 0.3, z);
    this.ringAge = 0;
    this.light?.position.set(x, y + 2, z);
    this.flash = 1;
    return true;
  }

  leaveWreck(x, y, z, heading) {
    const mesh = this.body?.() ?? fallbackShell();
    mesh.position.set(x, y, z);
    // Blown a little off its wheels
    mesh.rotation.set(0, heading, (Math.random() - 0.5) * 0.12);
    this.root.add(mesh);
    this.wrecks.push({ x, y, z, heading, mesh, at: this.time, puff: 0 });
  }

  /** One frame; `seen(wreck)` keeps a burnt shell where it is while somebody could be looking. */
  update(dt, seen = () => true) {
    this.time += dt;
    this.recent = this.recent.filter((r) => this.time - r.at < 3);
    this.shake = Math.max(0, this.shake - dt * 1.6);
    if (!this.built) return;
    for (const wreck of this.wrecks) {
      wreck.puff -= dt;
      if (wreck.puff > 0 || this.time - wreck.at >= BURNS) continue;
      wreck.puff = this.limits.light ? 0.16 : 0.34;
      this.emit(this.smoke, {
        x: wreck.x + (Math.random() - 0.5), y: wreck.y + 1.4, z: wreck.z + (Math.random() - 0.5),
        vx: 0.5, vy: 2 + Math.random(), vz: 0.3, size: 0.5 + Math.random() * 0.4, life: 3.5
      });
      this.emit(this.fire, {
        x: wreck.x + (Math.random() - 0.5) * 1.6, y: wreck.y + 0.9, z: wreck.z + (Math.random() - 0.5) * 2.4,
        vy: 1.2, size: 0.28, life: 0.5
      });
    }
    for (const wreck of spentWrecks(this.wrecks, this.time, seen)) {
      this.root.remove(wreck.mesh);
      this.wrecks.splice(this.wrecks.indexOf(wreck), 1);
    }
    this.step(this.fire, dt, (p, age) => {
      _color.copy(HOT).lerp(FLAME, Math.min(1, age * 2)).lerp(SOOT, Math.max(0, age - 0.6) * 2);
      return p.size * (0.5 + age) * Math.min(1, (1 - age) * 3);
    });
    this.step(this.smoke, dt, (p, age) => p.size * (0.6 + age * 2) * Math.min(1, (1 - age) * 2));
    this.step(this.debris, dt, () => 1);
    this.step(this.wheels, dt, () => 1);
    this.step(this.scorches, dt, (p, age) => Math.min(1, (1 - age) * 6));
    if (this.ringAge !== null) {
      this.ringAge += dt;
      const age = this.ringAge / 0.45;
      this.ring.visible = age < 1;
      this.ring.scale.setScalar(1 + age * 11);
      this.ring.material.opacity = 0.7 * Math.max(0, 1 - age);
      if (age >= 1) this.ringAge = null;
    }
    this.flash = Math.max(0, this.flash - dt * 3);
    if (this.light) this.light.intensity = this.flash * 260 + (this.wrecks.length ? 6 : 0);
  }

  // Moves a pool's live items; thrown things fall, bounce and come to rest
  step(pooled, dt, sizeOf) {
    let moved = false;
    pooled.items.forEach((p, i) => {
      if (p.life <= 0) return;
      moved = true;
      p.life -= dt;
      if (p.floor !== undefined) p.vy -= GRAVITY * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.angle += p.spin * dt;
      if (p.floor !== undefined && p.y < p.floor + 0.14) {
        p.y = p.floor + 0.14;
        p.vy = Math.abs(p.vy) > 1.5 ? -p.vy * 0.35 : 0;
        p.vx *= 0.7;
        p.vz *= 0.7;
        p.spin *= 0.6;
      }
      const age = 1 - Math.max(0, p.life) / p.max;
      _color.copy(SOOT);
      const size = p.life > 0 ? sizeOf(p, age) : 0;
      _dummy.position.set(p.x, p.y, p.z);
      _dummy.rotation.set(p.angle, p.angle * 0.5, 0);
      _dummy.scale.setScalar(size);
      _dummy.updateMatrix();
      pooled.mesh.setMatrixAt(i, _dummy.matrix);
      pooled.mesh.setColorAt(i, _color);
    });
    if (!moved) return;
    pooled.mesh.instanceMatrix.needsUpdate = true;
    pooled.mesh.instanceColor.needsUpdate = true;
  }

  reset() {
    for (const wreck of this.wrecks) this.root.remove(wreck.mesh);
    this.wrecks = [];
    this.recent = [];
    this.shake = 0;
  }
}

// A charred body and cabin, for a map that has no car model to give
function fallbackShell() {
  const material = new THREE.MeshStandardNodeMaterial({ color: 0x17130f, roughness: 0.9 });
  const group = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.6, 4.3), material);
  body.position.y = 0.6;
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.45, 1.9), material);
  cabin.position.set(0, 1.1, -0.45);
  group.add(body, cabin);
  return group;
}
