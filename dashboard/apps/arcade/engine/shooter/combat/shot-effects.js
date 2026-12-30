// js/shot-effects.js
// What a shot leaves on screen: muzzle flash, tracer, ejected case, sparks, dust and bullet holes. Everything is pooled and built once, so
// the effects allocate nothing per shot and the number alive is capped by the graphics level. The one point light
// stays in the scene at intensity 0, so lighting it never recompiles a material.
import * as THREE from 'three/webgpu';

const EFFECT_LIMITS = {
  low: { tracers: 6, sparks: 24, decals: 16, burst: 3, flashes: 2, shells: 6, dust: 8, light: false },
  medium: { tracers: 10, sparks: 64, decals: 40, burst: 5, flashes: 4, shells: 14, dust: 16, light: false },
  high: { tracers: 16, sparks: 128, decals: 80, burst: 7, flashes: 6, shells: 28, dust: 32, light: true },
  ultra: { tracers: 20, sparks: 160, decals: 120, burst: 9, flashes: 8, shells: 40, dust: 40, light: true }
};

const FLASH_SECONDS = 0.06;
const SPARK_SECONDS = 0.3;
const TRACER_SPEED = 260; // m/s
const TRACER_LENGTH = 5;
const LIGHT_INTENSITY = 25;
const SHELL_SECONDS = 1.6;
const DUST_SECONDS = 0.55;

// How each surface answers a round: the sparks' color and share of the burst, the dust, whether a hole stays and the
// sound it makes (audio/weapon-samples.js)
const SURFACES = {
  concrete: { spark: 0xffb060, share: 0.8, dust: 0xa8a29a, hole: true, sound: 'thud' },
  wall: { spark: 0xffb060, share: 0.6, dust: 0xb9aa96, hole: true, sound: 'thud' },
  metal: { spark: 0xfff2c0, share: 1.6, dust: null, hole: true, sound: 'ping' },
  wood: { spark: 0xb07840, share: 0.6, dust: 0x8a6a45, hole: true, sound: 'soft' },
  soil: { spark: 0x8a6a40, share: 0.4, dust: 0x7a6248, hole: true, sound: 'soft' },
  glass: { spark: 0xd8f2ff, share: 1.4, dust: 0xcfe6ef, hole: true, sound: 'ping' },
  water: { spark: 0x9fd4ff, share: 1, dust: 0xd8ecff, hole: false, sound: 'splash' },
  body: { spark: 0xb01818, share: 0.7, dust: 0x6a1010, hole: false, sound: 'soft' }
};
const SURFACE_ALIASES = {
  asphalt: 'concrete', road: 'concrete', brick: 'wall', grass: 'soil', dirt: 'soil', sand: 'soil',
  earth: 'soil', snow: 'soil'
};

/** The effect style for a surface by the name a world gives it; anything unknown is concrete. */
function surfaceStyle(name) {
  return SURFACES[name] ?? SURFACES[SURFACE_ALIASES[name]] ?? SURFACES.concrete;
}

const _position = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _quaternion = new THREE.Quaternion();
const _matrix = new THREE.Matrix4();
const _z = new THREE.Vector3(0, 0, 1);
const _normal = new THREE.Vector3();
const _color = new THREE.Color();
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
    const { tracers, sparks, decals, light, flashes, shells, dust } = this.limits;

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

    // Sparks are tinted per surface; the color buffer exists from the start so the pipeline never changes
    this.sparks.material.color.set(0xffffff);
    for (let i = 0; i < sparks; i++) this.sparks.setColorAt(i, _color.set(0xffa040));

    const puff = new THREE.MeshBasicNodeMaterial({ color: 0xffffff, transparent: true, opacity: 0.32, depthWrite: false });
    this.dust = instanced(new THREE.IcosahedronGeometry(0.5, 0), puff, dust);
    for (let i = 0; i < dust; i++) this.dust.setColorAt(i, _color.set(0xa8a29a));
    this.dustState = Array.from({ length: dust }, () => ({ position: new THREE.Vector3(), drift: new THREE.Vector3(), life: 0 }));
    this.dustIndex = 0;
    root.add(this.dust);

    const brass = new THREE.MeshStandardNodeMaterial({ color: 0xd8a33c, roughness: 0.35, metalness: 0.9, emissive: 0x2a1c05 });
    this.shells = instanced(new THREE.CylinderGeometry(0.008, 0.008, 0.034, 6), brass, shells);
    this.shellState = Array.from({ length: shells }, () => ({
      position: new THREE.Vector3(), velocity: new THREE.Vector3(), spin: new THREE.Euler(), rate: 0, floor: 0, scale: 1, life: 0
    }));
    this.shellIndex = 0;
    root.add(this.shells);

    const material = glow(0xffffff, 1, flashTexture());
    const plane = new THREE.PlaneGeometry(1, 1);
    this.flashes = Array.from({ length: flashes }, () => {
      const group = new THREE.Group();
      // One face towards the shooter and two along the barrel, so it reads from any side
      const front = new THREE.Mesh(plane, material);
      const side = new THREE.Mesh(plane, material);
      side.rotation.y = Math.PI / 2;
      const flat = new THREE.Mesh(plane, material);
      flat.rotation.x = Math.PI / 2;
      group.add(front, side, flat);
      group.visible = false;
      root.add(group);
      return { group, life: 0 };
    });
    this.flashIndex = 0;
    this.lightLife = 0;
    this.light = light ? new THREE.PointLight(0xffb060, 0, 12, 2) : null;
    if (this.light) root.add(this.light);
  }

  /** A muzzle flash at `position`, facing along `quaternion`, `size` metres across. The light follows the newest. */
  muzzle(position, quaternion, size) {
    const flash = this.flashes[this.flashIndex++ % this.flashes.length];
    flash.group.position.copy(position);
    flash.group.quaternion.copy(quaternion);
    flash.group.rotateZ(Math.random() * Math.PI);
    flash.group.scale.setScalar(size);
    flash.group.visible = true;
    flash.life = FLASH_SECONDS;
    if (this.light) {
      this.light.position.copy(position);
      this.light.intensity = LIGHT_INTENSITY;
      this.lightLife = FLASH_SECONDS;
    }
  }

  /** A spent case thrown to `right` of the weapon, bouncing on `floor`. */
  eject(position, right, floor, scale = 1) {
    const s = this.shellState[this.shellIndex++ % this.shellState.length];
    s.position.copy(position);
    s.velocity.copy(right).multiplyScalar(1.4 + Math.random() * 0.8);
    s.velocity.y += 1.3 + Math.random() * 0.7;
    s.spin.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
    s.rate = 9 + Math.random() * 14;
    s.floor = floor + 0.01;
    s.scale = scale;
    s.life = SHELL_SECONDS;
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

  /** Sparks and dust thrown off a surface in its own way, and a bullet hole when `hole` is set and it keeps one. */
  impact(point, normal, hole = false, surface = 'concrete') {
    const style = surfaceStyle(surface);
    const count = Math.max(1, Math.round(this.limits.burst * style.share));
    for (let i = 0; i < count; i++) {
      const index = this.sparkIndex++ % this.sparkState.length;
      const s = this.sparkState[index];
      s.position.set(point.x, point.y, point.z);
      s.velocity.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(5).addScaledVector(normal, 3);
      s.life = SPARK_SECONDS;
      this.sparks.setColorAt(index, _color.set(style.spark));
    }
    this.sparks.instanceColor.needsUpdate = true;
    if (style.dust !== null) {
      const index = this.dustIndex++ % this.dustState.length;
      const d = this.dustState[index];
      d.position.set(point.x, point.y, point.z).addScaledVector(normal, 0.08);
      d.drift.copy(normal).multiplyScalar(0.6);
      d.life = DUST_SECONDS;
      this.dust.setColorAt(index, _color.set(style.dust));
      this.dust.instanceColor.needsUpdate = true;
    }
    if (!hole || !style.hole) return;
    _position.set(point.x, point.y, point.z).addScaledVector(normal, 0.006);
    _quaternion.setFromUnitVectors(_z, _normal.copy(normal));
    _matrix.compose(_position, _quaternion, _scale.setScalar(0.7 + Math.random() * 0.6));
    this.decals.setMatrixAt(this.decalIndex++ % this.decals.count, _matrix);
    this.decals.instanceMatrix.needsUpdate = true;
  }

  updateDust(dt) {
    let moved = false;
    for (let i = 0; i < this.dustState.length; i++) {
      const d = this.dustState[i];
      if (d.life <= 0) continue;
      moved = true;
      d.life -= dt;
      const age = 1 - Math.max(0, d.life) / DUST_SECONDS;
      d.position.addScaledVector(d.drift, dt);
      // Grows as it spreads, then thins away
      const size = d.life <= 0 ? 0 : (0.08 + age * 0.42) * Math.min(1, (1 - age) * 2.5);
      _matrix.compose(d.position, _quaternion.identity(), _scale.setScalar(size));
      this.dust.setMatrixAt(i, _matrix);
    }
    if (moved) this.dust.instanceMatrix.needsUpdate = true;
  }

  updateShells(dt) {
    let moved = false;
    for (let i = 0; i < this.shellState.length; i++) {
      const s = this.shellState[i];
      if (s.life <= 0) continue;
      moved = true;
      s.life -= dt;
      if (s.life <= 0) {
        this.shells.setMatrixAt(i, ZERO);
        continue;
      }
      s.velocity.y -= 9.8 * dt;
      s.position.addScaledVector(s.velocity, dt);
      if (s.position.y < s.floor) {
        s.position.y = s.floor;
        s.velocity.set(s.velocity.x * 0.5, -s.velocity.y * 0.35, s.velocity.z * 0.5);
        s.rate *= 0.5;
      }
      s.spin.x += s.rate * dt;
      s.spin.z += s.rate * 0.6 * dt;
      _matrix.compose(s.position, _quaternion.setFromEuler(s.spin), _scale.setScalar(s.scale));
      this.shells.setMatrixAt(i, _matrix);
    }
    if (moved) this.shells.instanceMatrix.needsUpdate = true;
  }

  update(dt) {
    for (const flash of this.flashes) {
      if (flash.life <= 0) continue;
      flash.life -= dt;
      if (flash.life <= 0) flash.group.visible = false;
    }
    if (this.light && this.lightLife > 0) {
      this.lightLife -= dt;
      this.light.intensity = LIGHT_INTENSITY * Math.max(0, this.lightLife / FLASH_SECONDS);
    }
    this.updateDust(dt);
    this.updateShells(dt);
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

export { EFFECT_LIMITS, ShotEffects, surfaceNormal, surfaceStyle };
