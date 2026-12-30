// js/shot-effects.js
// What a shot leaves on screen: muzzle flash, tracer, sparks and bullet holes. Everything is pooled and built once, so
// the effects allocate nothing per shot and the number alive is capped by the graphics level. The one point light
// stays in the scene at intensity 0, so lighting it never recompiles a material.
import * as THREE from 'three/webgpu';

const EFFECT_LIMITS = {
  low: { tracers: 6, sparks: 24, decals: 16, burst: 3, light: false },
  medium: { tracers: 10, sparks: 64, decals: 40, burst: 5, light: false },
  high: { tracers: 16, sparks: 128, decals: 80, burst: 7, light: true },
  ultra: { tracers: 20, sparks: 160, decals: 120, burst: 9, light: true }
};

const FLASH_SECONDS = 0.06;
const SPARK_SECONDS = 0.3;
const TRACER_SPEED = 260; // m/s
const TRACER_LENGTH = 5;
const LIGHT_INTENSITY = 25;

const _position = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _quaternion = new THREE.Quaternion();
const _matrix = new THREE.Matrix4();
const _z = new THREE.Vector3(0, 0, 1);
const _normal = new THREE.Vector3();
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);

/** A four-pointed glow drawn into a small texture, without a canvas or a file. */
function flashTexture(size = 64) {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = ((x + 0.5) / size) * 2 - 1, v = ((y + 0.5) / size) * 2 - 1;
      const r = Math.hypot(u, v);
      const core = Math.max(0, 1 - r * 2.2);
      const rays = Math.max(0, 1 - r) * Math.max(0, 1 - Math.min(Math.abs(u), Math.abs(v)) * 9);
      const i = (y * size + x) * 4;
      data[i] = 255;
      data[i + 1] = Math.round(170 + 85 * core);
      data[i + 2] = Math.round(80 + 160 * core);
      data[i + 3] = Math.round(Math.min(1, core + rays) * 255);
    }
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.needsUpdate = true;
  return texture;
}

function glow(color, opacity = 1, map = null) {
  return new THREE.MeshBasicNodeMaterial({
    color, map, opacity, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide
  });
}

function instanced(geometry, material, count) {
  const mesh = new THREE.InstancedMesh(geometry, material, count);
  for (let i = 0; i < count; i++) mesh.setMatrixAt(i, ZERO);
  mesh.frustumCulled = false;
  return mesh;
}

class ShotEffects {
  constructor(root, level = 'high') {
    this.limits = EFFECT_LIMITS[level] ?? EFFECT_LIMITS.high;
    const { tracers, sparks, decals, light } = this.limits;

    const streak = new THREE.BoxGeometry(0.025, 0.025, 1);
    const tracerMaterial = glow(0xffd890, 0.85);
    this.tracers = Array.from({ length: tracers }, () => {
      const mesh = new THREE.Mesh(streak, tracerMaterial);
      mesh.visible = false;
      mesh.frustumCulled = false;
      root.add(mesh);
      return { mesh, from: new THREE.Vector3(), direction: new THREE.Vector3(), length: 0, age: 0 };
    });
    this.tracerIndex = 0;

    this.sparks = instanced(new THREE.BoxGeometry(0.014, 0.014, 0.09), glow(0xffa040), sparks);
    this.sparkState = Array.from({ length: sparks }, () => ({ position: new THREE.Vector3(), velocity: new THREE.Vector3(), life: 0 }));
    this.sparkIndex = 0;
    root.add(this.sparks);

    const hole = new THREE.MeshBasicNodeMaterial({ color: 0x0b0a09, transparent: true, opacity: 0.8, depthWrite: false });
    hole.polygonOffset = true;
    hole.polygonOffsetFactor = -4;
    this.decals = instanced(new THREE.CircleGeometry(0.06, 8), hole, decals);
    this.decalIndex = 0;
    root.add(this.decals);

    const material = glow(0xffffff, 1, flashTexture());
    const plane = new THREE.PlaneGeometry(1, 1);
    this.flash = new THREE.Group();
    // One face towards the shooter and two along the barrel, so it reads from any side
    const front = new THREE.Mesh(plane, material);
    const side = new THREE.Mesh(plane, material);
    side.rotation.y = Math.PI / 2;
    const flat = new THREE.Mesh(plane, material);
    flat.rotation.x = Math.PI / 2;
    this.flash.add(front, side, flat);
    this.flash.visible = false;
    root.add(this.flash);
    this.flashLife = 0;
    this.light = light ? new THREE.PointLight(0xffb060, 0, 12, 2) : null;
    if (this.light) root.add(this.light);
  }

  /** A muzzle flash at `position`, facing along `quaternion`, `size` metres across. */
  muzzle(position, quaternion, size) {
    this.flash.position.copy(position);
    this.flash.quaternion.copy(quaternion);
    this.flash.rotateZ(Math.random() * Math.PI);
    this.flash.scale.setScalar(size);
    this.flash.visible = true;
    this.flashLife = FLASH_SECONDS;
    if (this.light) {
      this.light.position.copy(position);
      this.light.intensity = LIGHT_INTENSITY;
    }
  }

  tracer(from, to) {
    const t = this.tracers[this.tracerIndex++ % this.tracers.length];
    t.from.copy(from);
    t.direction.copy(to).sub(from);
    t.length = t.direction.length();
    if (t.length < 0.01) return;
    t.direction.divideScalar(t.length);
    t.age = 0;
    t.mesh.quaternion.setFromUnitVectors(_z, t.direction);
    this.placeTracer(t);
    t.mesh.visible = true;
  }

  placeTracer(t) {
    const head = Math.min(t.length, TRACER_LENGTH + t.age * TRACER_SPEED);
    const tail = Math.min(head, t.age * TRACER_SPEED);
    t.mesh.position.copy(t.from).addScaledVector(t.direction, (head + tail) / 2);
    t.mesh.scale.z = Math.max(0.001, head - tail);
  }

  /** Sparks thrown off a surface, and a bullet hole on it when `hole` is set. */
  impact(point, normal, hole = false) {
    for (let i = 0; i < this.limits.burst; i++) {
      const s = this.sparkState[this.sparkIndex++ % this.sparkState.length];
      s.position.set(point.x, point.y, point.z);
      s.velocity.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(5).addScaledVector(normal, 3);
      s.life = SPARK_SECONDS;
    }
    if (!hole) return;
    _position.set(point.x, point.y, point.z).addScaledVector(normal, 0.006);
    _quaternion.setFromUnitVectors(_z, _normal.copy(normal));
    _matrix.compose(_position, _quaternion, _scale.setScalar(0.7 + Math.random() * 0.6));
    this.decals.setMatrixAt(this.decalIndex++ % this.decals.count, _matrix);
    this.decals.instanceMatrix.needsUpdate = true;
  }

  update(dt) {
    if (this.flashLife > 0) {
      this.flashLife -= dt;
      if (this.light) this.light.intensity = LIGHT_INTENSITY * Math.max(0, this.flashLife / FLASH_SECONDS);
      if (this.flashLife <= 0) this.flash.visible = false;
    }
    for (const t of this.tracers) {
      if (!t.mesh.visible) continue;
      t.age += dt;
      if (t.age * TRACER_SPEED >= t.length) t.mesh.visible = false;
      else this.placeTracer(t);
    }
    let moved = false;
    for (let i = 0; i < this.sparkState.length; i++) {
      const s = this.sparkState[i];
      if (s.life <= 0) continue;
      moved = true;
      s.life -= dt;
      if (s.life <= 0) {
        this.sparks.setMatrixAt(i, ZERO);
        continue;
      }
      s.velocity.y -= 9.8 * dt;
      s.position.addScaledVector(s.velocity, dt);
      _quaternion.setFromUnitVectors(_z, _normal.copy(s.velocity).normalize());
      _matrix.compose(s.position, _quaternion, _scale.setScalar(s.life / SPARK_SECONDS));
      this.sparks.setMatrixAt(i, _matrix);
    }
    if (moved) this.sparks.instanceMatrix.needsUpdate = true;
  }
}

/** The outward normal of the box face a point on a collider lies on, written into `out`. */
function surfaceNormal(box, point, out) {
  let best = Math.abs(point.x - box.minX);
  out.set(-1, 0, 0);
  const face = (distance, x, y, z) => {
    if (distance >= best) return;
    best = distance;
    out.set(x, y, z);
  };
  face(Math.abs(point.x - box.maxX), 1, 0, 0);
  face(Math.abs(point.z - box.minZ), 0, 0, -1);
  face(Math.abs(point.z - box.maxZ), 0, 0, 1);
  face(Math.abs(point.y - (box.maxY ?? Infinity)), 0, 1, 0);
  return out;
}

export { EFFECT_LIMITS, ShotEffects, surfaceNormal };
