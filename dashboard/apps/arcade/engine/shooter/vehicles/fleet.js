// The vehicles standing around the map. The player drives one body per vehicle kind (controllers.js); every other one
// is a "spot": a place, a heading and a look. Only the spots near the player are drawn, from a pool of a fixed size, so
// a map may list thousands. Getting into a spot moves that kind's body there and leaves a spot where the body was.

const CELL = 96;
const RADIUS = 230;
const POOL = { car: 12, cyclist: 8 };
const MAX_DROPPED = 16;
const REFRESH_SECONDS = 0.5;
/** How near a door a person has to be. */
const REACH = 1.9;
/** A car in traffic is taken only while it is this slow. */
const JACK_SPEED = 3;
/** Half width, half length and height of a standing body, for bumping into it. */
const BODY = { car: [0.9, 2.2, 1.5], bike: [0.3, 0.95, 1.2], heli: [1.2, 3.2, 2.8] };

/** A landed helicopter's cabin, as something a round strikes. */
const HELI_HULL = Object.freeze({ halfWidth: 1.1, front: 2.4, rear: -2, floor: 0.5, belt: 2.3, roof: 0 });

/** A bicycle's frame and wheels: thin, but a round and a blast find it. */
const BIKE_HULL = Object.freeze({ halfWidth: 0.25, front: 0.95, rear: -0.95, floor: 0.1, belt: 1.1, roof: 0 });

/** A door's place on the ground for a body at (x, z) facing `heading`. */
function doorPoint(body, [dx, dz]) {
  const sin = Math.sin(body.heading), cos = Math.cos(body.heading);
  return { x: body.x + cos * dx + sin * dz, z: body.z - sin * dx + cos * dz };
}

class VehicleFleet {
  /** @param {import('../player/controllers.js').PlayerController} controller */
  constructor(controller) {
    this.controller = controller;
    this.cells = new Map();
    this.dropped = [];
    this.visible = [];
    /** The shared world of a session (net/shared-world.js), where only what is driven is the player's. */
    this.shared = null;
    /** Traffic the player may take a car from: { nearest(x, z, reach), take(ref) }. */
    this.traffic = null;
    this.views = new Map();
    this._solid = [];
    this._timer = 0;
    this._at = null;
  }

  /** The map's standing vehicles: { mode, x, z, heading, look? }. */
  setSpots(spots) {
    for (const spot of this.visible) this._hide(spot);
    this.visible = [];
    this.dropped = [];
    this.cells.clear();
    for (const spot of spots) this._add(spot);
    this._at = null;
  }

  _key(spot) {
    return `${Math.floor(spot.x / CELL)},${Math.floor(spot.z / CELL)}`;
  }

  _add(spot) {
    const key = this._key(spot);
    let list = this.cells.get(key);
    if (!list) this.cells.set(key, (list = []));
    list.push(spot);
    return spot;
  }

  _remove(spot) {
    for (const list of [this.cells.get(this._key(spot)), this.dropped, this.visible]) {
      const i = list?.indexOf(spot) ?? -1;
      if (i >= 0) list.splice(i, 1);
    }
    this._hide(spot);
  }

  /** Takes off the map what stands where a restored body of the player's is, so the two are never one inside the other. */
  clearParkedBodies(radius = 3) {
    for (const body of this.parkedBodies()) {
      for (const spot of this.near(body.x, body.z, radius)) this._remove(spot);
    }
  }

  /** The spots within `radius` of (x, z), nearest first. */
  near(x, z, radius = RADIUS) {
    const found = [];
    for (let ix = Math.floor((x - radius) / CELL); ix <= Math.floor((x + radius) / CELL); ix++) {
      for (let iz = Math.floor((z - radius) / CELL); iz <= Math.floor((z + radius) / CELL); iz++) {
        for (const spot of this.cells.get(`${ix},${iz}`) ?? []) {
          const distance = Math.hypot(spot.x - x, spot.z - z);
          if (distance <= radius) found.push({ spot, distance });
        }
      }
    }
    return found.sort((a, b) => a.distance - b.distance).map((entry) => entry.spot);
  }

  addSpot(spot) {
    this._add(spot);
    this._at = null;
  }

  /** Takes the vehicle of this id off the map, if it stands on it. */
  removeId(id) {
    for (const list of this.cells.values()) {
      const spot = list.find((s) => s.id === id);
      if (spot) {
        this._remove(spot);
        this._at = null;
        return;
      }
    }
  }

  /** The bodies of the player's that stand empty. */
  *parkedBodies() {
    if (!this.shared) yield* this.homeBodies();
  }

  /** Every body of the player's but the one they are in, wherever the session puts them. */
  *homeBodies() {
    for (const mode of Object.keys(this.controller.world.vehicles)) {
      if (mode === this.controller.activeMode) continue;
      const body = this.controller.entities[mode];
      yield { mode, body, x: body.position.x, y: body.position.y, z: body.position.z, heading: body.heading };
    }
  }

  /**
   * The vehicle whose door is nearest a person at `from`, within reach: a parked one, one of the player's own left
   * standing, or a slow car in traffic. null when there is none.
   */
  find(from) {
    const vehicles = this.controller.world.vehicles;
    let best = null;
    const consider = (target) => {
      const vehicle = vehicles[target.mode];
      if (!vehicle) return;
      const y = target.y ?? this.controller.getGroundHeight(target.x, target.z);
      if (Math.abs(y - from.y) > 3) return;
      for (const door of vehicle.doors) {
        const point = doorPoint(target, door);
        const distance = Math.hypot(point.x - from.x, point.z - from.z);
        if (distance <= REACH && (!best || distance < best.distance)) best = { ...target, kind: vehicle.kind, distance };
      }
    };
    for (const spot of this.near(from.x, from.z, 8)) {
      consider({ mode: spot.mode, spot, x: spot.x, y: spot.y, z: spot.z, heading: spot.heading });
    }
    for (const parked of this.parkedBodies()) consider(parked);
    // A free seat in a vehicle somebody else drives
    for (const ride of this.shared?.rides() ?? []) consider(ride);
    const car = this.traffic?.nearest(from.x, from.z, REACH + 3);
    if (car && car.speed <= JACK_SPEED) consider({ mode: 'car', traffic: car, x: car.x, z: car.z, heading: car.heading });
    return best;
  }

  /**
   * Puts the player's body of the target's kind where the target stands and takes the target off the map. Where the body
   * stood, a standing vehicle is left, so nothing vanishes.
   */
  take(target) {
    if (target.body) return;
    const { mode } = target;
    const controller = this.controller;
    const entity = controller.entities[mode];
    const source = target.spot ?? target.traffic;
    // In a session the body is nobody's vehicle until it is got into: nothing is left behind
    if (!this.shared && controller.world.vehicles[mode].createParked) {
      this.dropped.push(this._add({
        mode, x: entity.position.x, y: entity.position.y, z: entity.position.z, heading: entity.heading, look: entity.look,
        condition: entity.condition
      }));
      // Bounded: the one left furthest away goes first
      if (this.dropped.length > MAX_DROPPED) {
        const away = (spot) => Math.hypot(spot.x - source.x, spot.z - source.z);
        this._remove(this.dropped.reduce((a, b) => (away(b) > away(a) ? b : a)));
      }
    }
    entity.condition = (target.spot ?? target.traffic?.ref)?.condition;
    if (target.spot) this._remove(target.spot);
    else this.traffic.take(target.traffic.ref);
    entity.netId = target.spot?.id ?? (target.traffic ? null : entity.netId);
    controller.moveBody(mode, source.x, source.z, source.heading);
    if (source.look) entity.setLook?.(source.look);
    this._at = null;
  }

  /** Once a frame: which spots are drawn. Cheap unless the player moved or half a second passed. */
  update(dt, focus) {
    this._timer += dt;
    if (this._at && this._timer < REFRESH_SECONDS && Math.hypot(focus.x - this._at.x, focus.z - this._at.z) < 12) return;
    this._timer = 0;
    this._at = { x: focus.x, z: focus.z };
    const room = { ...POOL };
    const chosen = this.near(focus.x, focus.z).filter((spot) => (room[spot.mode] ?? 0) > 0 && room[spot.mode]-- > 0);
    for (const spot of this.visible) if (!chosen.includes(spot)) this._hide(spot);
    this.visible = chosen;
    for (const spot of chosen) if (!spot.view) this._show(spot);
  }

  _show(spot) {
    const vehicle = this.controller.world.vehicles[spot.mode];
    if (!vehicle?.createParked) return;
    let pool = this.views.get(spot.mode);
    if (!pool) this.views.set(spot.mode, (pool = []));
    let view = pool.find((entry) => !entry.used);
    if (!view) {
      view = vehicle.createParked(this.controller);
      this.controller.scene.add(view.mesh);
      pool.push(view);
    }
    view.used = true;
    view.set?.(spot.look);
    view.mesh.traverse?.((part) => {
      part.userData.glass = spot.glass ?? 0;
    });
    spot.y ??= this.controller.getGroundHeight(spot.x, spot.z);
    view.mesh.position.set(spot.x, spot.y, spot.z);
    view.mesh.rotation.y = spot.heading;
    view.mesh.visible = true;
    view.mesh.updateMatrixWorld(true);
    spot.view = view;
  }

  _hide(spot) {
    if (!spot.view) return;
    spot.view.used = false;
    spot.view.mesh.visible = false;
    spot.view = null;
  }

  /** Standing vehicles as colliders around (x, z), so nobody walks or drives through one. */
  colliders(x, z, reach) {
    const out = this._solid;
    out.length = 0;
    const add = ({ mode, x: bx, y = 0, z: bz, heading }) => {
      const kind = this.controller.world.vehicles[mode]?.kind;
      if (!kind) return;
      const [hx, hz, height] = BODY[kind];
      const radius = Math.hypot(hx, hz);
      if (Math.abs(bx - x) > reach + radius || Math.abs(bz - z) > reach + radius) return;
      const cs = Math.cos(heading), sn = Math.sin(heading);
      const extX = Math.abs(cs) * hx + Math.abs(sn) * hz, extZ = Math.abs(sn) * hx + Math.abs(cs) * hz;
      out.push({
        minX: bx - extX, maxX: bx + extX, minZ: bz - extZ, maxZ: bz + extZ, minY: y, maxY: y + height,
        obb: { cx: bx, cz: bz, hx, hz, cs, sn }
      });
    };
    for (const spot of this.visible) add(spot);
    for (const parked of this.parkedBodies()) add(parked);
    return out;
  }

  /**
   * What a round can strike around (x, z): the standing vehicles drawn, the player's own left empty and the traffic, as
   * castVehicles takes them. A vehicle's `hull(look)` says its shape.
   */
  targets(x, z, reach) {
    const out = [];
    // `ref` carries the vehicle's condition, `wreck` takes it off the map
    const add = ({ mode, x: bx, y, z: bz, heading, look }, ref, wreck) => {
      const vehicle = this.controller.world.vehicles[mode];
      if (!vehicle || Math.hypot(bx - x, bz - z) > reach) return;
      const hull = vehicle.hull?.(look) ?? (vehicle.kind === 'heli' ? HELI_HULL : vehicle.kind === 'bike' ? BIKE_HULL : undefined);
      out.push({ x: bx, y: y ?? this.controller.getGroundHeight(bx, bz), z: bz, heading, hull, ref, wreck });
    };
    for (const spot of this.visible) add(spot, spot, () => this._remove(spot));
    for (const parked of this.parkedBodies()) add({ ...parked, look: parked.body.look }, parked.body, () => this.respawn(parked.mode));
    for (const car of this.traffic?.around?.(x, z, reach) ?? []) add({ mode: 'car', y: 0, ...car }, car.ref, () => this.traffic.take(car.ref));
    return out;
  }

  /** The player's own body of a kind that was wrecked, whole again where it first stood. */
  respawn(mode) {
    const body = this.controller.entities[mode];
    body.condition = undefined;
    const spawn = body._spawn;
    if (spawn) this.controller.moveBody(mode, spawn.x, spawn.z, spawn.heading ?? 0);
  }

  /** The vehicles the player has left on the ground, for traffic to stop for: { x, z, heading, halfL, halfW }. */
  roadblocks() {
    const out = [];
    const add = ({ mode, x, y, z, heading }) => {
      const kind = this.controller.world.vehicles[mode]?.kind;
      // A helicopter still in the air, or on a roof, is in nobody's way
      if (!kind || kind === 'bike' || (y ?? 0) > 1.5) return;
      const [halfW, halfL] = BODY[kind];
      out.push({ x, z, heading, halfL, halfW });
    };
    for (const parked of this.parkedBodies()) add(parked);
    for (const spot of this.dropped) add(spot);
    return out;
  }

  /** Where vehicles can be had around (x, z), for a map: { mode, x, z }. */
  markers(x, z, radius = 160) {
    const out = this.near(x, z, radius).slice(0, 60).map((spot) => ({ mode: spot.mode, x: spot.x, z: spot.z }));
    for (const body of this.parkedBodies()) out.push({ mode: body.mode, x: body.x, z: body.z });
    return out;
  }
}

export { JACK_SPEED, REACH, VehicleFleet, doorPoint };
