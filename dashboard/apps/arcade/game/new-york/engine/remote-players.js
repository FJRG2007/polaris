// The other people in a call session, each drawn in what they are in - on foot,
// on a bike, in a car or in a helicopter - turned the way they face, in their
// own colour, with their name over them. Positions arrive about ten times a
// second (`embed.js`), so each one eases towards the last it was given instead
// of jumping.
import * as THREE from 'three/webgpu';
import { onPlayers } from '../../../engine/shooter/embed.js';
import { Avatar } from '../../../engine/shooter/cosmetics/avatar.js';
import { screenPoint } from '../../../engine/shooter/ui/screen-point.js';
import { colorFor, cssColor } from './player-markers.js';
import { createWeaponModel } from '../../../engine/shooter/combat/weapon-models.js';
import { PersonCrowd, PersonRig } from '../../../engine/shooter/characters/pedestrians.js';
import { createBikeFrame } from '../../../engine/shooter/characters/bike-frame.js';
import { BODY_SPECS, buildCarGeometry, createLoftedCarMaterial } from './cars.js';
import { TURN_SIGNAL } from '../../../engine/shooter/player/player-rules.js';
import {
  buildHelicopterBodyGeometry,
  buildHelicopterMainRotorGeometry,
  buildHelicopterTailRotorGeometry,
  createLoftedHelicopterMaterial
} from './helicopter.js';

// How many of the others on foot are drawn as people
const MAX_ON_FOOT = 32;
// Radians of the cranks per metre ridden
const PEDAL_PER_METRE = 1.1;
// The street under them. Their own game sends the height they are at, which is above it while they jump
const theirGround = (marker) => marker.floor;

// How far above where a player is their name is drawn.
const LABEL_HEIGHT = { person: 2.2, cyclist: 2.6, car: 2.2, helicopter: 3.6 };

// Built the first time somebody needs them, and shared by every player.
let shared = null;
function sharedParts() {
  if (shared) return shared;
  shared = {
    bike: createBikeFrame(),
    // Top, down, seat and fork tubes, each from one joint of the frame to another
    tube: new THREE.CylinderGeometry(0.024, 0.024, 1, 8).translate(0, 0.5, 0),
    wheel: new THREE.TorusGeometry(0.35, 0.04, 8, 20).rotateY(Math.PI / 2),
    tire: new THREE.MeshStandardNodeMaterial({ color: 0x181a1e, roughness: 0.6 }),
    car: null,
    heli: null
  };
  return shared;
}

function carGeometry() {
  const parts = sharedParts();
  parts.car ??= buildCarGeometry(BODY_SPECS.sedan);
  return parts.car;
}

function heliGeometry() {
  const parts = sharedParts();
  parts.heli ??= {
    body: buildHelicopterBodyGeometry(),
    mainRotor: buildHelicopterMainRotorGeometry(),
    tailRotor: buildHelicopterTailRotorGeometry()
  };
  return parts.heli;
}

// Frame joints of a bicycle, as [z, y]: the two hubs, the bottom bracket, the saddle and the head of the fork
const BIKE_TUBES = [
  [[-0.58, 0.38], [-0.145, 0.34]], [[-0.58, 0.38], [-0.24, 0.9]], [[-0.145, 0.34], [-0.28, 0.95]],
  [[-0.24, 0.86], [0.38, 0.86]], [[-0.145, 0.34], [0.4, 0.82]], [[0.58, 0.38], [0.39, 1]]
];

function addBike(root, parts, paint) {
  const frame = new THREE.MeshStandardNodeMaterial({ color: paint, roughness: 0.35, metalness: 0.4 });
  for (const [[z0, y0], [z1, y1]] of BIKE_TUBES) {
    const tube = new THREE.Mesh(parts.tube, frame);
    tube.position.set(0, y0, z0);
    tube.rotation.x = Math.atan2(z1 - z0, y1 - y0);
    tube.scale.y = Math.hypot(z1 - z0, y1 - y0);
    root.add(tube);
  }
  const bars = new THREE.Mesh(parts.tube, parts.tire);
  bars.position.set(-0.22, parts.bike.bars.y, parts.bike.bars.z);
  bars.rotation.z = -Math.PI / 2;
  bars.scale.y = 0.44;
  root.add(bars);
  for (const z of [0.58, -0.58]) {
    const wheel = new THREE.Mesh(parts.wheel, parts.tire);
    wheel.position.set(0, 0.38, z);
    root.add(wheel);
  }
  return frame;
}

// What one player is in, at the origin and facing +z like the player's own models
// in `controllers.js`. Returns the group, the material it alone owns (to dispose
// of) and the rotors to spin.
export function buildModel(mode, paint) {
  const root = new THREE.Group();
  const rotors = [];
  let owned = null;
  let lamps = null;
  if (mode === 'car') {
    const body = new THREE.Mesh(carGeometry(), createLoftedCarMaterial(BODY_SPECS.sedan, paint));
    body.castShadow = true;
    root.add(body);
    lamps = body.material.userData.carState; // brake, left & right indicators, reverse (cars.js)
  } else if (mode === 'helicopter') {
    const heli = heliGeometry();
    const material = createLoftedHelicopterMaterial();
    const body = new THREE.Mesh(heli.body, material);
    body.castShadow = true;
    const main = new THREE.Mesh(heli.mainRotor, material);
    main.position.set(0, 2.66, -0.35);
    const tail = new THREE.Mesh(heli.tailRotor, material);
    tail.position.set(0.18, 2.02, -5.62);
    root.add(body, main, tail);
    rotors.push({ mesh: main, axis: 'y', speed: 38 }, { mesh: tail, axis: 'x', speed: 60 });
  } else if (mode === 'cyclist') {
    // The rider is a person from the shared crowd, as on foot
    owned = addBike(root, sharedParts(), paint);
  }
  return { root, owned, rotors, lamps };
}

export function createRemotePlayers(scene, groundAt, hidden = () => false, held = () => null, wear = () => null, detail = 2) {
  const labels = document.createElement('div');
  labels.className = 'remote-labels';
  document.body.appendChild(labels);
  const markers = new Map();
  const projected = new THREE.Vector3();
  // Built when the first of them is on foot
  let crowd = null;

  function person(marker, id) {
    if (!crowd) {
      crowd = new PersonCrowd(MAX_ON_FOOT, { farDistance: 40, outline: true });
      scene.add(...crowd.meshes);
      crowd.begin();
    }
    marker.rig ??= new PersonRig({ seed: [...String(id)].reduce((sum, c) => sum + c.charCodeAt(0), 0) * 0.618 });
    marker.avatar ??= new Avatar(scene, { detail });
    marker.avatar.dress(marker.rig, wear(id)?.look);
    return marker.rig;
  }

  // Under a glider or in free fall, as their game says; how steeply they dive is read off how fast they come down
  function drop(marker, id, mode, dt, camera) {
    const rig = person(marker, id);
    const { x, y, z } = marker.root.position;
    const down = Math.max(0, ((marker.lastY ?? y) - y) / Math.max(dt, 1e-3));
    marker.sink = (marker.sink ?? 0) + (down - (marker.sink ?? 0)) * Math.min(1, dt * 4);
    marker.lastY = y;
    if (marker.gun) scene.remove(marker.gun);
    marker.avatar.air(dt, {
      x, y, z, heading: marker.root.rotation.y, mode, dive: Math.min(1, Math.max(0, (marker.sink - 34) / 14)),
      ground: groundAt?.(x, z) ?? 0
    });
    crowd.add(rig, camera.position ? camera.position.distanceTo(marker.root.position) : 0);
    marker.avatar.sync(true);
  }

  function walk(marker, id, dt, camera) {
    person(marker, id);
    const { x, y, z } = marker.root.position;
    marker.floor = groundAt?.(x, z) ?? y;
    const air = Math.max(0, y - marker.floor);
    marker.airborne = air > 0.03;
    // What they hold, as their game says it; until it does, the one everybody starts with
    const arms = held(id) ?? { model: 'pistol', reload: -1, kick: 0 };
    marker.rig.slide = arms.slide ? 1 : 0;
    marker.rig.weapon = arms.model;
    marker.rig.longGun = Boolean(arms.model) && arms.model !== 'pistol';
    marker.rig.reload = arms.reload;
    marker.rig.kick = arms.kick;
    marker.rig.aim += ((marker.aiming ? 1 : 0) - marker.rig.aim) * Math.min(1, dt * 12);
    marker.rig.update(dt, x, z, marker.root.rotation.y, theirGround, marker, marker.airborne ? air : 0);
    if (marker.gunModel !== arms.model) {
      if (marker.gun) scene.remove(marker.gun);
      marker.gun = arms.model ? createWeaponModel(arms.model) : null;
      marker.gunModel = arms.model;
    }
    if (marker.gun) {
      if (!marker.gun.parent) scene.add(marker.gun);
      marker.rig.hold(marker.gun);
      marker.gun.updateMatrixWorld(true);
    }
    crowd.add(marker.rig, camera.position ? camera.position.distanceTo(marker.root.position) : 0);
    marker.avatar.ground(dt);
    marker.avatar.sync(true);
  }

  // Sat on the bike, the pedals turning with the ground covered
  function ride(marker, id, dt, camera) {
    const rig = person(marker, id);
    const at = marker.root.position;
    const covered = marker.rodeFrom ? Math.hypot(at.x - marker.rodeFrom.x, at.z - marker.rodeFrom.z) : 0;
    marker.rodeFrom = (marker.rodeFrom ?? new THREE.Vector3()).copy(at);
    if (covered < 3) marker.crank = (marker.crank ?? 0) + covered * PEDAL_PER_METRE;
    rig.ride(marker.root, marker.crank ?? 0, sharedParts().bike);
    rig.placed = false; // stepping off, the feet are put down afresh
    crowd.add(rig, camera.position ? camera.position.distanceTo(at) : 0);
    marker.avatar.sync(true);
  }

  function dress(marker, mode) {
    // A model that cannot be built must not take the game's loop with it: they stay on the map and keep their name,
    // and each mode is tried once rather than with every message
    marker.mode = mode;
    let model;
    try {
      model = buildModel(mode, marker.paint);
    } catch (e) {
      console.warn('[players]', e);
      return;
    }
    if (marker.model) {
      marker.root.remove(marker.model.root);
      marker.model.owned?.dispose();
    }
    marker.model = model;
    marker.root.add(model.root);
  }

  function remove(id) {
    const marker = markers.get(id);
    if (!marker) return;
    scene.remove(marker.root);
    if (marker.gun) scene.remove(marker.gun);
    marker.avatar?.dispose();
    marker.model?.owned?.dispose();
    marker.label.remove();
    markers.delete(id);
  }

  onPlayers((players) => {
    const seen = new Set();
    for (const player of players) {
      seen.add(player.id);
      let marker = markers.get(player.id);
      if (!marker) {
        const root = new THREE.Group();
        root.position.set(player.x, player.y, player.z);
        root.rotation.y = player.heading;
        scene.add(root);
        const label = document.createElement('div');
        label.className = 'remote-label';
        labels.appendChild(label);
        marker = {
          root, label, name: '', paint: colorFor(player.id), model: null, mode: null, target: new THREE.Vector3(),
          heading: player.heading, lamps: player.lamps, blinkClock: 0
        };
        markers.set(player.id, marker);
      }
      if (marker.mode !== player.mode) dress(marker, player.mode);
      marker.target.set(player.x, player.y, player.z);
      marker.heading = player.heading;
      if (player.lamps.signal !== marker.lamps.signal) marker.blinkClock = 0;
      marker.lamps = player.lamps;
      marker.aiming = player.aim === true;
      marker.name = player.name;
      marker.label.textContent = player.name;
    }
    for (const id of [...markers.keys()]) if (!seen.has(id)) remove(id);
  });

  return {
    /** Who sits in a car: { id, seat, car: { x, y, z, heading }, ref, aim, weapon }; drivers and those riding along. */
    sitters() {
      const drivers = [...markers].filter(([id, m]) => m.mode === 'car' && !hidden(id));
      const out = drivers.map(([id, m]) => {
        const car = { x: m.root.position.x, y: m.root.position.y, z: m.root.position.z, heading: m.root.rotation.y };
        m.ref ??= { x: car.x, z: car.z, netId: `car:${id}` };
        const arms = held(id);
        return {
          id, seat: 0, car, ref: m.ref, weapon: arms?.model ?? null,
          aim: m.aiming && arms?.model === 'pistol' ? Math.PI / 2 : null
        };
      });
      for (const [id, m] of markers) {
        const seat = held(id)?.seat;
        if (m.mode !== 'person' || seat === null || seat === undefined || seat === 0 || hidden(id)) continue;
        // The car they ride in is the one nearest to them
        const at = m.root.position;
        const ride = drivers.map(([, d]) => d).sort((a, b) => a.root.position.distanceTo(at) - b.root.position.distanceTo(at))[0];
        const car = ride && ride.root.position.distanceTo(at) < 6 ? ride.root : null;
        if (!car) continue;
        const heading = car.rotation.y;
        const arms = held(id);
        out.push({
          id, seat, car: { x: car.position.x, y: car.position.y, z: car.position.z, heading }, ref: ride.ref,
          aim: m.aiming ? m.root.rotation.y - heading : null, weapon: arms?.model ?? null
        });
      }
      // The glass shot out of each is shown on its model
      for (const [, m] of drivers) for (const mesh of m.model?.root.children ?? []) mesh.userData.glass = m.ref?.glass ?? 0;
      return out;
    },
    /** Everyone drawn right now, for the map. */
    list() {
      return [...markers].filter(([id]) => !hidden(id)).map(([, marker]) => ({
        name: marker.name,
        x: marker.root.position.x,
        z: marker.root.position.z,
        heading: marker.root.rotation.y,
        mode: marker.mode,
        color: cssColor(marker.paint)
      }));
    },
    update(dt, camera) {
      // With nobody left the crowd is still emptied, or the last one to leave stays drawn
      if (markers.size === 0 && !crowd) return;
      crowd?.begin();
      const ease = 1 - Math.exp(-dt * 10);
      const width = window.innerWidth;
      const height = window.innerHeight;
      for (const [id, marker] of markers) {
        marker.root.position.lerp(marker.target, ease);
        const turn = marker.heading - marker.root.rotation.y;
        marker.root.rotation.y += Math.atan2(Math.sin(turn), Math.cos(turn)) * ease;
        for (const rotor of marker.model?.rotors ?? []) rotor.mesh.rotation[rotor.axis] += rotor.speed * dt;
        const carState = marker.model?.lamps;
        if (carState) {
          // The indicator side arrives, not its phase: it blinks here on the player's own cycle
          const { brake, reverse, signal } = marker.lamps;
          marker.blinkClock = signal ? marker.blinkClock + dt : 0;
          const on = signal !== 0 && marker.blinkClock % TURN_SIGNAL.period < TURN_SIGNAL.period / 2;
          carState.value.set(brake, on && signal > 0 ? 1 : 0, on && signal < 0 ? 1 : 0, reverse ? 1 : 0);
        }
        marker.root.updateMatrixWorld(); // the scene does not update world matrices on its own (main.js)
        // Somebody who went down is not standing there until they are back
        const down = hidden(id);
        // Still aboard the bus they are one of its passengers, drawn with it
        const phase = wear(id)?.drop ?? null;
        marker.root.visible = !down && phase !== 'bus';
        if (down || phase === 'bus') {
          marker.label.hidden = true;
          marker.avatar?.hide();
          if (marker.gun) scene.remove(marker.gun);
          continue;
        }
        // Somebody riding along is drawn in their seat, not standing at it (engine/shooter/vehicles/seated.js)
        const riding = marker.mode === 'person' && (held(id)?.seat ?? null) !== null;
        if (riding && marker.gun) scene.remove(marker.gun);
        if (marker.mode === 'person' && (phase === 'fall' || phase === 'glide')) drop(marker, id, phase, dt, camera);
        else if (marker.mode === 'person' && !riding) walk(marker, id, dt, camera);
        else if (!riding) {
          if (marker.gun) scene.remove(marker.gun);
          if (marker.mode === 'cyclist') ride(marker, id, dt, camera);
          else marker.avatar?.hide();
        } else marker.avatar?.hide();
        projected.copy(marker.root.position);
        projected.y += LABEL_HEIGHT[marker.mode] ?? LABEL_HEIGHT.car;
        const at = screenPoint(projected, camera, width, height, projected);
        const visible = at !== null && at.x >= 0 && at.x <= width && at.y >= 0 && at.y <= height;
        marker.label.hidden = !visible;
        if (visible) {
          marker.label.style.transform = `translate(${at.x}px, ${at.y}px) translate(-50%, -100%)`;
        }
      }
      crowd?.end();
    }
  };
}
