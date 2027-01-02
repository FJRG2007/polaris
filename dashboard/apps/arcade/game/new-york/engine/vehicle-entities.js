// The city's own vehicles: the yellow taxi, the bicycle and the helicopter, and how the first two drive.
import * as THREE from 'three/webgpu';
import { streetZ } from './city-config.js';
import { createCarPaintMaterial, createContactShadowMaterial } from './tsl-materials.js';
import {
  BODY_SPECS, CAR_PARTS, buildCarGeometry, buildCarSidePatch, buildSteerableWheelGeo, carBodyHalfWidthAt, carLayout, carTipZ,
  createCarWheelMaterial, createLoftedCarMaterial
} from './cars.js';
import {
  buildHelicopterBodyGeometry, buildHelicopterMainRotorGeometry, buildHelicopterTailRotorGeometry, createLoftedHelicopterMaterial
} from './helicopter.js';
import { PersonCrowd, PersonRig } from '../../../engine/shooter/characters/pedestrians.js';
import { createBikeFrame } from '../../../engine/shooter/characters/bike-frame.js';
import { createVehicleHeadlight, placeVehicleHeadlight } from '../../../engine/shooter/world/vehicle-lights.js';

// Spawn on 5th Ave at 37th St, facing south down the avenue toward the Empire State Building (34th St)
const SPAWN_Z = streetZ(37);

const CAR_HANDLING = {
  speed: 36, reverseSpeed: 10.5, acceleration: 4.5,
  powerSpeed: 14.5, // Above 52 km/h, engine power limits acceleration.
  rolling: 0.18, drag: 0.0012, coast: 0.6, brake: 9,
  handbrake: 6, // m/s² the locked rear wheels take off
  wheelbase: 2.76, grip: 9.5, cornering: 10.5 // Wheelbase (m), tire and steering acceleration limits (m/s²).
};
const BICYCLE_HANDLING = {
  speed: 19, reverseSpeed: 4.5, acceleration: 9,
  rolling: 0.08, drag: 0.004, coast: 0.2, brake: 7.5 // Backward input is scaled to 0.6, giving 4.5 m/s² braking.
};

function createTaxiDoorDecalTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffbe14';
  ctx.fillRect(0, 0, 256, 128);
  // Black T&LC circle emblem
  ctx.fillStyle = '#111317';
  ctx.beginPath();
  ctx.arc(58, 64, 42, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffbe14';
  ctx.font = '900 32px Inter, Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('T', 58, 66);
  // NYC TAXI typography & Fare Rate
  ctx.fillStyle = '#111317';
  ctx.textAlign = 'left';
  ctx.font = '900 26px Inter, Arial, sans-serif';
  ctx.fillText('NYC TAXI', 112, 42);
  ctx.font = '700 15px JetBrains Mono, monospace';
  ctx.fillText('7Y48 · MEDALLION', 112, 68);
  ctx.font = '600 13px Inter, Arial, sans-serif';
  ctx.fillText('$3.00 INITIAL FARE', 112, 90);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  // The decals are mostly seen at grazing angles from the chase camera
  tex.anisotropy = 16;
  return tex;
}

function createNYLicensePlateTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffb81c';
  ctx.fillRect(0, 0, 256, 128);
  ctx.fillStyle = '#0d2244';
  ctx.fillRect(6, 6, 244, 24);
  ctx.fillStyle = '#ffb81c';
  ctx.font = '800 15px Inter, Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('NEW YORK', 128, 23);
  ctx.fillStyle = '#0d2244';
  ctx.font = '900 48px JetBrains Mono, monospace';
  ctx.fillText('7Y48A', 128, 82);
  ctx.font = '700 13px Inter, Arial, sans-serif';
  ctx.fillText('NYC T&LC', 128, 114);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 16;
  return tex;
}

// =========================================================================
// 2. CAR (3D LOFTED SCULPTED NYC MEDALLION YELLOW TAXI SEDAN)
// =========================================================================
function createCarEntity(controller) {
  const root = new THREE.Group();
  root.name = 'PlayerTaxiCar';

  const chassisPivot = new THREE.Group();
  root.add(chassisPivot);

  const spec = BODY_SPECS.taxi;
  const taxiLoftMat = createLoftedCarMaterial(spec, TAXI_LOOK.color, 'player');

  // 1. 3D Lofted Taxi Body + Curved Windscreens + Crowned Roof + Side Mirrors + Roof Sign
  const carBodyGeo = buildCarGeometry(spec, false);
  const carBodyMesh = new THREE.Mesh(carBodyGeo, taxiLoftMat);
  carBodyMesh.castShadow = true;
  carBodyMesh.receiveShadow = true;
  chassisPivot.add(carBodyMesh);

  // 2. Authentic NYC Taxi Side Door T&LC Medallion & Fare Tariff Emblem Decals, hugging the curved front doors
  const doorDecalTex = createTaxiDoorDecalTexture();
  const doorDecalMat = new THREE.MeshStandardNodeMaterial({
    map: doorDecalTex,
    roughness: 0.24,
    metalness: 0.34,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2
  });
  const doorMid = (spec.doors[0] + spec.doors[1]) / 2;
  const trim = [];
  for (const side of [-1, 1]) {
    const decal = new THREE.Mesh(buildCarSidePatch(spec, side, doorMid - 0.36, doorMid + 0.36, 0.53, 0.81, 0.003), doorDecalMat);
    chassisPivot.add(decal);
    trim.push(decal);
  }

  // 3. High-Detail NY Empire Gold License Plates on the raked bumpers, tilted to follow the fascias
  const nyPlateTex = createNYLicensePlateTexture();
  const nyPlateMat = new THREE.MeshStandardNodeMaterial({ map: nyPlateTex, roughness: 0.28 });
  for (const front of [true, false]) {
    const y = spec.plates[front ? 0 : 1];
    const plate = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.14, 0.008), nyPlateMat);
    plate.position.set(0, y, carTipZ(spec, y, front) + (front ? 0.003 : -0.003));
    plate.rotation.x = Math.atan((carTipZ(spec, y + 0.07, front) - carTipZ(spec, y - 0.07, front)) / 0.14);
    chassisPivot.add(plate);
    trim.push(plate);
  }

  // 3b. Brake, reverse & turn lights are lit by the taxi material from its carState uniform (see updateCar)
  const carState = taxiLoftMat.userData.carState;

  // 4. Steerable & Spinning 3D LatheGeometry Tyres + Recessed 5-Spoke Alloy Wheels
  const leftWheelGeo = buildSteerableWheelGeo(spec, -1);
  const rightWheelGeo = buildSteerableWheelGeo(spec, 1);
  const taxiWheelMat = createCarWheelMaterial({ wheelRadius: spec.wheelRadius });

  const wheels = [];
  const wheelCoords = [
    { side: -1, z: spec.wheelZ, isFront: true },
    { side: 1, z: spec.wheelZ, isFront: true },
    { side: -1, z: -spec.wheelZ, isFront: false },
    { side: 1, z: -spec.wheelZ, isFront: false }
  ];
  for (const wc of wheelCoords) {
    const steerPivot = new THREE.Group();
    steerPivot.position.set(wc.side * spec.wheelX, spec.wheelRadius, wc.z);
    const tire = new THREE.Mesh(wc.side < 0 ? leftWheelGeo : rightWheelGeo, taxiWheelMat);
    tire.castShadow = true;
    tire.receiveShadow = true;
    steerPivot.add(tire);
    root.add(steerPivot);
    wheels.push({ steerPivot, tire, side: wc.side, isFront: wc.isFront });
  }

  // 5. Ground contact shadow and paired headlight spotlights
  const carShadowGeo = new THREE.PlaneGeometry(2.22, 5.05);
  carShadowGeo.rotateX(-Math.PI * 0.5);
  const carShadow = new THREE.Mesh(carShadowGeo, createContactShadowMaterial());
  carShadow.position.set(0, 0.02, 0.0);
  carShadow.renderOrder = 998;
  root.add(carShadow);

  const headLights = [];
  for (const side of [-1, 1]) {
    const spot = createVehicleHeadlight();
    placeVehicleHeadlight(spot, spec, side);
    chassisPivot.add(spot, spot.target);
    headLights.push(spot);
  }

  controller.scene.add(root);

  const entity = {
    type: 'car',
    mesh: root,
    chassisPivot,
    carState,
    headLights,
    wheels,
    position: new THREE.Vector3(3.6, 0.0, SPAWN_Z + 12),
    prevX: 3.6,
    prevZ: SPAWN_Z + 12,
    heading: 0,
    speed: 0,
    vx: 0,
    vz: 0,
    angularVel: 0,
    pitchVel: 0,
    rollVel: 0,
    heaveY: 0,
    heaveVel: 0,
    lastCollisionSpark: null,
    steerAngle: 0,
    wheelSpin: 0,
    cameraTargetOffset: new THREE.Vector3(0, 0.96, 0),
    chaseDistance: 6.9,
    chaseHeight: 2.12,
    bodyMesh: carBodyMesh,
    trim,
    look: TAXI_LOOK,
    // The driver's door, cut along this body's own shut lines and drawn with its own paint
    doorShape() {
      const body = BODY_SPECS[entity.look.body];
      return {
        front: body.doors[0],
        rear: body.doors[1],
        sill: body.sill[1][1] + 0.06,
        x: (z, y) => carBodyHalfWidthAt(body, z, y),
        window: carLayout(body).cabin,
        material: entity.bodyMesh.material,
        partId: { body: CAR_PARTS.BODY, window: CAR_PARTS.WINDOW },
        // The medallion's decal is the second of the pair: the driver's side
        trim: entity.look.body === 'taxi' ? [trim[1]] : []
      };
    },
    setLook(look) {
      entity.carState = dressCar(entity, look, 'player').userData.carState;
      entity.look = look;
    }
  };
  return entity;
}

// A car's look is its body kind and paint, as the traffic's cars are: the player's car takes the look of the one got into
const TAXI_LOOK = Object.freeze({ body: 'taxi', color: 0xffbe14 });
const _carGeometry = new Map();

function carGeometry(body) {
  let geometry = _carGeometry.get(body);
  if (!geometry) {
    const spec = BODY_SPECS[body];
    _carGeometry.set(body, (geometry = {
      spec,
      body: buildCarGeometry(spec, false),
      left: buildSteerableWheelGeo(spec, -1),
      right: buildSteerableWheelGeo(spec, 1)
    }));
  }
  return geometry;
}

const _carHulls = new Map();

/** The solid shape a round meets on a body, from its own design tables. */
function carHull(look) {
  const body = look?.body ?? 'taxi';
  let hull = _carHulls.get(body);
  if (hull) return hull;
  const spec = BODY_SPECS[body];
  if (!spec) {
    // The bus: a tall box with its windows along the upper half
    hull = { halfWidth: 1.3, front: 6, rear: -6, floor: 0.4, belt: 1.4, roof: 3, rail: 1.22, cowl: 6, roofFront: 5.8, roofRear: -5.8, deck: -6 };
  } else {
    const { cabin } = carLayout(spec);
    const { cowl, roofFront, roofRear, deck, rail, roofY } = spec.cabin;
    hull = {
      halfWidth: spec.halfWidth[2][1], front: spec.zFront, rear: spec.zRear, floor: spec.sill[1][1],
      belt: cabin((roofFront + roofRear) / 2).beltY, roof: Math.max(...roofY.map((point) => point[1])),
      rail: rail[0], cowl, roofFront, roofRear, deck
    };
  }
  _carHulls.set(body, hull);
  return hull;
}

/** Puts a look on a car built by createCarEntity or createParkedCar. */
function dressCar(car, look, owner) {
  const { spec, body, left, right } = carGeometry(look.body);
  const material = createLoftedCarMaterial(spec, look.color, owner);
  car.bodyMesh.geometry = body;
  car.bodyMesh.material = material;
  for (const wheel of car.wheels) {
    wheel.steerPivot.position.set(wheel.side * spec.wheelX, spec.wheelRadius, wheel.isFront ? spec.wheelZ : -spec.wheelZ);
    wheel.tire.geometry = wheel.side < 0 ? left : right;
  }
  // The medallion and the plates sit on the taxi's own panels
  for (const trim of car.trim ?? []) trim.visible = look.body === 'taxi';
  return material;
}

/** A car left standing: the body and its wheels, no lamps of its own. */
function createParkedCar() {
  const root = new THREE.Group();
  root.name = 'ParkedCar';
  const bodyMesh = new THREE.Mesh();
  bodyMesh.castShadow = bodyMesh.receiveShadow = true;
  root.add(bodyMesh);
  const wheelMaterial = createCarWheelMaterial({ wheelRadius: BODY_SPECS.sedan.wheelRadius });
  const wheels = [[-1, true], [1, true], [-1, false], [1, false]].map(([side, isFront]) => {
    const steerPivot = new THREE.Group();
    const tire = new THREE.Mesh(undefined, wheelMaterial);
    tire.castShadow = true;
    steerPivot.add(tire);
    root.add(steerPivot);
    return { steerPivot, tire, side, isFront };
  });
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(2.22, 5.05).rotateX(-Math.PI * 0.5), createContactShadowMaterial());
  shadow.position.y = 0.02;
  shadow.renderOrder = 998;
  root.add(shadow);
  const car = { bodyMesh, wheels };
  return { mesh: root, set: (look) => dressCar(car, look ?? TAXI_LOOK, 'parked') };
}

/** A helicopter left standing, its rotors still: what a session draws where nobody flies one. */
function createParkedHelicopter() {
  const root = new THREE.Group();
  root.name = 'ParkedHelicopter';
  const material = createLoftedHelicopterMaterial();
  const body = new THREE.Mesh(buildHelicopterBodyGeometry(), material);
  body.castShadow = true;
  const main = new THREE.Mesh(buildHelicopterMainRotorGeometry(), material);
  main.position.set(0, 2.66, -0.35);
  const tail = new THREE.Mesh(buildHelicopterTailRotorGeometry(), material);
  tail.position.set(0.18, 2.02, -5.62);
  root.add(body, main, tail);
  return { mesh: root };
}

/** A bicycle left at a rack: the player's frame without the lamp, and the hoop it stands against. */
function createParkedBike(controller) {
  const root = new THREE.Group();
  root.name = 'ParkedBike';
  const frame = controller.entities.cyclist.leanPivot.clone();
  frame.rotation.set(0, 0, 0);
  for (const child of [...frame.children]) if (child.isLight || child.type === 'Object3D') frame.remove(child);
  const hoop = new THREE.Mesh(
    new THREE.TorusGeometry(0.42, 0.028, 8, 20, Math.PI).rotateY(Math.PI / 2),
    new THREE.MeshStandardNodeMaterial({ color: 0x55606b, roughness: 0.35, metalness: 0.7 })
  );
  hoop.position.set(-0.14, 0.4, 0);
  root.add(frame, hoop);
  return { mesh: root };
}

// =========================================================================
// 3. CYCLIST (3D LOFTED RIDER + ROAD/CITI BICYCLE)
// =========================================================================
function createCyclistEntity(controller) {
  const root = new THREE.Group();
  root.name = 'PlayerCyclist';

  const leanPivot = new THREE.Group();
  root.add(leanPivot);

  const frameMat = createCarPaintMaterial(0x0078e8);
  const tireMat = new THREE.MeshStandardNodeMaterial({
    color: 0x181a1e,
    roughness: 0.60
  });
  const chromeMat = new THREE.MeshStandardNodeMaterial({
    color: 0xe0e8f0,
    roughness: 0.16,
    metalness: 0.78
  });
  const shortsMat = new THREE.MeshStandardNodeMaterial({
    color: 0x1c2028,
    roughness: 0.55
  });
  const helmetMat = new THREE.MeshStandardNodeMaterial({
    color: 0xf4f7fb,
    emissive: 0x181c22,
    roughness: 0.22,
    metalness: 0.25
  });

  const wheelTorusGeo = new THREE.TorusGeometry(0.35, 0.038, 12, 24);
  wheelTorusGeo.rotateY(Math.PI * 0.5);
  const rimTorusGeo = new THREE.TorusGeometry(0.31, 0.018, 8, 24);
  rimTorusGeo.rotateY(Math.PI * 0.5);

  const frontWheel = new THREE.Mesh(wheelTorusGeo, tireMat);
  frontWheel.add(new THREE.Mesh(rimTorusGeo, chromeMat));
  frontWheel.position.set(0, 0.38, 0.58);
  leanPivot.add(frontWheel);

  const rearWheel = new THREE.Mesh(wheelTorusGeo, tireMat);
  rearWheel.add(new THREE.Mesh(rimTorusGeo, chromeMat));
  rearWheel.position.set(0, 0.38, -0.58);
  leanPivot.add(rearWheel);

  // Rear red LED safety strobe on seatpost
  const tailLed = new THREE.Mesh(
    new THREE.SphereGeometry(0.032, 8, 8),
    new THREE.MeshBasicNodeMaterial({ color: 0xff1e26 })
  );
  tailLed.position.set(0, 0.86, -0.32);
  leanPivot.add(tailLed);

  const topTube = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.72, 10), frameMat);
  topTube.rotation.x = Math.PI * 0.46;
  topTube.position.set(0, 0.78, 0.04);
  leanPivot.add(topTube);

  const downTube = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.78, 10), frameMat);
  downTube.rotation.x = Math.PI * 0.28;
  downTube.position.set(0, 0.58, 0.16);
  leanPivot.add(downTube);

  const seatTube = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.64, 10), frameMat);
  seatTube.rotation.x = -0.22;
  seatTube.position.set(0, 0.66, -0.22);
  leanPivot.add(seatTube);

  const saddle = new THREE.Mesh(new THREE.CapsuleGeometry(0.045, 0.16, 8, 10), shortsMat);
  saddle.rotation.x = Math.PI * 0.5;
  saddle.scale.set(1.15, 1.0, 0.55);
  saddle.position.set(0, 0.96, -0.28);
  leanPivot.add(saddle);

  const fork = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.016, 0.68, 10), chromeMat);
  fork.rotation.x = -0.24;
  fork.position.set(0, 0.68, 0.48);
  leanPivot.add(fork);

  const handlebar = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.48, 10), chromeMat);
  handlebar.rotation.z = Math.PI * 0.5;
  handlebar.position.set(0, 0.98, 0.40);
  leanPivot.add(handlebar);

  // Pedal cranks at the bottom bracket (they turn with the pedal phase, the pedals stay level)
  const bikeFrame = createBikeFrame();
  const crankPivot = new THREE.Group();
  crankPivot.position.copy(bikeFrame.bracket);
  const crankGeo = new THREE.BoxGeometry(0.016, bikeFrame.crankLength, 0.03).translate(0, -bikeFrame.crankLength / 2, 0);
  const pedalGeo = new THREE.BoxGeometry(0.09, 0.018, 0.07);
  const pedals = [];
  for (const side of [1, -1]) {
    const arm = new THREE.Group();
    arm.rotation.x = side > 0 ? 0 : Math.PI;
    const crank = new THREE.Mesh(crankGeo, chromeMat);
    crank.position.x = side * 0.065;
    const pedal = new THREE.Mesh(pedalGeo, tireMat);
    pedal.position.set(side * 0.1, -bikeFrame.crankLength, 0);
    arm.add(crank, pedal);
    crankPivot.add(arm);
    pedals.push(pedal);
  }
  leanPivot.add(crankPivot);

  // Skinned rider (see pedestrians.js), posed every frame with its hands on the grips and feet on the pedals; the
  // helmet rides on its head
  const riderCrowd = new PersonCrowd(1, { farDistance: Infinity, outline: true });
  riderCrowd.meshes.forEach((m) => controller.scene.add(m));
  // The same person who walks: nothing about them changes when they get on
  const riderRig = new PersonRig({ ...controller.character });
  const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.125, 14, 12), helmetMat);
  helmet.scale.set(0.95, 0.68, 1.28);
  controller.scene.add(helmet);

  const bikeShadowGeo = new THREE.PlaneGeometry(0.85, 2.25);
  bikeShadowGeo.rotateX(-Math.PI * 0.5);
  const bikeShadow = new THREE.Mesh(bikeShadowGeo, createContactShadowMaterial());
  bikeShadow.position.set(0, 0.02, 0.0);
  bikeShadow.renderOrder = 998;
  root.add(bikeShadow);

  const headLight = new THREE.SpotLight(0xf2f7ff, 0, 20, 0.34, 0.76, 1.25);
  headLight.position.set(0, 1.32, 0.62);
  headLight.target.position.set(0, 0.0, 7.6);
  leanPivot.add(headLight, headLight.target);

  controller.scene.add(root);

  return {
    type: 'cyclist',
    mesh: root,
    leanPivot,
    frontWheel,
    rearWheel,
    crankPivot,
    pedals,
    bikeFrame,
    riderCrowd,
    riderRig,
    helmet,
    headLight,
    position: new THREE.Vector3(5.2, 0.0, SPAWN_Z - 8),
    heading: 0,
    speed: 0,
    leanAngle: 0,
    pedalPhase: 0,
    cameraTargetOffset: new THREE.Vector3(0, 1.35, 0),
    chaseDistance: 4.8,
    chaseHeight: 2.05
  };
}

// =========================================================================
// 4. HELICOPTER (3D LOFTED MANHATTAN SIGHTSEEING TWIN-TURBINE CHOPPER)
// =========================================================================
function createHelicopterEntity(controller) {
  const root = new THREE.Group();
  root.name = 'PlayerHelicopter';

  const tiltPivot = new THREE.Group();
  root.add(tiltPivot);

  const heliLoftMat = createLoftedHelicopterMaterial();
  const blurDiscMat = new THREE.MeshBasicNodeMaterial({
    color: 0xc8d8e8,
    transparent: true,
    opacity: 0.13,
    side: THREE.DoubleSide,
    depthWrite: false
  });

  // 1. 3D Lofted Monocoque Fuselage + Tailboom + Twin-Turbine Cowling + Swept Fin + Stabilizers + Tubular Skids
  const heliBodyGeo = buildHelicopterBodyGeometry();
  const heliBodyMesh = new THREE.Mesh(heliBodyGeo, heliLoftMat);
  heliBodyMesh.castShadow = true;
  heliBodyMesh.receiveShadow = true;
  tiltPivot.add(heliBodyMesh);

  // 2. 4-Blade Main Rotor Assembly with Swashplate, Hub Dome & Yellow Safety Blade Tips
  const mainRotorPivot = new THREE.Group();
  mainRotorPivot.position.set(0, 2.66, -0.35);
  const mainRotorGeo = buildHelicopterMainRotorGeometry();
  const mainRotorMesh = new THREE.Mesh(mainRotorGeo, heliLoftMat);
  mainRotorMesh.castShadow = true;
  mainRotorPivot.add(mainRotorMesh);

  const blurDisc = new THREE.Mesh(new THREE.CylinderGeometry(4.85, 4.85, 0.015, 32), blurDiscMat);
  mainRotorPivot.add(blurDisc);
  tiltPivot.add(mainRotorPivot);

  // 3. 4-Blade Tail Rotor Assembly on Swept Vertical Fin
  const tailRotorPivot = new THREE.Group();
  tailRotorPivot.position.set(0.18, 2.02, -5.62);
  const tailRotorGeo = buildHelicopterTailRotorGeometry();
  const tailRotorMesh = new THREE.Mesh(tailRotorGeo, heliLoftMat);
  tailRotorPivot.add(tailRotorMesh);
  tiltPivot.add(tailRotorPivot);

  // 4. FAA Port (Red), Starboard (Green) & Anti-Collision Fin Beacon (Red) Navigation Strobes
  const navRed = new THREE.Mesh(
    new THREE.SphereGeometry(0.036, 8, 8),
    new THREE.MeshBasicNodeMaterial({ color: 0xff2b2b })
  );
  navRed.position.set(-1.09, 1.54, -4.35);
  const navGreen = new THREE.Mesh(
    new THREE.SphereGeometry(0.036, 8, 8),
    new THREE.MeshBasicNodeMaterial({ color: 0x22ff66 })
  );
  navGreen.position.set(1.09, 1.54, -4.35);
  const navTail = new THREE.Mesh(
    new THREE.SphereGeometry(0.042, 8, 8),
    new THREE.MeshBasicNodeMaterial({ color: 0xff3b2b })
  );
  navTail.position.set(0, 2.84, -6.04);
  tiltPivot.add(navRed, navGreen, navTail);

  controller.scene.add(root);

  return {
    type: 'helicopter',
    mesh: root,
    tiltPivot,
    mainRotorPivot,
    tailRotorPivot,
    position: new THREE.Vector3(-110, 96, SPAWN_Z - 60),
    heading: 0.62,
    speed: 0,
    verticalSpeed: 0,
    turbo: 0,
    pitchAngle: 0,
    rollAngle: 0,
    cameraTargetOffset: new THREE.Vector3(0, 1.55, 0),
    chaseDistance: 11.4,
    chaseHeight: 3.3
  };
}

export {
  SPAWN_Z, BICYCLE_HANDLING, CAR_HANDLING, TAXI_LOOK, createCarEntity, createCyclistEntity, createHelicopterEntity,
  createParkedBike, createParkedCar, createParkedHelicopter,
  carHull
};
