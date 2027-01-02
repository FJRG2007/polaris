// What stands behind the match screen: a rooftop at dusk with the player's character in the middle, whoever else is in
// the session beside them with their names, and a camera that drifts round. Built when the screen opens, released when
// the match starts, and drawn with the game's own renderer.

import { t } from '../i18n.js';
import * as THREE from 'three/webgpu';
import { Avatar } from '../cosmetics/avatar.js';
import { buildGlider, release } from '../cosmetics/gliders.js';
import { PersonCrowd, PersonRig } from '../characters/pedestrians.js';

const MOST = 6;
const SPACING = 1.25;
const ORBIT = 0.22; // radians either side
const DETAIL = {
  low: { towers: 14, windows: 120 },
  medium: { towers: 26, windows: 320 },
  high: { towers: 40, windows: 700 },
  ultra: { towers: 48, windows: 900 }
};

const _at = new THREE.Vector3();
const _dummy = new THREE.Object3D();

/** Where the n-th member stands: the player in the middle, the others taking turns to either side, a step back. */
export function standAt(index) {
  const side = index % 2 ? 1 : -1;
  const rank = Math.ceil(index / 2);
  return { x: side * rank * SPACING, z: -rank * 0.35 };
}

export class LobbyScene {
  /** @param {HTMLElement} host where the name tags go */
  constructor(host, quality) {
    this.detail = DETAIL[quality] ?? DETAIL.medium;
    this.time = 0;
    this.rigs = [];
    this.avatars = [];
    this.preview = null; // this player's glider, small beside them
    this.tags = document.createElement('div');
    this.tags.className = 'lobby-tags';
    host.append(this.tags);
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x3d2f57);
    this.scene.fog = new THREE.Fog(0x6d4a63, 30, 140);
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.1, 300);
    const sun = new THREE.DirectionalLight(0xffa463, 2.6);
    sun.position.set(-6, 5, 4);
    this.scene.add(sun, new THREE.HemisphereLight(0x8a9cff, 0x3a2c2a, 1.3));
    this.build();
    this.crowd = new PersonCrowd(MOST, { farDistance: 40, outline: true });
    this.scene.add(...this.crowd.meshes);
  }

  build() {
    const box = new THREE.BoxGeometry(1, 1, 1);
    const block = (color, x, y, z, w, h, d) => {
      const mesh = new THREE.Mesh(box, new THREE.MeshStandardNodeMaterial({ color, roughness: 0.9 }));
      mesh.position.set(x, y, z);
      mesh.scale.set(w, h, d);
      this.scene.add(mesh);
    };
    // The roof, its parapet and a little of what a roof carries
    block(0x3b3a40, 0, -0.5, 0, 14, 1, 10);
    for (const [x, z, w, d] of [[0, -5, 14, 0.4], [-7, 0, 0.4, 10], [7, 0, 0.4, 10]]) block(0x6b5a52, x, 0.35, z, w, 0.7, d);
    block(0x80868c, -5, 0.6, -3.4, 1.6, 1.2, 1.2);
    block(0x80868c, 5.2, 0.45, -3.2, 1.2, 0.9, 1.6);
    block(0x5a4a3c, 4.6, 2.4, -4.2, 1.4, 1.6, 1.4);
    for (const dx of [-0.5, 0.5]) block(0x2c2a2a, 4.6 + dx, 0.8, -4.2, 0.12, 1.6, 0.12);
    // The city beyond: towers with some of their windows lit, the same ones every time
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const towers = [];
    for (let i = 0; i < this.detail.towers; i++) {
      const angle = -Math.PI * 0.08 - Math.PI * 0.84 * (i / this.detail.towers);
      const radius = 30 + random() * 45;
      const tower = { x: Math.cos(angle) * radius, z: Math.sin(angle) * radius, w: 4 + random() * 5, top: -4 + random() * 22 };
      block(0x221f33, tower.x, tower.top - 20, tower.z, tower.w, 40, tower.w);
      towers.push(tower);
    }
    const panes = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.4, 0.55),
      new THREE.MeshBasicNodeMaterial({ color: 0xffcf7a }), this.detail.windows);
    for (let i = 0; i < this.detail.windows; i++) {
      const tower = towers[i % towers.length];
      _dummy.position.set(tower.x + (Math.floor(random() * 4) - 1.5) * tower.w * 0.22,
        tower.top - 1 - Math.floor(random() * 14) * 1.1, tower.z + tower.w / 2 + 0.02);
      _dummy.updateMatrix();
      panes.setMatrixAt(i, _dummy.matrix);
    }
    this.scene.add(panes);
  }

  /**
   * One frame. `members` is [{ id, name, ready, host, look }], this player first.
   */
  update(dt, members, width, height) {
    this.time += dt;
    const shown = members.slice(0, MOST);
    const aspect = width / Math.max(1, height);
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    // Further back on a narrow screen, so everybody fits
    const distance = 5.2 + shown.length * 0.35 + Math.max(0, 1.4 - aspect) * 5;
    const angle = Math.sin(this.time * 0.18) * ORBIT;
    this.camera.position.set(Math.sin(angle) * distance, 1.7, Math.cos(angle) * distance);
    // Looking below them leaves the lower part of the screen to the cards
    this.camera.lookAt(0, 0.55, 0);
    this.camera.updateMatrixWorld();
    this.crowd.begin();
    while (this.tags.children.length > shown.length) this.tags.lastChild.remove();
    shown.forEach((member, i) => {
      this.rigs[i] ??= new PersonRig({ seed: [...String(member.id)].reduce((sum, c) => sum + c.charCodeAt(0), 0) * 0.618 });
      const { x, z } = standAt(i);
      this.rigs[i].update(dt, x, z, 0, () => 0, member, 0);
      this.crowd.add(this.rigs[i], 0);
      this.avatars[i] ??= new Avatar(this.scene);
      this.avatars[i].dress(this.rigs[i], member.look);
      this.avatars[i].sync(true);
      const tag = this.tags.children[i] ?? this.tags.appendChild(document.createElement('div'));
      const label = member.ready ? t('lobby.isReady', member) : member.host ? t('lobby.isHost', member) : member.name;
      if (tag.textContent !== label) tag.textContent = label;
      tag.classList.toggle('ready', Boolean(member.ready));
      _at.set(x, 2.15, z).project(this.camera);
      tag.style.transform = `translate(${((_at.x + 1) / 2) * width}px, ${((1 - _at.y) / 2) * height}px) translate(-50%, -100%)`;
    });
    for (const spare of this.avatars.slice(shown.length)) spare.hide();
    this.crowd.end();
    this.showGlider(shown[0]?.look?.glider);
  }

  showGlider(id) {
    if (this.preview && this.preview.id !== id) {
      release(this.preview.group);
      this.preview = null;
    }
    if (!id) return;
    if (!this.preview) {
      this.preview = { id, ...buildGlider(id) };
      this.preview.group.scale.setScalar(0.38);
      this.scene.add(this.preview.group);
    }
    const { group } = this.preview;
    group.position.set(-1.35, 0.25 + Math.sin(this.time * 1.4) * 0.05, 0.8);
    group.rotation.y = this.time * 0.5;
    this.preview.update(this.time);
    group.updateMatrixWorld(true);
  }

  render(renderer) {
    renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.tags.remove();
    // The people's shapes are shared with the game's own crowd: they are not this scene's to free
    this.scene.remove(...this.crowd.meshes);
    this.scene.traverse((part) => {
      part.geometry?.dispose();
      part.material?.dispose?.();
    });
  }
}
