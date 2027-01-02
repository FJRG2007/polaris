// What a police unit looks like in the city: the patrol car, the dark armored one and the helicopter.
import { allBroken } from '../../../engine/shooter/vehicles/glass.js';
import * as THREE from 'three/webgpu';
import { buildModel } from './remote-players.js';
import { BODY_SPECS, buildLightbarGeometry, createLightbarMaterial } from './cars.js';

let lightbar = null;

/** A burnt-out car: the saloon charred black with every window gone. */
export function createWreckBody() {
  const { root } = buildModel('car', 0x14100d);
  root.traverse((part) => {
    part.userData.glass = allBroken();
  });
  return root;
}

/** A body for a unit of this kind, facing +z at the origin: { root, rotors }. */
export function createPoliceBody(kind) {
  if (kind === 'heli') return buildModel('helicopter', 0x1d2433);
  const armored = kind === 'tactical';
  const model = buildModel('car', armored ? 0x1d2433 : 0xf4f6fa);
  lightbar ??= { geometry: buildLightbarGeometry(BODY_SPECS.sedan), material: createLightbarMaterial() };
  model.root.add(new THREE.Mesh(lightbar.geometry, lightbar.material));
  // Taller and wider than a patrol car, so the two are told apart at a glance
  if (armored) model.root.scale.set(1.12, 1.18, 1.05);
  return model;
}
