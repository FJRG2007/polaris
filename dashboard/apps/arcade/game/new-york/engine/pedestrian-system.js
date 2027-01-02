import * as THREE from 'three/webgpu';
import { blockAt } from './city-config.js';
import { createPedestrianRoutes } from './pedestrian-routes.js';
import { ramHit } from '../../../engine/shooter/vehicles/ramming.js';
import { MELEE, knockPose, meleeTarget } from '../../../engine/shooter/combat/melee.js';
import { CIVILIAN_HEALTH, NATURES, bodySpheres, hurtCivilian, natureFor } from '../../../engine/shooter/combat/civilians.js';
import { createWeaponModel } from '../../../engine/shooter/combat/weapon-models.js';
import { PersonCrowd, PersonRig, PEDESTRIAN_DIVE_DURATION } from '../../../engine/shooter/characters/pedestrians.js';

// Local pedestrian population: connected walks, curb queues, conversations and player avoidance.
// Traffic supplies crossing permissions and view checks; this system owns the crowd and its animation.
const NUM_PEDS = 340;
const PED_RADIUS = 320;
const NEAR_RADIUS = 350;
const PED_SPAWN_DISTANCE = 150;
const PED_AVOID_INTERVAL = 0.12;
const PANIC_SECONDS = 8;
const HEAR_SHOT = 40; // metres
const SEE_AIM = 25;
// How close to the line of aim counts as being aimed at (cosine), and how near a raised weapon frightens anyway
const AIMED_AT = 0.94;
const TOO_CLOSE = 5;
const STRUCK_SECONDS = 10; // on the ground before they are gone
const FALL_SECONDS = 0.9;
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

function createPedestrianSystem(network, { player, nearEdges, nearSignals, mayCross, walkOn, visible, nearView }) {
  let clock = 0;
  let focusX = 0, focusZ = 140;
  let hasView = false;
  let pedRange = 0;
  let pedCursor = 0;

  for (const n of network.nodes) {
    n.walkers = []; // pedestrians on its crosswalks
    n.curb = []; // pedestrians at or approaching its curbs
  }

  // One instanced draw per level of detail; every pedestrian has a PersonRig that plants its footsteps on the
  // sidewalk (no sliding), with their own build, height, sex, hair, clothes and gait
  const pedCrowd = new PersonCrowd(NUM_PEDS);
  const hash = (i, salt) => {
    const v = Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453;
    return v - Math.floor(v);
  };
  const peds = [];
  for (let i = 0; i < NUM_PEDS; i++) {
    const female = hash(i, 1) < 0.48;
    const hairRoll = hash(i, 2);
    peds.push({
      placed: false,
      crossesStreets: i % 6 === 0, // some start near crossings; everyone can use them along their route
      x: 0,
      z: 0,
      ax: 0, // track: start, direction, length; position along it and walking direction
      az: 0,
      ux: 0,
      uz: 1,
      len: 1,
      t: 0,
      dir: 1,
      node: null, // the intersection of its crosswalk, which side of it, where along it
      side: 0,
      coord: 0,
      line: 0, // its line over the crosswalk, off the centre line
      waiting: false,
      walkDelay: 0.2 + hash(i, 8) * 1.3,
      walkAt: -1,
      speed: 1.22 + (i % 5) * 0.1 + hash(i, 3) * 0.08, // preferred walking speed
      v: 0, // current speed, easing up to it and down to stops
      pause: 0,
      route: null,
      nextRoute: null,
      nextLeg: 0,
      goalX: 0,
      goalZ: 0,
      goalTime: 0,
      restTime: 0,
      socialTime: 0,
      conversation: null,
      avoidUntil: 0,
      avoidCheck: 0,
      avoidSpeed: 0,
      avoidT: 0,
      resumeDir: 0,
      dodge: 0,
      dodgeTarget: 0,
      diveStart: -Infinity,
      diveHeading: 0,
      diveT: 0,
      panicUntil: 0,
      fearX: 0,
      fearZ: 0,
      struck: null,
      knockedAt: -1, // punched to the ground, getting up again
      brawlUntil: 0, // hitting back until then
      nextBlow: 0,
      off: null, // metres still to walk back onto their track after a fight or a shove
      health: CIVILIAN_HEALTH,
      index: i, // the same person in every browser of a session
      heading: 0,
      loose: false, // off their route: put somewhere by a car or another player's hit
      puppet: null, // drawn as the host of a session says
      heldUntil: 0, // something happened to them: not recycled until then
      nature: natureFor(hash(i, 9)),
      spheres: null, // what a round is tried against
      rig: new PersonRig({
        seed: i * 1.6180339 + 0.13,
        female,
        scale: (female ? 0.91 : 0.97) + hash(i, 4) * 0.1,
        girth: 0.9 + hash(i, 5) * 0.24,
        hair: female ? (hairRoll < 0.68 ? 1 : 0.3 + hairRoll * 0.25) : hairRoll < 0.08 ? 1 : hairRoll * 0.35,
        armSwing: 0.75 + hash(i, 6) * 0.5,
        stride: 0.94 + hash(i, 7) * 0.12
      })
    });
  }

  const KERB = 1.6; // how far along a crosswalk track pedestrians wait to cross (the curb is 2 m along)
  const pedRoutes = createPedestrianRoutes(network, blockAt);
  const track = { ax: 0, az: 0, ux: 0, uz: 1, len: 1, node: null, side: 0, line: 0, route: null };

  function sidewalkTrack(e) {
    const choices = pedRoutes.along(e);
    if (!choices.length) return false;
    const route = choices[Math.floor(Math.random() * choices.length)];
    Object.assign(track, route, { route });
    return true;
  }

  function crosswalkTrack(n) {
    const choices = pedRoutes.across(n);
    if (!choices.length) return false;
    const route = choices[Math.floor(Math.random() * choices.length)];
    Object.assign(track, route, { route });
    return true;
  }

  // Who is at (or just past) the curbs of each intersection's crosswalks, for whoever comes up behind to queue
  const QUEUE_GAP = 0.62; // m from one person standing in a queue to the next
  const curbNodes = [];
  const curbProgress = (p) => (p.dir > 0 ? p.t : p.len - p.t); // m along its way over (the curb it waits at is KERB)
  function nextCrossingLeg(p) {
    const route = p.nextRoute;
    if (!route) return null;
    for (let i = p.nextLeg; i < route.length; i++) {
      if (route[i].track.node) return route[i];
    }
    return null;
  }
  function atCurb(p) {
    const crossing = p.node ? null : nextCrossingLeg(p);
    const n = p.node || crossing?.track.node;
    if (!n || (p.node && curbProgress(p) > KERB + 0.5) || p._curbNode === n) return;
    if (!n.curb.length) curbNodes.push(n);
    n.curb.push(p);
    p._curbNode = n;
  }
  function gatherCurbs() {
    for (const n of curbNodes) {
      for (let i = 0; i < n.curb.length; i++) n.curb[i]._curbNode = null;
      n.curb.length = 0;
    }
    curbNodes.length = 0;
    for (let i = 0; i < peds.length; i++) {
      const p = peds[i];
      if (p.placed && !p.loose) atCurb(p);
    }
  }

  // Try crosswalks first for crossing pedestrians, then fall back to sidewalks if no suitable crossing fits.
  /** Whole again, for the next person this one of the pool plays. */
  function restore(p) {
    p.health = CIVILIAN_HEALTH;
    p.knockedAt = -1;
    p.brawlUntil = p.heldUntil = 0;
    p.loose = false;
    p.puppet = p.off = null;
  }

  function spawnPed(p, rMin, rMax, protectView) {
    const rMinSq = rMin * rMin, rMaxSq = rMax * rMax, gapSq = QUEUE_GAP * QUEUE_GAP;
    for (let attempt = 0; attempt < 10; attempt++) {
      const crosswalk = p.crossesStreets && nearSignals.length > 0 && attempt < 5;
      const ok = crosswalk
        ? crosswalkTrack(nearSignals[Math.floor(Math.random() * nearSignals.length)])
        : nearEdges.length > 0 && sidewalkTrack(nearEdges[Math.floor(Math.random() * nearEdges.length)]);
      if (!ok) continue;
      const along = (focusX - track.ax) * track.ux + (focusZ - track.az) * track.uz;
      const minT = Math.max(0, along - rMax), maxT = Math.min(track.len, along + rMax);
      if (minT > maxT) continue;
      const t = crosswalk ? (Math.random() < 0.5 ? Math.random() * KERB : track.len - Math.random() * KERB) : minT + Math.random() * (maxT - minT);
      const x = track.ax + track.ux * t;
      const z = track.az + track.uz * t;
      const dx = x - focusX, dz = z - focusZ;
      const d2 = dx * dx + dz * dz;
      if (d2 < rMinSq || d2 > rMaxSq || (protectView && nearView(x, z, 2, PED_SPAWN_DISTANCE))) continue;
      if (player.active && (x - player.x) * (x - player.x) + (z - player.z) * (z - player.z) < 100) continue;
      if (crosswalk) {
        let crowded = false;
        const curb = track.node.curb;
        for (let i = 0; i < curb.length; i++) {
          const q = curb[i];
          if ((q.x - x) * (q.x - x) + (q.z - z) * (q.z - z) < gapSq) { crowded = true; break; }
        }
        if (crowded) continue;
      }
      if (p.conversation) endConversation(p.conversation);
      Object.assign(p, track);
      p.t = t;
      p.dir = t < track.len * 0.5 ? 1 : -1;
      p.x = x;
      p.z = z;
      p.v = crosswalk ? 0 : p.speed;
      p.pause = 0;
      p.waiting = false;
      p.walkAt = -1;
      p.avoidUntil = 0;
      p.resumeDir = 0;
      p.dodge = p.dodgeTarget = 0;
      p.diveStart = -Infinity;
      p.avoidCheck = clock + Math.random() * PED_AVOID_INTERVAL;
      p.nextRoute = null;
      p.nextLeg = 0;
      p.goalTime = 0;
      p.restTime = clock + 25 + Math.random() * 45;
      p.socialTime = clock + 5 + Math.random() * 15;
      p._curbNode = null;
      p.rig.placed = false; // stands afresh where it now is
      p.struck = null;
      p.panicUntil = 0;
      restore(p);
      p.placed = true;
      if (crosswalk) atCurb(p);
      return true;
    }
    return false;
  }

  // Continue through validated sidewalk corners. Crossing tracks retain their curb queues and right of way;
  // only a dead end needs a turnaround. Goals guide local choices without a city-wide path search.
  const PED_ACCEL = 1.3; // m/s^2 setting off
  const PED_BRAKE = 1.6; // m/s^2 easing to a stop
  const TURN_TIME = 0.85; // s turning round at the end of the track
  const PED_ESCAPE_SPEED = 5;
  const PED_ESCAPE_ACCEL = 9;
  const PED_ESCAPE_BRAKE = 6;
  const PED_LOOKAHEAD = 1.5;
  const PED_DIVE_DISTANCE = 1.9;
  const PED_DODGE_SPEED = PED_DIVE_DISTANCE / 0.5;

  // Limit an escape to the current validated track, respecting curbs and people in either direction.
  // Only threatened pedestrians do this local scan, at most once every 120 ms.
  function escapeRoom(p, dir) {
    let room = dir > 0 ? p.len - p.t : p.t;
    const s = dir > 0 ? p.t : p.len - p.t;
    if (p.node && s <= KERB + 1e-6 && !mayCross(p)) room = Math.min(room, Math.max(0, KERB - s));
    for (const q of peds) {
      if (q === p || !q.placed) continue;
      const dx = q.x - p.x, dz = q.z - p.z;
      const forward = (dx * p.ux + dz * p.uz) * dir;
      if (forward <= 0 || forward > Math.min(room + QUEUE_GAP, 6)) continue;
      const side = dx * p.uz - dz * p.ux;
      if (Math.abs(side) < QUEUE_GAP) room = Math.min(room, Math.max(0, forward - Math.sqrt(QUEUE_GAP * QUEUE_GAP - side * side)));
    }
    return room;
  }

  // Sweep the pedestrian against the player's oriented footprint. Short linear segments account for braking,
  // acceleration and track ends without missing fast vehicles between samples or allocating temporary vectors.
  function playerContactTime(p, speed, room, emergency = true, dodgeTarget = p.dodgeTarget, diving = false) {
    const dir = speed < 0 ? -1 : speed > 0 ? 1 : p.dir;
    let v = diving ? speed : dir === p.dir ? p.v * p.dir : 0;
    let moved = 0;
    let side = p.dodge;
    const dx = p.x - player.x, dz = p.z - player.z;
    let x = dx * player.fz - dz * player.fx, z = dx * player.fx + dz * player.fz;
    const ux = p.ux * player.fz - p.uz * player.fx, uz = p.ux * player.fx + p.uz * player.fz;
    const vx = player.vx * player.fz - player.vz * player.fx, vz = player.vx * player.fx + player.vz * player.fz;
    const sideways = dodgeTarget !== p.dodge;
    const diveX = Math.abs(sideways ? uz : ux), diveZ = Math.abs(sideways ? ux : uz);
    // A prone pedestrian is longer than a standing one; project that body into the car's frame too.
    const halfW = player.halfW + (diving ? diveX + 0.4 * diveZ : 0.45);
    const halfL = player.halfL + (diving ? diveZ + 0.4 * diveX : 0.45);
    const acceleration = emergency ? PED_ESCAPE_ACCEL : PED_ACCEL;
    const braking = emergency ? PED_ESCAPE_BRAKE : 2 * PED_BRAKE;
    const step = 0.25;
    for (let time = 0; time < PED_LOOKAHEAD; time += step) {
      const rate = Math.abs(speed) > Math.abs(v) ? acceleration : braking;
      const nextV = diving ? speed : v + clamp(speed - v, -rate * step, rate * step);
      const distance = Math.min(room - moved, Math.abs((v + nextV) * 0.5 * step));
      moved += distance;
      const sideStep = clamp(dodgeTarget - side, -(diving || dodgeTarget ? PED_DODGE_SPEED : 1.8) * step, (diving || dodgeTarget ? PED_DODGE_SPEED : 1.8) * step);
      side += sideStep;
      const sx = ux * dir * distance + uz * sideStep - vx * step;
      const sz = uz * dir * distance - ux * sideStep - vz * step;
      let enter = 0, exit = 1;
      for (let axis = 0; axis < 2; axis++) {
        const pos = axis ? z : x, delta = axis ? sz : sx;
        const extent = axis ? halfL : halfW;
        if (Math.abs(delta) < 1e-6) {
          if (Math.abs(pos) > extent) { exit = -1; break; }
        } else {
          const a = (-extent - pos) / delta, b = (extent - pos) / delta;
          enter = Math.max(enter, Math.min(a, b));
          exit = Math.min(exit, Math.max(a, b));
        }
      }
      if (enter <= exit) return time + enter * step;
      x += sx; z += sz; v = nextV;
    }
    return Infinity;
  }

  function turnPed(p, dir) {
    p.walkAt = -1;
    p.dir = dir;
    p.v = 0;
    p.nextRoute = null;
    p.nextLeg = 0;
    p.waiting = false;
  }

  function dodgeClear(p, offset, diving = false) {
    // Reserve space for the outstretched body as well as its centre when landing.
    const end = offset + (diving ? Math.sign(offset - p.dodge) * 0.9 : 0);
    if (!pedRoutes.canDodge(p, end)) return false;
    const dx = p.uz * (end - p.dodge), dz = -p.ux * (end - p.dodge);
    const lengthSq = dx * dx + dz * dz;
    for (const q of peds) {
      if (q === p || !q.placed) continue;
      const t = clamp(((q.x - p.x) * dx + (q.z - p.z) * dz) / lengthSq, 0, 1);
      if ((p.x + dx * t - q.x) ** 2 + (p.z + dz * t - q.z) ** 2 < QUEUE_GAP ** 2) return false;
    }
    return true;
  }

  function avoidPlayer(p) {
    // Commit to the landing and get-up; steering or walking during this pose would slide across the ground.
    if (clock - p.diveStart < PEDESTRIAN_DIVE_DURATION) return;
    // Stay off the walking line until the approaching vehicle has passed; returning is swept too.
    if (p.dodgeTarget && clock >= p.avoidUntil) {
      if ((!p.dodge || dodgeClear(p, 0)) && (!pedRange || playerContactTime(p, 0, 0, true, 0) === Infinity)) p.dodgeTarget = 0;
      else p.avoidUntil = clock + 0.6;
    }
    // A retreat is temporary: once clear, turn back toward the original destination instead of walking into
    // the people behind. Corner transitions below discard this old direction along with the escape boundary.
    if (p.resumeDir && (clock >= p.avoidUntil || !pedRange)) {
      if (p.dir !== p.resumeDir) {
        turnPed(p, p.resumeDir);
        p.pause = TURN_TIME;
      }
      p.resumeDir = 0;
      p.avoidCheck = 0;
    }
    if (!pedRange) { if (!p.dodgeTarget) p.avoidUntil = 0; return; }
    const dx = p.x - player.x, dz = p.z - player.z;
    if (dx * dx + dz * dz > pedRange * pedRange || clock < p.avoidCheck) return;
    p.avoidCheck = clock + PED_AVOID_INTERVAL;
    const ahead = p.dir > 0 ? p.len - p.t : p.t;
    const dodging = p.dodge !== 0 || p.dodgeTarget !== 0;
    const normalSpeed = dodging || p.pause > 0 || p.conversation || p.waiting ? 0 : p.speed;
    const normalRoom = p.node && curbProgress(p) <= KERB + 1e-6 && !mayCross(p) ? Math.max(0, KERB - curbProgress(p)) : ahead;
    const avoiding = clock < p.avoidUntil;
    const escapeAhead = Math.max(0, Math.min(ahead, (p.avoidT - p.t) * p.dir));
    const contact = playerContactTime(p, p.dir * normalSpeed, normalRoom, false);
    if (contact === Infinity
      && (!avoiding || playerContactTime(p, p.dir * p.avoidSpeed, escapeAhead) === Infinity)) return;

    const forward = escapeRoom(p, p.dir);
    const stop = playerContactTime(p, 0, forward);
    const inRoad = p.node && p.t > 2 && p.t < p.len - 2;
    let dir = p.dir, speed = 0, room = forward, best = stop, dodgeTarget = p.dodgeTarget;
    if (!dodging && ((inRoad && player.vx * player.vx + player.vz * player.vz > 1) || stop !== Infinity)) {
      speed = PED_ESCAPE_SPEED;
      best = playerContactTime(p, dir * speed, forward);
      // Corner connectors need their pending route; only full sidewalk/crosswalk tracks can turn around.
      if (p.node || p.route?.edge) {
        const back = escapeRoom(p, -dir);
        const retreat = playerContactTime(p, -dir * speed, back);
        if (retreat > best + (avoiding ? 0.2 : 0)
          || (!avoiding && retreat === Infinity && inRoad && ahead > p.len * 0.5)) {
          dir = -dir; room = back; best = retreat;
        }
      }
      if (stop > best) { dir = p.dir; speed = 0; room = forward; best = stop; }
    }
    if (!inRoad && player.vx * player.vx + player.vz * player.vz > 4 && best !== Infinity) {
      for (const offset of [p.dodge - PED_DIVE_DISTANCE, p.dodge + PED_DIVE_DISTANCE]) {
        if (!dodgeClear(p, offset, true)) continue;
        const escape = playerContactTime(p, 0, 0, true, offset, true);
        if (escape > best + 0.1) {
          best = escape; dodgeTarget = offset; dir = p.dir; speed = 0; room = 0;
        }
      }
    }
    const sideDive = Math.abs(dodgeTarget - p.dodgeTarget) > 0.5;
    const diveT = p.t + dir * PED_DIVE_DISTANCE;
    const flatLanding = !p.node || (Math.abs(diveT - 2) > 1 && Math.abs(diveT - (p.len - 2)) > 1);
    // In a crosswalk, dive along the checked escape route when the car is close. Include the prone body in
    // the room check and predict the stop at the landing, rather than assuming they keep running afterwards.
    const forwardDive = !dodging && !sideDive && contact < 1 && speed > 0 && room >= PED_DIVE_DISTANCE + 0.9 && flatLanding
      && player.vx * player.vx + player.vz * player.vz > 4
      && playerContactTime(p, dir * PED_DODGE_SPEED, PED_DIVE_DISTANCE, true, dodgeTarget, true) === Infinity;
    if (sideDive || forwardDive) {
      p.diveStart = clock;
      p.diveT = forwardDive ? diveT : p.t;
      const side = Math.sign(dodgeTarget - p.dodge);
      p.diveHeading = forwardDive ? Math.atan2(p.ux * dir, p.uz * dir) : Math.atan2(p.uz * side, -p.ux * side);
      speed = 0;
    }
    p.dodgeTarget = dodgeTarget;
    if (p.conversation) endConversation(p.conversation);
    if (!p.resumeDir) p.resumeDir = p.dir;
    if (dir !== p.dir) turnPed(p, dir);
    p.pause = 0;
    p.avoidSpeed = speed;
    p.avoidT = p.t + dir * room;
    p.avoidUntil = Math.max(clock + 0.6, p.diveStart + PEDESTRIAN_DIVE_DURATION);
    p.restTime = Math.max(p.restTime, clock + 5);
    p.socialTime = Math.max(p.socialTime, clock + 5);
  }

  const walkedNodes = [];
  function walk(p, dt) {
    const avoiding = clock < p.avoidUntil;
    const diving = clock - p.diveStart < PEDESTRIAN_DIVE_DURATION;
    const panic = clock < p.panicUntil;
    const dodging = p.dodge !== 0 || p.dodgeTarget !== 0;
    const brake = avoiding ? PED_ESCAPE_BRAKE : PED_BRAKE;
    if (p.pause > 0) p.pause = Math.max(0, p.pause - dt);
    const ahead = p.dir > 0 ? p.len - p.t : p.t;
    const gdx = p.x - p.goalX, gdz = p.z - p.goalZ;
    if (clock >= p.goalTime || gdx * gdx + gdz * gdz < 625) {
      const destination = nearEdges[Math.floor(Math.random() * nearEdges.length)];
      p.goalX = destination ? destination.sx + destination.dx * destination.len * 0.5 : p.x;
      p.goalZ = destination ? destination.sz + destination.dz * destination.len * 0.5 : p.z;
      p.goalTime = clock + 120 + Math.random() * 180;
    }
    if (!p.nextRoute && p.route && ahead < 4) {
      p.nextRoute = pedRoutes.next(p.route, p.dir, p.goalX, p.goalZ);
      p.nextLeg = 0;
      if (!p.node && p.nextRoute) atCurb(p);
    }
    if (!p.node && p.route?.edge && p.t > 6 && p.t < p.len - 6 && clock >= p.restTime) {
      p.pause = 1.5 + Math.random() * 3;
      p.restTime = clock + 35 + Math.random() * 55;
    }
    if (panic) {
      p.pause = 0;
      // Back the way they came when it leads to the danger, away from the ends of the walk
      if (!diving && !p.node && p.t > 1 && p.t < p.len - 1 && (p.ux * (p.x - p.fearX) + p.uz * (p.z - p.fearZ)) * p.dir < 0) {
        turnPed(p, -p.dir);
      }
    }
    let vMax = avoiding ? p.avoidSpeed : panic ? PED_ESCAPE_SPEED : p.pause > 0 || p.conversation ? 0 : p.speed;
    if (dodging || diving) p.v = vMax = 0;
    if (!p.nextRoute) vMax = Math.min(vMax, Math.sqrt(2 * brake * ahead));
    let room = Infinity;
    if (!p.node && p.nextRoute) {
      // A queue can reach back onto the sidewalk. Keep clear before entering its track, including short corner
      // segments; actual separation matters where the approach meets the crossing at an angle.
      const crossing = nextCrossingLeg(p);
      if (crossing) {
        const entranceX = crossing.track.ax + (crossing.dir < 0 ? crossing.track.ux * crossing.track.len : 0);
        const entranceZ = crossing.track.az + (crossing.dir < 0 ? crossing.track.uz * crossing.track.len : 0);
        let leader = null, nearestSq = Infinity;
        for (const q of crossing.track.node.curb) {
          const next = q.node ? null : nextCrossingLeg(q);
          const queued = q.node ? q : next?.track;
          if (!queued || queued.node !== crossing.track.node || queued.side !== crossing.track.side || (q.node ? q.dir : next.dir) !== crossing.dir || Math.abs(queued.line - crossing.track.line) > 0.55) continue;
          const edx = q.x - entranceX, edz = q.z - entranceZ;
          const distSq = edx * edx + edz * edz;
          if (!q.node && distSq < nearestSq) { leader = q; nearestSq = distSq; }
          if (q === p) continue;
          const dx = q.x - p.x, dz = q.z - p.z;
          const forward = (dx * p.ux + dz * p.uz) * p.dir;
          const lateral2 = Math.max(0, dx * dx + dz * dz - forward * forward);
          if (forward >= 0 && lateral2 < QUEUE_GAP * QUEUE_GAP) {
            room = Math.min(room, Math.max(0, forward - Math.sqrt(QUEUE_GAP * QUEUE_GAP - lateral2)));
          }
        }
        if (leader && leader !== p) {
          // The closest arrival merges first. Keep other approaches outside its remaining walking lines,
          // so perpendicular queues cannot trap each other at the entrance after WALK turns green.
          const yieldToLine = (line) => {
            const side = (p.x - line.ax) * line.uz - (p.z - line.az) * line.ux;
            const toward = (p.ux * line.uz - p.uz * line.ux) * p.dir;
            if (side * toward < 0) room = Math.min(room, Math.max(0, (Math.abs(side) - QUEUE_GAP - 0.01) / Math.abs(toward)));
          };
          yieldToLine(leader);
          for (let i = leader.nextLeg; i < leader.nextRoute.length; i++) {
            yieldToLine(leader.nextRoute[i].track);
            if (leader.nextRoute[i].track.node) break;
          }
        }
      }
    }
    let canCross = true;
    if (p.node) {
      // room to walk before standing: up to the curb unless p may cross, and up to the back of whoever is ahead
      const s = curbProgress(p);
      if (s <= KERB + 1e-6) {
        const walk = walkOn(p.side);
        if (!walk) p.walkAt = -1;
        else if (p.walkAt < 0) p.walkAt = clock + p.walkDelay;
        // React to WALK independently of the queue or vehicles still clearing the crossing.
        canCross = panic || (walk && (avoiding || clock >= p.walkAt) && mayCross(p));
      }
      room = s <= KERB + 1e-6 && !canCross ? Math.max(0, KERB - s) : Infinity;
      for (const q of p.node.curb) {
        if (q === p || q.node !== p.node || q.side !== p.side || q.dir !== p.dir || Math.abs(q.line - p.line) > 0.55) continue;
        const gap = curbProgress(q) - s;
        if (gap > 0) room = Math.min(room, Math.max(0, gap - QUEUE_GAP));
      }
    }
    if (avoiding) room = Math.min(room, Math.max(0, (p.avoidT - p.t) * p.dir));
    vMax = Math.min(vMax, Math.sqrt(2 * brake * room));
    p.v += clamp(vMax - p.v, -(avoiding ? brake : 2 * brake) * dt, (avoiding || panic ? PED_ESCAPE_ACCEL : PED_ACCEL) * dt);
    const movement = diving ? Math.min(Math.abs(p.diveT - p.t), PED_DODGE_SPEED * dt) : Math.min(p.v * dt, room);
    if (p.v * dt > room) p.v = 0;
    let t = p.t + p.dir * movement;
    const reachesCurb = !!p.node && curbProgress(p) <= KERB + 1e-6 && (p.dir > 0 ? t : p.len - t) >= KERB - 1e-6;
    p.waiting = !diving && reachesCurb && !canCross;
    if (p.waiting) {
      t = p.dir > 0 ? Math.min(t, KERB) : Math.max(t, p.len - KERB);
      p.v = 0;
    }
    if (!dodging && !diving && (p.dir > 0 ? t >= p.len : t <= 0)) {
      t = p.dir > 0 ? p.len : 0;
      if (p.nextRoute) {
        p.avoidUntil = 0;
        p.resumeDir = 0;
        p.avoidCheck = 0;
        const leg = p.nextRoute[p.nextLeg++];
        Object.assign(p, leg.track);
        p.route = leg.track;
        p.walkAt = -1;
        p.dir = leg.dir;
        t = p.dir > 0 ? 0 : p.len;
        p.t = t;
        if (p.node) atCurb(p); // later arrivals this frame must see the newly occupied entrance
        if (p.nextLeg === p.nextRoute.length) p.nextRoute = null;
      } else if (!avoiding) {
        p.dir = -p.dir;
        p.walkAt = -1;
        p.v = 0;
        p.pause = TURN_TIME;
      }
    }
    p.t = t;
    const dodgeStep = (diving || p.dodgeTarget ? PED_DODGE_SPEED : 1.8) * dt;
    p.dodge += clamp(p.dodgeTarget - p.dodge, -dodgeStep, dodgeStep);
    p.x = p.ax + p.ux * t + p.uz * p.dodge;
    p.z = p.az + p.uz * t - p.ux * p.dodge;
    if (p.off) {
      const left = Math.exp(-1.2 * dt);
      p.off.x *= left;
      p.off.z *= left;
      p.x += p.off.x;
      p.z += p.off.z;
      if (Math.hypot(p.off.x, p.off.z) < 0.05) p.off = null;
    }
    if (p.node && ((t > KERB && t < p.len - KERB) || (p.waiting && walkOn(p.side)))) {
      p.coord = p.side >= 2 ? p.x : p.z;
      if (!p.node.walkers.length) walkedNodes.push(p.node);
      p.node.walkers.push(p);
    }
  }

  function endConversation(conversation) {
    conversation.a.conversation = null;
    conversation.a.socialTime = clock + 30 + Math.random() * 60;
    conversation.b.conversation = null;
    conversation.b.socialTime = clock + 30 + Math.random() * 60;
    conversation.remaining = 0;
  }

  const meetingCells = new Map();
  const usedMeetingCells = [];
  const meetingCellPool = [];
  const meetingKey = (ix, iz) => ((ix + 16384) << 15) | ((iz + 16384) & 0x7fff);
  let nextMeeting = 0;
  function meet(dt) {
    for (let i = 0; i < peds.length; i++) {
      const p = peds[i];
      const conversation = p.conversation;
      if (!conversation || conversation.a !== p) continue;
      conversation.remaining -= dt;
      if (conversation.remaining <= 0) endConversation(conversation);
    }
    if (clock < nextMeeting) return;
    nextMeeting = clock + 1;
    for (let i = 0; i < usedMeetingCells.length; i++) {
      const list = usedMeetingCells[i];
      list.length = 0;
      meetingCellPool.push(list);
    }
    usedMeetingCells.length = 0;
    meetingCells.clear();
    for (let i = 0; i < peds.length; i++) {
      const p = peds[i];
      if (!p.placed || p.loose || p.puppet || p.node || !p.route?.edge || p.conversation || clock < p.socialTime || p.t < 6 || p.t > p.len - 6) continue;
      const ix = Math.floor(p.x * 0.5), iz = Math.floor(p.z * 0.5);
      let partner = null;
      for (let dx = -1; dx <= 1 && !partner; dx++) {
        for (let dz = -1; dz <= 1 && !partner; dz++) {
          const list = meetingCells.get(meetingKey(ix + dx, iz + dz));
          if (!list) continue;
          for (let k = 0; k < list.length; k++) {
            const q = list[k];
            if (q.conversation || p.route.block !== q.route.block) continue;
            const mdx = p.x - q.x, mdz = p.z - q.z;
            const distSq = mdx * mdx + mdz * mdz;
            if (distSq < 0.5625 || distSq > 4 || Math.random() > 0.15) continue;
            partner = q;
            break;
          }
        }
      }
      if (partner) {
        p.conversation = partner.conversation = { a: p, b: partner, remaining: 6 + Math.random() * 6 };
        p.v = partner.v = 0;
      } else {
        const key = meetingKey(ix, iz);
        let list = meetingCells.get(key);
        if (!list) {
          list = meetingCellPool.pop() || [];
          meetingCells.set(key, list);
          usedMeetingCells.push(list);
        }
        list.push(p);
      }
    }
  }

  // Walking surface around a pedestrian: sidewalks are 0.22 m above the road, and crosswalk tracks start and end
  // with 2 m of sidewalk (the rig steps down and up the curbs)
  const SIDEWALK_Y = 0.22;
  const CROSSWALK_Y = 0.012;
  function pedGround(p, x, z) {
    if (!p.node) return SIDEWALK_Y;
    const t = (x - p.ax) * p.ux + (z - p.az) * p.uz;
    return t > 2 && t < p.len - 2 ? CROSSWALK_Y : SIDEWALK_Y;
  }

  // Visible people (and hidden ones within footstep/turn range) advance their gait; only those the camera may see
  // solve their bone transforms and are drawn, the far ones with the light LOD. Walkers also begin turning towards
  // the next leg of their route over its last metre so the body rounds corners instead of swinging about on the spot.
  function renderPed(p, dt) {
    const draw = !hasView || visible(p.x, p.z, 7);
    const diveTime = clock - p.diveStart;
    const diving = diveTime < PEDESTRIAN_DIVE_DURATION;
    const dx = p.x - focusX, dz = p.z - focusZ;
    const distSq = dx * dx + dz * dz;
    if (!draw && !diving && distSq > 2500) {
      p.rig.placed = false;
      return;
    }
    const partner = p.conversation && (p.conversation.a === p ? p.conversation.b : p.conversation.a);
    const sideStep = p.dodgeTarget - p.dodge;
    let fx = p.ux * p.dir, fz = p.uz * p.dir;
    const ahead = p.dir > 0 ? p.len - p.t : p.t, leg = p.nextRoute?.[p.nextLeg];
    if (leg && ahead < 1 && p.v >= 0.3) {
      const nx = leg.track.ux * leg.dir, nz = leg.track.uz * leg.dir;
      if (fx * nx + fz * nz >= -0.9) {
        const w = 0.5 * (1 - ahead);
        fx += (nx - fx) * w;
        fz += (nz - fz) * w;
      }
    }
    const heading = diving ? p.diveHeading : partner ? Math.atan2(partner.x - p.x, partner.z - p.z)
      : Math.abs(sideStep) > 0.01 ? Math.atan2(p.uz * Math.sign(sideStep), -p.ux * Math.sign(sideStep))
      : Math.atan2(fx, fz);
    p.heading = heading;
    p.rig.update(dt, p.x, p.z, heading, pedGround, p, 0, draw, diving ? diveTime : -1);
    if (!draw) return;
    pedCrowd.add(p.rig, Math.sqrt(distSq));
  }

  /** Sends `p` running from `from`; true when they have only now taken fright. */
  const SCREAM_AGAIN = 20;

  function frighten(p, from) {
    const fresh = clock >= p.panicUntil;
    if (fresh) {
      if (p.conversation) endConversation(p.conversation);
      const dx = p.x - from.x, dz = p.z - from.z;
      const away = 300 / (Math.hypot(dx, dz) || 1);
      p.goalX = p.x + dx * away;
      p.goalZ = p.z + dz * away;
      p.goalTime = clock + 60;
      p.nextRoute = null;
    }
    p.panicUntil = clock + PANIC_SECONDS;
    p.fearX = from.x;
    p.fearZ = from.z;
    return fresh;
  }

  // Who the brawlers are after ({ x, y, z, blocked }), or null, and what they have done since last asked
  let mark = null;
  let dealt = 0;
  let shots = [];

  function brawlAt(target) {
    mark = target;
    const done = { damage: dealt, shots };
    dealt = 0;
    shots = [];
    return done;
  }

  /** Hit or threatened: those who fight go for the player, everybody else runs from `from`. */
  function react(p, from) {
    if (p.nature === 'flee') return frighten(p, from);
    p.brawlUntil = clock + 14;
    return false;
  }

  // Seconds somebody something happened to is kept where they are, for everybody in a session to see the same
  const HELD = 60;
  // The most of them a session's host speaks of
  const REPORTED = 48;
  // What a session and the game hang on the crowd: `forward` takes a hit to the host and says whether it did,
  // `onRam` hears of somebody run over, `blocked` is the city's walls
  const hooks = { forward: null, onRam: null, blocked: null };

  function fell(p, from) {
    if (p.conversation) endConversation(p.conversation);
    const dx = p.x - from.x, dz = p.z - from.z;
    const length = Math.hypot(dx, dz) || 1;
    p.struck = { at: clock, vx: (dx / length) * 0.8, vz: (dz / length) * 0.8 };
    p.rig.fallBack = true;
    p.diveHeading = Math.atan2(-dx, -dz);
    p.brawlUntil = 0;
    p.knockedAt = -1;
    p.v = 0;
  }

  /** `amount` of damage from somebody at `from`; true when it took the last of their health. */
  function hurt(p, amount, from) {
    if (p.struck) return false;
    p.rig.hit(Math.atan2(p.x - from.x, p.z - from.z));
    // The host of a session owns the crowd: it is told, and says how they are
    if (hooks.forward?.(p.index, p.x, p.z, amount, false)) return false;
    p.v = 0;
    p.heldUntil = clock + HELD;
    if (hurtCivilian(p, amount)) {
      fell(p, from);
      return true;
    }
    react(p, from);
    return false;
  }

  const standing = [];
  /** What a round fired from `at` can strike: everybody standing within `reach` metres. */
  function targets(at, reach) {
    standing.length = 0;
    for (const p of peds) {
      if (!p.placed || p.struck || Math.abs(p.x - at.x) > reach || Math.abs(p.z - at.z) > reach) continue;
      // Knocked down they lie low, and are still hit
      p.spheres = bodySpheres(p, p.x, pedGround(p, p.x, p.z) - (p.knockedAt >= 0 ? 0.9 : 0), p.z, p.spheres);
      standing.push(p.spheres);
    }
    return standing;
  }

  /** The player's fist, thrown from `from` along `forward`: returns who it struck and whether that killed them. */
  function punch(from, forward, amount, heavy) {
    const p = meleeTarget(from, forward, peds.filter((q) => q.placed && !q.struck));
    if (!p) return null;
    if (p.conversation) endConversation(p.conversation);
    const dead = hurt(p, amount, from);
    if (heavy && !dead) {
      p.knockedAt = clock;
      p.rig.fallBack = true;
      p.diveHeading = Math.atan2(-forward.x, -forward.z);
    }
    return { x: p.x, z: p.z, person: p, dead };
  }

  // The people near (x, z) as capsules for the shared pass (separation.js), and moved as it says
  const near = [];
  function bodies(x, z, reach) {
    near.length = 0;
    for (const p of peds) {
      if (!p.placed || p.struck || p.knockedAt >= 0 || Math.abs(p.x - x) > reach || Math.abs(p.z - z) > reach) continue;
      near.push(p);
    }
    return near;
  }

  function shove(p, dx, dz) {
    p.x += dx;
    p.z += dz;
    p.off ??= { x: 0, z: 0 };
    p.off.x += dx;
    p.off.z += dz;
  }

  // Knives and pistols in the hands of the ones fighting, made as they are first drawn
  const armory = new THREE.Group();
  const drawn = { knife: [], pistol: [] };
  const used = { knife: 0, pistol: 0 };
  function arm(p) {
    const pool = drawn[p.nature];
    if (!pool) return;
    let model = pool[used[p.nature]++];
    if (!model) {
      if (pool.length >= 8) return;
      model = p.nature === 'pistol' ? createWeaponModel('pistol')
        : new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.04, 0.3).translate(0, 0, 0.12), new THREE.MeshStandardNodeMaterial({ color: 0xc9d2d8, metalness: 0.8, roughness: 0.25 }));
      pool.push(model);
      armory.add(model);
    }
    model.visible = true;
    p.rig.hold(model);
  }

  /** Closing on the player (or keeping a pistol's distance) and attacking, until they are gone or it has gone on long enough. */
  function brawl(p, dt) {
    const nature = NATURES[p.nature];
    const dx = mark ? mark.x - p.x : 0, dz = mark ? mark.z - p.z : 0;
    const distance = Math.hypot(dx, dz);
    if (!mark || !(distance <= nature.give)) {
      p.brawlUntil = 0;
      return;
    }
    if (distance > nature.range) {
      const x = p.x + (dx / distance) * 2.6 * dt, z = p.z + (dz / distance) * 2.6 * dt;
      if (!mark.blocked(x, z)) shove(p, x - p.x, z - p.z);
    } else if (clock >= p.nextBlow) {
      p.nextBlow = clock + nature.every;
      const lands = Math.random() < nature.chance;
      if (lands) dealt += nature.damage;
      if (p.nature === 'pistol') {
        const y = pedGround(p, p.x, p.z) + 1.4, wide = lands ? 0 : 1.2;
        shots.push({ from: { x: p.x, y, z: p.z }, to: { x: mark.x + wide, y: mark.y + 1.2, z: mark.z + wide } });
      }
    }
    const since = clock - (p.nextBlow - nature.every);
    p.rig.punch = p.nature !== 'pistol' && since < MELEE.thrown ? since / MELEE.thrown : -1;
    p.rig.weapon = p.nature === 'pistol' ? 'pistol' : null;
    p.rig.aim = p.nature === 'pistol' ? 1 : 0;
    p.rig.update(dt, p.x, p.z, Math.atan2(dx, dz), pedGround, p, 0, true, -1);
    arm(p);
    pedCrowd.add(p.rig, Math.hypot(p.x - focusX, p.z - focusZ));
  }

  /**
   * A weapon raised or fired at `{ x, z, fx, fz, aiming, shot }`: whoever hears it or is aimed at screams and runs.
   * Returns where the ones who just took fright stand, a few at most, for their voices.
   */
  function alarm(threat) {
    const screams = [];
    for (const p of peds) {
      if (!p.placed || p.struck || p.puppet) continue;
      const dx = p.x - threat.x, dz = p.z - threat.z;
      const distance = Math.hypot(dx, dz);
      const frightened = (threat.shot && distance < HEAR_SHOT)
        || (threat.aiming && distance < SEE_AIM && (distance < TOO_CLOSE || (dx * threat.fx + dz * threat.fz) / distance > AIMED_AT));
      if (!frightened) continue;
      // A gun in their face, some go for whoever holds it
      if (p.nature !== 'flee' && threat.aiming && distance < (p.nature === 'pistol' ? 12 : TOO_CLOSE)) {
        p.brawlUntil = clock + 14;
        continue;
      }
      // A voice only as the fright sets in, and not again from the same person for a while
      if (frighten(p, threat) && screams.length < 3 && clock >= (p.screamAfter ?? 0)) {
        p.screamAfter = clock + SCREAM_AGAIN;
        screams.push({ x: p.x, y: 1.6, z: p.z, female: p.female, seed: p.seed });
      }
    }
    return screams;
  }

  /** The player's vehicle running into somebody: they are thrown and lie where they land. */
  function strike(p, activeMode) {
    if (!player.active || (activeMode !== 'car' && activeMode !== 'cyclist')) return;
    const vehicle = {
      x: player.x, z: player.z, px: rode?.x, pz: rode?.z,
      heading: Math.atan2(player.fx, player.fz), speed: player.vx * player.fx + player.vz * player.fz
    };
    const hit = ramHit(vehicle, p, { halfWidth: player.halfW, halfLength: player.halfL });
    if (!hit) return;
    if (!hooks.forward?.(p.index, p.x, p.z, CIVILIAN_HEALTH, true)) hooks.onRam?.();
    if (p.conversation) endConversation(p.conversation);
    p.heldUntil = clock + HELD;
    p.struck = { at: clock, vx: hit.vx, vz: hit.vz };
    p.health = 0;
    p.rig.fallBack = true;
    p.diveHeading = Math.atan2(-hit.vx, -hit.vz);
    p.v = 0;
  }

  // Where the player's vehicle was a frame ago, so what it went through between two frames is struck too
  let rode = null;

  /** Sliding to rest, then gone: the pool places them again somewhere else. */
  function lie(p, dt) {
    const s = p.struck;
    // A puppet lies until the host clears it
    if (clock - s.at > STRUCK_SECONDS && !p.puppet) {
      p.placed = false;
      p.struck = null;
      restore(p);
      return;
    }
    p.x += s.vx * dt;
    p.z += s.vz * dt;
    const slow = Math.exp(-3 * dt);
    s.vx *= slow;
    s.vz *= slow;
    p.rig.update(dt, p.x, p.z, p.diveHeading, pedGround, p, 0, true, Math.min(clock - s.at, FALL_SECONDS));
    pedCrowd.add(p.rig, Math.hypot(p.x - focusX, p.z - focusZ));
  }

  /** Somebody off their route: running from what frightened them, or standing where they are. */
  function wander(p, dt) {
    let heading = p.heading;
    if (clock < p.panicUntil) {
      heading = Math.atan2(p.x - p.fearX, p.z - p.fearZ);
      const x = p.x + Math.sin(heading) * 4.5 * dt, z = p.z + Math.cos(heading) * 4.5 * dt;
      // A wall turns them along it
      if (hooks.blocked?.(x, z)) {
        p.fearX = p.x - Math.cos(heading);
        p.fearZ = p.z + Math.sin(heading);
      } else {
        p.x = x;
        p.z = z;
      }
    }
    stand(p, dt, heading);
  }

  /** Draws somebody who is not walking a route, facing `heading`. */
  function stand(p, dt, heading) {
    p.heading = heading;
    p.rig.punch = -1;
    p.rig.weapon = null;
    p.rig.aim = 0;
    p.rig.update(dt, p.x, p.z, heading, pedGround, p, 0, true, -1);
    pedCrowd.add(p.rig, Math.hypot(p.x - focusX, p.z - focusZ));
  }

  /** Moves somebody to (x, z), off whatever route they were on. */
  function placeAt(p, x, z) {
    if (p.conversation) endConversation(p.conversation);
    if (!p.placed) restore(p);
    Object.assign(p, { x, z, v: 0, node: null, struck: null, placed: true, loose: true });
    p.rig.placed = false;
  }

  /**
   * The host's copy of somebody another player hit at (x, z), brought there when it stood elsewhere. null when there
   * is nobody to hurt.
   */
  function adopt(index, x, z) {
    const p = peds[index];
    if (!p || (p.placed && p.struck)) return null;
    if (!p.placed || Math.hypot(p.x - x, p.z - z) > 3) placeAt(p, x, z);
    p.heldUntil = clock + HELD;
    return p;
  }

  /** The driver of the car `{ x, z, heading }` gets out, away from `from`, and runs: one of the crowd from far off. */
  function eject(car, from) {
    let p = null, far = -1;
    for (const q of peds) {
      if (q.heldUntil > clock || q.puppet) continue;
      const distance = q.placed ? Math.hypot(q.x - car.x, q.z - car.z) : Infinity;
      if (distance > far) [p, far] = [q, distance];
    }
    if (!p) return null;
    const side = (from.x - car.x) * Math.cos(car.heading) - (from.z - car.z) * Math.sin(car.heading) > 0 ? -1 : 1;
    p.placed = false;
    placeAt(p, car.x + Math.cos(car.heading) * 1.5 * side, car.z - Math.sin(car.heading) * 1.5 * side);
    p.heldUntil = clock + HELD;
    frighten(p, from);
    return p;
  }

  /** What a session's host says about whoever something happened to: [index, x, z, heading, health, flags]. */
  function report() {
    return peds.filter((p) => p.placed && (p.struck || p.loose || p.health < CIVILIAN_HEALTH))
      .sort((a, b) => b.heldUntil - a.heldUntil)
      .slice(0, REPORTED)
      .map((p) => [
        p.index, Math.round(p.x * 10), Math.round(p.z * 10), Math.round((p.struck ? p.diveHeading : p.heading) * 100),
        Math.round(p.health), (p.struck ? 1 : 0) | (p.knockedAt >= 0 ? 2 : 0)
      ]);
  }

  /** Takes the host's report: everybody in it is drawn as it says, and who left it goes back to the pool. */
  function mirror(list) {
    const seen = new Set();
    for (const [index, x10, z10, h100, health, flags] of list) {
      const p = peds[index];
      if (!p) continue;
      seen.add(p);
      const x = x10 / 10, z = z10 / 10, heading = h100 / 100;
      if (!p.placed || (!p.puppet && Math.hypot(p.x - x, p.z - z) > 3)) placeAt(p, x, z);
      p.puppet = { x, z, heading };
      p.health = health;
      if (!(flags & 1)) p.struck = null;
      else if (!p.struck) {
        p.struck = { at: clock, vx: 0, vz: 0 };
        p.diveHeading = heading;
        p.rig.fallBack = true;
      }
      if (!(flags & 2)) p.knockedAt = -1;
      else if (p.knockedAt < 0) {
        p.knockedAt = clock;
        p.diveHeading = heading;
        p.rig.fallBack = true;
      }
    }
    for (const p of peds) {
      if (!p.puppet || seen.has(p)) continue;
      p.placed = false;
      p.struck = null;
      restore(p);
    }
  }

  function update(dt, elapsed, x, z, jump, view, activeMode) {
    clock = elapsed;
    focusX = x;
    focusZ = z;
    hasView = view;
    pedRange = player.active && (activeMode === 'car' || activeMode === 'cyclist') && player.entity.position.y > -1
      ? Math.sqrt(player.vx * player.vx + player.vz * player.vz) * PED_LOOKAHEAD + player.halfL + 6 : 0;

    for (const n of walkedNodes) n.walkers.length = 0;
    walkedNodes.length = 0;
    let pedBudget = jump ? NUM_PEDS : 6;
    const keepRadius = jump ? NEAR_RADIUS : PED_RADIUS;
    const keepRadiusSq = keepRadius * keepRadius;
    for (let scanned = 0; scanned < NUM_PEDS && pedBudget > 0; scanned++) {
      const p = peds[pedCursor];
      pedCursor = (pedCursor + 1) % NUM_PEDS;
      if (p.placed) {
        if (p.puppet || p.heldUntil > clock) continue;
        const dx = p.x - focusX, dz = p.z - focusZ;
        if (dx * dx + dz * dz <= keepRadiusSq) continue;
      }
      pedBudget--;
      spawnPed(p, jump ? 0 : 60, jump ? NEAR_RADIUS : 280, !jump);
    }
    for (let i = 0; i < NUM_PEDS; i++) {
      const p = peds[i];
      if (p.placed && !p.struck && !p.loose) avoidPlayer(p);
    }
    meet(dt);
    gatherCurbs();
    used.knife = used.pistol = 0;
    for (const model of armory.children) model.visible = false;
    pedCrowd.begin();
    for (let i = 0; i < NUM_PEDS; i++) {
      const p = peds[i];
      if (!p.placed) continue;
      if (!p.struck) strike(p, activeMode);
      if (p.struck) {
        lie(p, dt);
        continue;
      }
      if (p.knockedAt >= 0) {
        const pose = knockPose(clock - p.knockedAt);
        if (pose !== null) {
          p.rig.update(dt, p.x, p.z, p.diveHeading, pedGround, p, 0, true, pose);
          pedCrowd.add(p.rig, Math.hypot(p.x - focusX, p.z - focusZ));
          continue;
        }
        p.knockedAt = -1;
      }
      if (p.puppet) {
        const ease = Math.min(1, dt * 10);
        p.x += (p.puppet.x - p.x) * ease;
        p.z += (p.puppet.z - p.z) * ease;
        stand(p, dt, p.puppet.heading);
        continue;
      }
      if (clock < p.brawlUntil) {
        brawl(p, dt);
        continue;
      }
      if (p.loose) {
        wander(p, dt);
        continue;
      }
      p.rig.punch = -1;
      p.rig.weapon = null;
      p.rig.aim = 0;
      walk(p, dt);
      renderPed(p, dt);
    }
    pedCrowd.end();
    rode = player.active ? { x: player.x, z: player.z } : null;
  }

  return Object.assign(hooks, {
    peds, meshes: [...pedCrowd.meshes, armory], update, alarm, brawlAt, targets, hurt, punch, bodies, shove,
    adopt, eject, report, mirror
  });
}

export { createPedestrianSystem };
