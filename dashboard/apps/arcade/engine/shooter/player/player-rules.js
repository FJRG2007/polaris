// js/player-rules.js
// Small rules of the player's bodies and the city's vehicles, kept free of the scene so they can be checked on their own.

// The helicopter's cruise speed (m/s) and how many times faster it goes with turbo held
const HELI_CRUISE_SPEED = 52.0;
const HELI_TURBO = 1.6;
// Turbo's share (0 to 1) moves this much per second, so it ramps in and out over a little under a second
const TURBO_RAMP = 1.2;

/** Turbo's next share: towards `held` (true, false or an analog 0..1) at TURBO_RAMP per second. */
function stepTurbo(current, held, dt) {
  const now = Number.isFinite(current) ? current : 0;
  const target = held ? Math.max(0, Math.min(1, Number(held))) : 0;
  const step = Math.max(0, Number.isFinite(dt) ? dt : 0) * TURBO_RAMP;
  return now + Math.max(-step, Math.min(step, target - now));
}

/** The helicopter's top forward speed for a turbo share: cruise at 0, HELI_TURBO times cruise at 1. */
function heliTopSpeed(turbo) {
  return HELI_CRUISE_SPEED * (1 + (HELI_TURBO - 1) * Math.max(0, Math.min(1, turbo || 0)));
}

/**
 * Where the next mode's body arrives when the player switches: under or at the one they leave, facing the same way.
 * From the air it drops straight down to the ground; a helicopter taken from the ground starts there, on the street.
 * The controller's findTeleportPosition() then moves it to the nearest spot clear of buildings, landmarks and the
 * other bodies. null when there is no place to start from.
 */
function arrivalFor(from, nextMode) {
  if (!from || !Number.isFinite(from.x) || !Number.isFinite(from.z)) return null;
  const heading = Number.isFinite(from.heading) ? from.heading : Math.PI;
  return { x: from.x, z: from.z, heading, altitude: nextMode === 'helicopter' ? 0.25 : null };
}

// What a body carries frame to frame that ends up in its transform, the camera or the HUD. A non-finite one of these
// (NaN from a division by zero, or from a field a mode never set) would blank the view: three.js renders nothing
// through a NaN matrix and the HUD reads "NaN".
const BODY_MOTION = ['speed', 'verticalVel', 'verticalSpeed', 'vx', 'vz', 'angularVel', 'steerAngle', 'pitchVel',
  'rollVel', 'heaveY', 'heaveVel', 'leanAngle', 'pitchAngle', 'rollAngle', 'turbo'];

/** Whether a body's position and heading are all finite numbers. */
function bodyIsFinite(body) {
  const p = body?.position;
  return !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z) && Number.isFinite(body.heading);
}

/** Whether a place { x, y, z, heading } is whole and finite. */
const placeIsFinite = (place) => !!place && ['x', 'y', 'z', 'heading'].every((key) => Number.isFinite(place[key]));

/**
 * Keeps a body out of NaN. A body whose position and heading are finite becomes `last` (the place it is put back to);
 * one that is not is put back at `last` (or `fallback` while `last` is not a whole finite place, else the origin) at
 * rest, and any non-finite motion field is zeroed. Returns the names of the fields that were repaired (empty when there
 * was nothing to do).
 */
function settleBody(body, last, fallback) {
  const repaired = [];
  if (!body?.position) return repaired;
  const p = body.position;
  if (bodyIsFinite(body)) {
    if (last) Object.assign(last, { x: p.x, y: p.y, z: p.z, heading: body.heading });
  } else {
    for (const axis of ['x', 'y', 'z']) if (!Number.isFinite(p[axis])) repaired.push(axis);
    if (!Number.isFinite(body.heading)) repaired.push('heading');
    const to = [last, fallback].find(placeIsFinite) ?? { x: 0, y: 0, z: 0, heading: Math.PI };
    p.x = to.x;
    p.y = to.y;
    p.z = to.z;
    body.heading = to.heading;
    for (const key of BODY_MOTION) if (key in body) body[key] = 0;
  }
  for (const key of BODY_MOTION) {
    if (key in body && typeof body[key] === 'number' && !Number.isFinite(body[key])) {
      body[key] = 0;
      repaired.push(key);
    }
  }
  return repaired;
}

/** A HUD readout: the number rounded, or "-" when there is no number to show (never "NaN"). */
function hudReadout(value, format = String) {
  return Number.isFinite(value) ? format(Math.round(value)) : '-';
}

// Brake lamp level the car and bus materials read (their red scales with it), as in mrdoob/slop-newyork (MIT,
// js/traffic.js and js/controllers.js): traffic lights them fully while slowing down or standing in a queue, the
// player's car only while the throttle opposes its motion, so it rests with plain tail lamps. On or off, so the
// per-instance state changes only when a car starts or stops braking, not every frame.
const BRAKE_LAMP = { slowing: 1, holding: 1, slowingAt: -0.8, standingBelow: 0.3 };

// Emissive radiance of each vehicle lamp, in the scene-linear units the car and bus materials multiply their lens
// colour by. ACES turns a red lamp salmon and then white once its radiance passes ~1.5, so a brighter lamp is not a
// more visible one: brake and tail are told apart by level (dim red against full red) and by area (a braking car
// lights its whole rear lens, turn and reverse sections included), not by pushing the red past its hue. Night only
// adds to the running and head lamps.
const LAMP_GLOW = Object.freeze({
  tail: 0.5,          // tail lamps, always on (a dim, saturated red)
  tailNight: 0.4,     // added to the tail lamps after dark
  brake: 2.6,         // added across the whole rear lens while braking
  chmsl: 3,           // centre high-mount stop lamp, while braking
  turn: 1.6,          // amber indicators, front and rear, during the lit half of a blink (more washes them yellow)
  reverse: 3,         // white reversing lamps while rolling backwards
  headDay: 2.4,       // headlamp lenses by day (daytime running)
  headNight: 3.6,     // headlamp lenses after dark
  drlDay: 3,          // daytime running light blade by day
  drlNight: 3.4       // daytime running light blade after dark
});

/** The brake lamp level for a traffic vehicle's acceleration (m/s^2) and speed (m/s). */
function brakeLamp(acceleration, speed) {
  if (acceleration < BRAKE_LAMP.slowingAt) return BRAKE_LAMP.slowing;
  return Math.abs(speed) < BRAKE_LAMP.standingBelow ? BRAKE_LAMP.holding : 0;
}

/** The player car's brake lamp for its speed (m/s) and throttle (-1..1): lit only while braking against its motion. */
function playerBrakeLamp(speed, throttle) {
  return speed * throttle < 0 ? BRAKE_LAMP.slowing : 0;
}

// The player car signals from the steering held: a turn held at town speed starts the indicator on that side, and it
// cancels once the wheel has been straight a moment (or the car is up to speed), like a stalk returning after the corner.
// The stalk can also be set by hand (signalTurn): that side then stays on through straight driving and cancels only
// after a turn to that side has been made and the wheel has come back, or when the same side is pressed again. The
// hazard switch (toggleHazard) blinks both sides until it is pressed again. Same 0.8 s cycle as traffic. Side 1 is
// left (+x), -1 right.
const TURN_SIGNAL = { steerAbove: 0.5, holdFor: 0.25, cancelAfter: 0.6, minSpeed: 0.5, maxSpeed: 14, period: 0.8 };

function createTurnSignal() {
  return { side: 0, pending: 0, held: 0, straight: 0, clock: 0, manual: false, turned: false, hazard: false };
}

/** Sets the stalk to a side by hand (1 left, -1 right); the side already showing turns it off. */
function signalTurn(signal, side) {
  if (signal.side === side) {
    signal.side = 0;
    signal.manual = false;
  } else {
    signal.side = side;
    signal.manual = true;
    signal.clock = 0;
  }
  signal.turned = false;
  signal.straight = 0;
  return signal;
}

/** Flips the hazard lamps on or off. */
function toggleHazard(signal) {
  signal.hazard = !signal.hazard;
  if (!signal.side) signal.clock = 0;
  return signal;
}

/** Advances a turn signal by dt seconds of steering input (-1..1, positive left) at a speed in m/s. */
function stepTurnSignal(signal, steer, speed, dt) {
  const s = Math.abs(speed);
  const side = steer > TURN_SIGNAL.steerAbove ? 1 : steer < -TURN_SIGNAL.steerAbove ? -1 : 0;
  if (signal.manual) {
    // A hand-set stalk ignores the speed window and cancels only once its turn is done
    if (side === signal.side) {
      signal.turned = true;
      signal.straight = 0;
    } else if (side === 0) {
      signal.straight += dt;
      if (signal.turned && signal.straight >= TURN_SIGNAL.cancelAfter) {
        signal.side = 0;
        signal.manual = false;
        signal.turned = false;
      }
    } else signal.straight = 0;
  } else if (side !== 0 && s >= TURN_SIGNAL.minSpeed && s <= TURN_SIGNAL.maxSpeed) {
    signal.held = signal.pending === side ? signal.held + dt : dt;
    signal.pending = side;
    signal.straight = 0;
    if (signal.held >= TURN_SIGNAL.holdFor) signal.side = side;
  } else {
    signal.pending = 0;
    signal.held = 0;
    if (side === 0) signal.straight += dt;
    if (signal.straight >= TURN_SIGNAL.cancelAfter || s > TURN_SIGNAL.maxSpeed) signal.side = 0;
  }
  signal.clock = signal.side || signal.hazard ? signal.clock + dt : 0;
  return signal;
}

/** The lamp levels { left, right } a turn signal shows this instant: lit for the first half of each cycle. */
function turnLamps(signal) {
  const on = (signal.side !== 0 || signal.hazard) && signal.clock % TURN_SIGNAL.period < TURN_SIGNAL.period / 2;
  if (signal.hazard) return { left: on ? 1 : 0, right: on ? 1 : 0 };
  return { left: on && signal.side > 0 ? 1 : 0, right: on && signal.side < 0 ? 1 : 0 };
}

// ---------------------------------------------------------------------------------------------------------------------
// On foot: the over-the-shoulder camera, first person, and how the body moves under them. Angles follow the bodies'
// heading: yaw 0 looks along +z, a larger yaw turns left (towards +x), and pitch is positive looking up.

const PERSON_CAMERA = {
  pivotHeight: 1.55,   // m above the feet the arm hangs from: the shoulders of a 1.8 m body
  shoulder: 0.5,       // m to the right of the pivot, so the body sits left of centre and the street ahead stays clear
  distance: 3.3,       // m of arm behind the shoulder at zoom 1
  aimShoulder: 0.66,   // aiming: further over the shoulder...
  aimDistance: 1.9,    // ...and closer in behind it
  aimRate: 12,         // 1/s the camera closes on the aiming view and leaves it
  tightWiden: 38,      // ...and seen through a lens this many degrees wider, or the body would not fit in the view
  tightArm: 1.3,       // m of arm under which the lens starts to rise over the head...
  tightLift: 0.8,     // ...this far at the shortest arm, in metres...
  tightTip: 0.46,      // ...tipped down by this much, in radians
  minArm: 0.35,        // the arm never gets shorter than this, however close the wall
  probe: 0.25,         // m kept between the lens and anything it would otherwise touch
  eyeHeight: 1.66,     // first person: the eyes of the same body, over its centre so the 0.48 m collider keeps walls off
  pitch: -0.1,         // the resting pitch: a little down, the camera about 1.9 m up
  thirdPitch: [-1.2, 0.85],
  firstPitch: [-1.45, 1.45],
  fov: { third: 52, first: 62 }, // vertical degrees: about 80 and 91 horizontal at 16:9
  near: 0.1,           // m; reversed float depth keeps the precision, and a wall at arm's length is not cut open
  followRate: 14,      // 1/s the pivot closes on the body horizontally
  followRateY: 7,      // 1/s vertically, so a jump or a curb is not a jolt
  armReturnRate: 3.5,  // 1/s the arm grows back out once a wall is passed (it shortens instantly)
  recenterAfter: 2.5,  // s with no look input before the camera drifts back behind a moving body
  recenterRate: 1.2,   // 1/s
  mouse: 0.0022,       // rad per pixel under pointer lock at sensitivity 1
  drag: 0.0055,        // rad per pixel of a drag or a touch swipe
  pad: { yaw: 3.4, pitch: 2.1, curve: 2 } // rad/s at full stick, and the response exponent past the deadzone
};

// m ahead of the shoulder that have to be clear before the other shoulder is looked at
const SIGHT = 3;

// How near, in metres, a body on foot has to be to a vehicle to get in

const PERSON_MOVE = {
  run: 5.8,          // m/s at full stick or with a key held
  sprint: 8.2,       // m/s with Shift / L3, the old top speed
  accel: 24,         // m/s^2 towards the wanted velocity on the ground
  decel: 30,         // m/s^2 when letting go
  airControl: 0.3,   // share of that acceleration in the air
  crouch: 2.4,       // m/s crouched
  crouchDrop: 0.42,  // m the hips and the camera's pivot come down, crouched
  crouchRate: 12,    // 1/s the body closes on the crouch or stands up
  crouchHit: 0.6,    // share of a shot's chance to land on somebody crouched
  aimTurnRate: 22,   // rad/s the body swings to face the view while aiming or firing
  turnRate: 11,      // rad/s cap on how fast the body swings round to face where it goes
  turnSmooth: 16,    // 1/s exponential approach under that cap
  jumpSpeed: 5.2,
  gravity: 14.5,
  coyote: 0.12,      // s after walking off a curb a jump still counts
  buffer: 0.15       // s a press before landing is kept for the landing
};

const LOOK_SENSITIVITY = { min: 0.25, max: 2.5, fallback: 1 };

// The follow cameras at the wheel, on the bike and in the air: an orbit the mouse or right stick holds, which drifts
// back behind the vehicle once it has been left alone, and a spring arm that pulls in before anything in the way.
const VEHICLE_CAMERA = Object.freeze({
  restPitch: 0.09,
  pitch: Object.freeze([-0.32, 0.68]),
  recenterAfter: 1.2, // s without look input
  recenterRate: 2.2,  // 1/s
  minSpeed: 0.5,      // m/s; a parked vehicle keeps the view the player chose
  minArm: 1.2         // m
});

/** An orbit pitch held inside its limits; anything that is not a number is the resting pitch. */
function clampOrbitPitch(pitch) {
  const [lo, hi] = VEHICLE_CAMERA.pitch;
  return Number.isFinite(pitch) ? Math.max(lo, Math.min(hi, pitch)) : VEHICLE_CAMERA.restPitch;
}

/**
 * One frame of a vehicle's orbit { yaw, pitch, idle }: `idle` counts the time since the last look input (held at 0
 * while a drag is down), and past VEHICLE_CAMERA.recenterAfter a moving vehicle gets its view back from behind.
 */
function stepRecenter(orbit, dt, { speed = 0, held = false } = {}) {
  const step = dt > 0 ? dt : 0;
  orbit.idle = held ? 0 : orbit.idle + step;
  if (orbit.idle < VEHICLE_CAMERA.recenterAfter || !(Math.abs(speed) > VEHICLE_CAMERA.minSpeed)) return orbit;
  const k = 1 - Math.exp(-VEHICLE_CAMERA.recenterRate * step);
  orbit.yaw = wrapAngle(orbit.yaw) * (1 - k);
  orbit.pitch += (VEHICLE_CAMERA.restPitch - orbit.pitch) * k;
  return orbit;
}

/** A look sensitivity read back from storage or a slider, kept within range; anything else is the default. */
function clampSensitivity(value) {
  const n = Number(value);
  if (value === null || value === '' || !Number.isFinite(n) || n <= 0) return LOOK_SENSITIVITY.fallback;
  return Math.max(LOOK_SENSITIVITY.min, Math.min(LOOK_SENSITIVITY.max, n));
}

/** An angle wrapped into (-PI, PI]. */
function wrapAngle(a) {
  if (!Number.isFinite(a)) return 0;
  const r = a - Math.PI * 2 * Math.floor((a + Math.PI) / (Math.PI * 2));
  return r === -Math.PI ? Math.PI : r;
}

/**
 * The world direction an input asks for, relative to the camera's yaw: forward/back along the view, left/right across
 * it. Each input is -1..1; the result's `amount` is 0..1 (a diagonal is not faster) and x/z are a unit vector.
 */
function cameraRelativeMove(forward, right, yaw) {
  const f = Number.isFinite(forward) ? forward : 0;
  const r = Number.isFinite(right) ? right : 0;
  const length = Math.hypot(f, r);
  if (length < 1e-4) return { x: 0, z: 0, amount: 0 };
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  // The camera's right, with a larger yaw turning left: (-cos, sin)
  const x = (fx * f - fz * r) / length;
  const z = (fz * f + fx * r) / length;
  return { x, z, amount: Math.min(1, length) };
}

/** `current` turned towards `target` the short way round, exponentially but never faster than `maxRate` rad/s. */
function turnToward(current, target, dt, maxRate = PERSON_MOVE.turnRate, smooth = PERSON_MOVE.turnSmooth) {
  if (!(dt > 0)) return current;
  const delta = wrapAngle(target - current);
  const eased = delta * (1 - Math.exp(-smooth * dt));
  const cap = maxRate * dt;
  return current + Math.max(-cap, Math.min(cap, eased));
}

/** A planar velocity moved towards the wanted one by at most `rate` x dt (m/s): the acceleration and braking curve. */
function approachVelocity(vx, vz, wantX, wantZ, rate, dt) {
  const dx = wantX - vx, dz = wantZ - vz;
  const gap = Math.hypot(dx, dz);
  const step = Math.max(0, rate * (dt > 0 ? dt : 0));
  if (gap <= step || gap < 1e-9) return { vx: wantX, vz: wantZ };
  return { vx: vx + dx / gap * step, vz: vz + dz / gap * step };
}

/**
 * The velocity left after a collision moved the body by (movedX, movedZ) this frame: the speed into a wall is lost and
 * the slide along it kept, but a push out of an overlap or a shore clamp never adds speed beyond what it had.
 */
function slideVelocity(vx, vz, movedX, movedZ, dt) {
  if (!(dt > 0)) return { vx: 0, vz: 0 };
  const cap = Math.hypot(vx, vz);
  let nx = movedX / dt, nz = movedZ / dt;
  const speed = Math.hypot(nx, nz);
  if (!Number.isFinite(speed)) return { vx: 0, vz: 0 };
  if (speed > cap) {
    const scale = cap > 0 ? cap / speed : 0;
    nx *= scale;
    nz *= scale;
  }
  return { vx: nx, vz: nz };
}

/** Jump timing state: coyote time left, buffered press left, and whether the button was down last frame. */
function createJumpState() {
  return { coyote: 0, buffer: 0, held: false };
}

/**
 * One frame of jump timing. A press is remembered for PERSON_MOVE.buffer seconds, and the ground for PERSON_MOVE.coyote
 * seconds after leaving it; a jump fires when both overlap, and spends both (so holding the button does not bounce).
 * Returns whether to jump this frame.
 */
function stepJump(state, grounded, pressed, dt) {
  const step = dt > 0 ? dt : 0;
  if (pressed && !state.held) state.buffer = PERSON_MOVE.buffer;
  else state.buffer = Math.max(0, state.buffer - step);
  state.held = !!pressed;
  if (grounded) state.coyote = PERSON_MOVE.coyote;
  else state.coyote = Math.max(0, state.coyote - step);
  if (state.buffer > 0 && state.coyote > 0) {
    state.buffer = 0;
    state.coyote = 0;
    return true;
  }
  return false;
}

/** A look { yaw, pitch } turned by the given amounts, pitch held inside the view's limits. */
function turnLook(look, dYaw, dPitch, view = 'third') {
  const [lo, hi] = view === 'first' ? PERSON_CAMERA.firstPitch : PERSON_CAMERA.thirdPitch;
  look.yaw = wrapAngle(look.yaw + (Number.isFinite(dYaw) ? dYaw : 0));
  look.pitch = Math.max(lo, Math.min(hi, look.pitch + (Number.isFinite(dPitch) ? dPitch : 0)));
  return look;
}

/** A stick's look past its (already removed) radial deadzone, shaped so small tilts aim finely: x, y in -1..1. */
function lookCurve(x, y, exponent = PERSON_CAMERA.pad.curve) {
  const m = Math.hypot(x || 0, y || 0);
  if (!(m > 0)) return { x: 0, y: 0 };
  const shaped = Math.pow(Math.min(1, m), exponent) / m;
  return { x: x * shaped, y: y * shaped };
}

/** The unit view direction of a look. */
function lookDirection(look) {
  const c = Math.cos(look.pitch);
  return { x: Math.sin(look.yaw) * c, y: Math.sin(look.pitch), z: Math.cos(look.yaw) * c };
}

/**
 * Where the camera wants to be for a body at `pivot`'s feet and a look, before collision: `pivot` (the arm's root),
 * `shoulder` (the root moved to the right) and `eye`, plus the view direction. First person puts the eye in the head.
 */
function personCameraPose(feet, look, view, zoom = 1, aim = 0) {
  const dir = lookDirection(look);
  if (view === 'first') {
    const eye = { x: feet.x, y: feet.y + PERSON_CAMERA.eyeHeight, z: feet.z };
    return { pivot: eye, shoulder: eye, eye, dir, arm: 0, side: { x: 0, z: 0 } };
  }
  const pivot = { x: feet.x, y: feet.y + PERSON_CAMERA.pivotHeight, z: feet.z };
  const side = { x: -Math.cos(look.yaw), z: Math.sin(look.yaw) };
  const share = Math.min(1, Math.max(0, aim || 0));
  const reach = PERSON_CAMERA.shoulder + (PERSON_CAMERA.aimShoulder - PERSON_CAMERA.shoulder) * share;
  const shoulder = { x: pivot.x + side.x * reach, y: pivot.y, z: pivot.z + side.z * reach };
  const distance = PERSON_CAMERA.distance + (PERSON_CAMERA.aimDistance - PERSON_CAMERA.distance) * share;
  const arm = distance * (Number.isFinite(zoom) && zoom > 0 ? zoom : 1);
  const eye = { x: shoulder.x - dir.x * arm, y: shoulder.y - dir.y * arm, z: shoulder.z - dir.z * arm };
  return { pivot, shoulder, eye, dir, arm, side, reach };
}

// A collider's footprint as a polygon: its own, or the four corners of its (oriented) box, built once.
function footprintOf(c) {
  if (c.polygon) return c.polygon;
  if (c._armFootprint) return c._armFootprint;
  const o = c.obb;
  let ring;
  if (o) {
    // The collision code maps world to local with lx = dx cs - dz sn, lz = dx sn + dz cs; this is its inverse
    ring = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sz]) => {
      const lx = sx * o.hx, lz = sz * o.hz;
      return { x: o.cx + lx * o.cs + lz * o.sn, z: o.cz - lx * o.sn + lz * o.cs };
    });
  } else {
    ring = [{ x: c.minX, z: c.minZ }, { x: c.maxX, z: c.minZ }, { x: c.maxX, z: c.maxZ }, { x: c.minX, z: c.maxZ }];
  }
  c._armFootprint = { outer: ring, holes: [] };
  return c._armFootprint;
}

function insideRing(ring, x, z) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a.z > z) !== (b.z > z) && x < (b.x - a.x) * (z - a.z) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

function insideFootprint(poly, x, z) {
  if (!insideRing(poly.outer, x, z)) return false;
  return !(poly.holes || []).some((hole) => insideRing(hole, x, z));
}

/**
 * How far along a ray (origin a, unit direction d) it first enters a collider - a footprint extruded from minY (0 when
 * unset) to maxY - within maxT; Infinity when it does not. A ray that starts inside one ignores it.
 */
function rayEntersCollider(c, ax, ay, az, dx, dy, dz, maxT) {
  const bottom = c.minY ?? 0, top = c.maxY;
  if (!Number.isFinite(top)) return Infinity;
  const poly = footprintOf(c);
  if (ay >= bottom && ay <= top && insideFootprint(poly, ax, az)) return Infinity;
  let best = Infinity;
  for (let r = -1; r < (poly.holes || []).length; r++) {
    const ring = r < 0 ? poly.outer : poly.holes[r];
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const p = ring[j], q = ring[i], ex = q.x - p.x, ez = q.z - p.z;
      const cross = dx * ez - dz * ex;
      if (Math.abs(cross) < 1e-12) continue;
      const qx = p.x - ax, qz = p.z - az;
      const t = (qx * ez - qz * ex) / cross, u = (qx * dz - qz * dx) / cross;
      if (t <= 0 || t >= best || t > maxT || u < 0 || u > 1) continue;
      const y = ay + dy * t;
      if (y >= bottom && y <= top) best = t;
    }
  }
  // Down onto a low roof (a planter, a kiosk) when looking up from beside it
  if (dy < 0 && ay > top) {
    const t = (top - ay) / dy;
    if (t > 0 && t < best && t <= maxT && insideFootprint(poly, ax + dx * t, az + dz * t)) best = t;
  }
  return best;
}

/** How long an arm of `length` may be when a ray along it first hits at `hit` (Infinity: nothing in the way). */
function armDistance(length, hit, probe = PERSON_CAMERA.probe, min = 0) {
  if (hit === Infinity) return length;
  return Math.max(Math.min(min, length), Math.min(length, hit - probe));
}

/** The free length of a ray against a list of colliders, less the lens's probe radius, never below 0. */
function clearLength(colliders, from, to, probe = PERSON_CAMERA.probe) {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
  const length = Math.hypot(dx, dy, dz);
  if (!(length > 1e-6)) return 0;
  const ux = dx / length, uy = dy / length, uz = dz / length;
  let hit = Infinity;
  for (const c of colliders || []) {
    // A post or a trunk does not pull the camera in
    if (c.thin) continue;
    const t = rayEntersCollider(c, from.x, from.y, from.z, ux, uy, uz, length + probe);
    if (t < hit) hit = t;
  }
  return armDistance(length, hit, probe);
}

/**
 * The spring arm: how long it may be behind the shoulder against the colliders in reach, given where it wants to be
 * (`pose` from personCameraPose). The shoulder offset is shortened first, so a wall at the right shoulder pulls the
 * camera in behind the head instead of through the wall. Returns { side, arm } in metres.
 */
function springArm(colliders, pose) {
  const reach = pose.reach ?? PERSON_CAMERA.shoulder;
  const sideTo = { x: pose.pivot.x + pose.side.x * reach, y: pose.pivot.y, z: pose.pivot.z + pose.side.z * reach };
  const side = reach > 0 ? clearLength(colliders, pose.pivot, sideTo) : 0;
  const shoulder = { x: pose.pivot.x + pose.side.x * side, y: pose.pivot.y, z: pose.pivot.z + pose.side.z * side };
  const back = { x: shoulder.x - pose.dir.x * pose.arm, y: shoulder.y - pose.dir.y * pose.arm, z: shoulder.z - pose.dir.z * pose.arm };
  const arm = Math.max(Math.min(PERSON_CAMERA.minArm, pose.arm), clearLength(colliders, shoulder, back));
  // A wall just past this shoulder would fill the view while the other side sees the street: change shoulders
  const view = (at) => clearLength(colliders, at, { x: at.x + pose.dir.x * SIGHT, y: at.y + pose.dir.y * SIGHT, z: at.z + pose.dir.z * SIGHT });
  const ahead = view(shoulder);
  if (ahead >= SIGHT / 2) return { side, arm };
  const otherTo = { x: pose.pivot.x - pose.side.x * reach, y: pose.pivot.y, z: pose.pivot.z - pose.side.z * reach };
  const other = clearLength(colliders, pose.pivot, otherTo);
  const there = { x: pose.pivot.x - pose.side.x * other, y: pose.pivot.y, z: pose.pivot.z - pose.side.z * other };
  if (view(there) <= ahead + 1) return { side, arm };
  const behind = { x: there.x - pose.dir.x * pose.arm, y: there.y - pose.dir.y * pose.arm, z: there.z - pose.dir.z * pose.arm };
  return { side: -other, arm: Math.max(Math.min(PERSON_CAMERA.minArm, pose.arm), clearLength(colliders, there, behind)) };
}

/**
 * With a wall at its back the arm is too short to see past the body from the shoulder: the lens comes in over the head
 * tips down and widens, so the player stays on screen. Returns the share of the shoulder offset kept, the lift in
 * metres, the downward tip in radians and the extra field of view in degrees. Aiming keeps the lens nearly level.
 */
function tightView(arm, aim = 0) {
  const t = Math.min(1, Math.max(0, (PERSON_CAMERA.tightArm - arm) / (PERSON_CAMERA.tightArm - PERSON_CAMERA.minArm)));
  return { side: 1 - 0.4 * t, lift: PERSON_CAMERA.tightLift * t * (1 - 0.6 * aim), tip: PERSON_CAMERA.tightTip * t * (1 - 0.7 * aim), widen: PERSON_CAMERA.tightWiden * t };
}

/** The arm's length this frame: in at once to clear a wall, back out gently once the wall is passed. */
function stepArm(current, allowed, dt, rate = PERSON_CAMERA.armReturnRate) {
  if (!Number.isFinite(current) || allowed <= current) return allowed;
  return current + (allowed - current) * (1 - Math.exp(-rate * (dt > 0 ? dt : 0)));
}

// The keyboard, by action. Nothing is bound to Ctrl: with W or Shift+W it closes the tab or the window, and no page can stop that.
const KEY_BINDINGS = Object.freeze({
  forward: ['KeyW', 'ArrowUp'],
  backward: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  up: ['Space'],
  down: ['KeyQ', 'KeyC'],
  turbo: ['ShiftLeft', 'ShiftRight'] // the helicopter's turbo and the walker's sprint; Shift+V still steps the camera back
});

/** How far a crouch (0 standing to 1 down) brings the eyes down from `eye`, and the share of hits still landing. */
function crouchProfile(crouch, eye) {
  const low = Math.max(0, Math.min(1, crouch || 0));
  return { eye: eye - PERSON_MOVE.crouchDrop * low, hitChance: 1 - (1 - PERSON_MOVE.crouchHit) * low };
}

/**
 * Whether a crouched walker stays down this frame. Sprinting stands them up, unless the sprint input has been held
 * since before the crouch began (`heldSinceCrouch`): it must be let go and pressed again first.
 */
function staysCrouched(crouching, sprinting, heldSinceCrouch) {
  return Boolean(crouching) && !(sprinting && !heldSinceCrouch);
}

// A crouch taken at a sprint slides: faster than this (m/s) starts one, with this much of a kick, losing this much a second
const SLIDE = { from: 7, boost: 1.12, friction: 6 };

/** The velocity a slide starts with, or null when too slow to slide. */
function startSlide(vx, vz) {
  return Math.hypot(vx, vz) < SLIDE.from ? null : { vx: vx * SLIDE.boost, vz: vz * SLIDE.boost };
}

/** The slide's velocity a frame later, or null once it is down to a crouched walk. */
function stepSlide(vx, vz, dt) {
  const speed = Math.hypot(vx, vz);
  const left = speed - SLIDE.friction * Math.max(0, dt);
  return left <= PERSON_MOVE.crouch ? null : { vx: (vx / speed) * left, vz: (vz / speed) * left };
}

export {
  SLIDE, startSlide, stepSlide,
  crouchProfile, staysCrouched,
  BODY_MOTION, KEY_BINDINGS, BRAKE_LAMP, HELI_CRUISE_SPEED, LAMP_GLOW, HELI_TURBO, LOOK_SENSITIVITY, PERSON_CAMERA, PERSON_MOVE, TURN_SIGNAL, VEHICLE_CAMERA,
  approachVelocity, armDistance, clampOrbitPitch, stepRecenter, arrivalFor, bodyIsFinite, brakeLamp, cameraRelativeMove, clampSensitivity, clearLength,
  createJumpState, createTurnSignal, heliTopSpeed, hudReadout, lookCurve, lookDirection, personCameraPose,
  playerBrakeLamp, rayEntersCollider, settleBody, signalTurn, slideVelocity, springArm, stepArm, tightView, stepJump, stepTurbo,
  stepTurnSignal, toggleHazard, turnLamps, turnLook, turnToward, wrapAngle
};
