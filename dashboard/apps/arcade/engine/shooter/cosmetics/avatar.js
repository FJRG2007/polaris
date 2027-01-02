// What one drawn person wears and flies with: dresses their rig in an outfit, keeps the accessories on its bones, and in
// a drop poses them under their glider with a shadow below. One per person who can be told apart: this player, each of
// the others, and the ones on the match screen.

import * as THREE from 'three/webgpu';
import { OUTFITS } from './outfits.js';
import { buildGlider, release } from './gliders.js';
import { PERSON_BONES } from '../characters/pedestrians.js';
import { readLook } from '../../../src/lib/cosmetics/catalog.ts';

const OPEN_SECONDS = 0.55;
const CLOSE_SECONDS = 0.6;

const _q = new THREE.Quaternion();
const _t = new THREE.Vector3();
const _s = new THREE.Vector3();

export class Avatar {
  /** @param {THREE.Scene} scene @param {{ detail?: number }} [options] 1 draws the lighter glider */
  constructor(scene, { detail = 2 } = {}) {
    this.scene = scene;
    this.detail = detail;
    this.look = readLook(null);
    this.rig = null;
    this.outfit = null; // accessories, a group per bone
    this.glider = null;
    this.shadow = null;
    this.open = 0; // 0 folded .. 1 open
    this.flying = false;
    this.time = 0;
    this.bank = 0;
    this.heading = 0;
  }

  /** Dresses `rig` in `look`; cheap to call every frame. */
  dress(rig, look) {
    const next = readLook(look);
    if (rig === this.rig && next.outfit === this.look.outfit && next.glider === this.look.glider) return;
    if (next.glider !== this.look.glider && this.glider) {
      release(this.glider.group);
      this.glider = null;
    }
    this.rig = rig;
    this.look = next;
    const { colors, pieces } = OUTFITS[next.outfit];
    rig.setOutfit?.(colors);
    if (this.outfit) release(this.outfit.root);
    this.outfit = null;
    if (!pieces.length) return;
    const root = new THREE.Group();
    const bones = new Map();
    for (const [bone, shape, color, position, rotation] of pieces) {
      let group = bones.get(bone);
      if (!group) {
        group = new THREE.Group();
        group.matrixAutoUpdate = false;
        bones.set(bone, group);
        root.add(group);
      }
      const mesh = new THREE.Mesh(shape(), new THREE.MeshStandardNodeMaterial({ color, roughness: 0.7, side: THREE.DoubleSide }));
      mesh.position.set(...position);
      if (rotation) mesh.rotation.set(...rotation);
      mesh.castShadow = true;
      group.add(mesh);
    }
    root.visible = false;
    this.scene.add(root);
    this.outfit = { root, bones };
  }

  /** After the rig is posed: the accessories go where its bones are, or away while it is not drawn. */
  sync(visible) {
    const outfit = this.outfit;
    if (!outfit) return;
    outfit.root.visible = Boolean(visible);
    if (!visible) return;
    const pose = this.rig.pose;
    for (const [bone, group] of outfit.bones) {
      const o = PERSON_BONES[bone] * 8;
      _q.set(pose[o], pose[o + 1], pose[o + 2], pose[o + 3]);
      _t.set(pose[o + 4], pose[o + 5], pose[o + 6]);
      group.matrix.compose(_t, _q, _s.setScalar(pose[o + 7]));
      group.matrixWorldNeedsUpdate = true;
    }
    outfit.root.updateMatrixWorld(true);
  }

  build() {
    this.glider ??= buildGlider(this.look.glider, this.detail);
    if (!this.glider.group.parent) this.scene.add(this.glider.group);
    return this.glider;
  }

  /**
   * One frame in the air. `at`: { x, y, z, heading, mode: 'fall' | 'glide', dive (0..1), ground (height under them) }.
   */
  air(dt, { x, y, z, heading, mode, dive = 0, ground = 0 }) {
    const rig = this.rig;
    if (!rig?.fly) return;
    this.time += dt;
    const turn = Math.atan2(Math.sin(heading - this.heading), Math.cos(heading - this.heading));
    this.heading = heading;
    const lean = this.flying ? Math.max(-0.45, Math.min(0.45, (-turn / Math.max(dt, 1e-3)) * 0.18)) : 0;
    this.bank += (lean - this.bank) * (1 - Math.exp(-dt * 5));
    this.flying = true;
    const gliding = mode === 'glide';
    this.open = gliding ? Math.min(1, this.open + dt / OPEN_SECONDS) : 0;
    let glider = null;
    if (gliding) {
      glider = this.build();
      glider.group.position.set(x, y, z);
      glider.group.rotation.set(0, heading, this.bank, 'YXZ');
      glider.group.visible = true;
      glider.open(this.open);
      glider.update(this.time);
      glider.group.updateMatrixWorld(true);
    } else if (this.glider) this.glider.group.visible = false;
    rig.fly(x, y, z, heading, { mode, dive, bank: this.bank, hands: glider?.hands, time: this.time });
    this.shade(x, ground, z, y - ground);
  }

  shade(x, y, z, height) {
    if (!this.shadow) {
      this.shadow = new THREE.Mesh(new THREE.CircleGeometry(1, 20).rotateX(-Math.PI / 2),
        new THREE.MeshBasicNodeMaterial({ color: 0x000000, transparent: true, opacity: 0.35, depthWrite: false }));
      this.scene.add(this.shadow);
    }
    const k = Math.max(0, Math.min(1, height / 120));
    this.shadow.visible = true;
    this.shadow.position.set(x, y + 0.06, z);
    this.shadow.scale.setScalar((this.open ? 1.5 : 0.7) * (1 - 0.5 * k));
    this.shadow.material.opacity = 0.45 * (1 - 0.75 * k);
    this.shadow.updateMatrixWorld(true);
  }

  /** One frame on the ground: after a drop the knees take it and the glider folds away behind. */
  ground(dt) {
    if (this.flying) {
      this.flying = false;
      this.rig?.touchDown?.();
      if (this.shadow) this.shadow.visible = false;
    }
    if (this.open <= 0) return;
    this.open = Math.max(0, this.open - dt / CLOSE_SECONDS);
    const glider = this.glider;
    if (!glider) return;
    glider.group.visible = this.open > 0;
    glider.group.position.y -= dt * 2.4;
    glider.open(this.open);
    glider.group.updateMatrixWorld(true);
  }

  /** Nothing of theirs is drawn: they are out of sight, or out of the game. */
  hide() {
    this.flying = false;
    this.open = 0;
    if (this.outfit) this.outfit.root.visible = false;
    if (this.glider) this.glider.group.visible = false;
    if (this.shadow) this.shadow.visible = false;
  }

  dispose() {
    for (const root of [this.outfit?.root, this.glider?.group, this.shadow]) if (root) release(root);
    this.outfit = this.glider = this.shadow = this.rig = null;
  }
}
