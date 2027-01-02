// Smoke, flames and the blast of a damaged vehicle: one pool of puffs that rise, grow and shrink away.

import * as THREE from 'three/webgpu';

const PUFFS = 160;
const SMOKE = new THREE.Color(0x5b5f66);
const FLAME = new THREE.Color(0xff7a1a);

export function createDamageFx(scene) {
  const mesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0),
    new THREE.MeshBasicNodeMaterial({ transparent: true, opacity: 0.75, depthWrite: false }), PUFFS);
  mesh.frustumCulled = false;
  const puffs = Array.from({ length: PUFFS }, () => ({ life: 0, max: 1 }));
  const dummy = new THREE.Object3D();
  dummy.scale.setScalar(0);
  dummy.updateMatrix();
  for (let i = 0; i < PUFFS; i++) {
    mesh.setMatrixAt(i, dummy.matrix);
    mesh.setColorAt(i, SMOKE);
  }
  scene.add(mesh);
  let cursor = 0, live = 0, wait = 0;

  function puff(x, y, z, color, size, life, spread) {
    const i = cursor;
    cursor = (cursor + 1) % PUFFS;
    const jitter = () => (Math.random() - 0.5) * spread;
    Object.assign(puffs[i], { x, y, z, vx: jitter(), vy: 1 + Math.random() + Math.abs(jitter()) * 0.5, vz: jitter(), size, life, max: life });
    mesh.setColorAt(i, color);
    mesh.instanceColor.needsUpdate = true;
    live = Math.max(live, life);
  }

  return {
    /** What rises off a vehicle at `stage` standing at (x, y, z); call once a frame for each, then `update`. */
    smoulder(x, y, z, stage) {
      if (wait > 0) return;
      puff(x, y + 1, z, SMOKE, 0.28, 1.4, 0.8);
      if (stage === 'fire') puff(x, y + 0.9, z, FLAME, 0.3, 0.5, 1.4);
    },
    blast(x, y, z) {
      for (let i = 0; i < 40; i++) puff(x, y + 0.8, z, i % 3 ? FLAME : SMOKE, 0.7, 0.6 + Math.random(), 9);
    },
    update(dt) {
      wait = wait > 0 ? wait - dt : 0.09;
      if (live <= 0) return;
      live -= dt;
      for (let i = 0; i < PUFFS; i++) {
        const p = puffs[i];
        if (p.life <= 0) continue;
        p.life -= dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        const age = 1 - Math.max(0, p.life) / p.max;
        dummy.position.set(p.x, p.y, p.z);
        dummy.scale.setScalar(p.life > 0 ? p.size * (0.5 + age) * Math.min(1, (1 - age) * 3) : 0);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
    }
  };
}
