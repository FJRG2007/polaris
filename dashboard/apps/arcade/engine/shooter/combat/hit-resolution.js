// js/hit-resolution.js
// Where a bullet stops: the nearest of the city's colliders (axis-aligned boxes: { minX, maxX, minZ, maxZ, minY?,
// maxY }) and the targets' hit spheres. World first, so nobody is shot through a wall; then the body part hit,
// whose damage ballistics.js decides. Slab test after Kay & Kajiya 1986; ray-sphere in closed form.

import { castVehicles } from '../vehicles/hull.js';

/** Distance along a unit ray to an axis-aligned box, or Infinity. */
function rayBox(ox, oy, oz, dx, dy, dz, box, maxDistance = Infinity) {
  let near = 0;
  let far = maxDistance;
  const axes = [
    [ox, dx, box.minX, box.maxX],
    [oy, dy, box.minY ?? 0, box.maxY ?? Infinity],
    [oz, dz, box.minZ, box.maxZ]
  ];
  for (const [o, d, min, max] of axes) {
    if (Math.abs(d) < 1e-9) {
      if (o < min || o > max) return Infinity;
      continue;
    }
    let t1 = (min - o) / d;
    let t2 = (max - o) / d;
    if (t1 > t2) [t1, t2] = [t2, t1];
    if (t1 > near) near = t1;
    if (t2 < far) far = t2;
    if (near > far) return Infinity;
  }
  return near;
}

/** Distance along a unit ray to a sphere, or Infinity (a ray starting inside counts as a hit at 0). */
function raySphere(ox, oy, oz, dx, dy, dz, cx, cy, cz, radius) {
  const lx = cx - ox, ly = cy - oy, lz = cz - oz;
  const along = lx * dx + ly * dy + lz * dz;
  const d2 = lx * lx + ly * ly + lz * lz - along * along;
  const r2 = radius * radius;
  if (d2 > r2) return Infinity;
  const half = Math.sqrt(r2 - d2);
  const t = along - half;
  if (t >= 0) return t;
  return along + half >= 0 ? 0 : Infinity;
}

/** The nearest world collider along the ray within `maxDistance`: { distance, collider } or null. */
function castWorld(origin, dir, maxDistance, colliders) {
  let best = maxDistance;
  let hit = null;
  for (const c of colliders) {
    const t = rayBox(origin.x, origin.y, origin.z, dir.x, dir.y, dir.z, c, best);
    if (t < best) {
      best = t;
      hit = c;
    }
  }
  return hit ? { distance: best, collider: hit } : null;
}

/**
 * Resolves one bullet. `targets`: [{ id, alive, parts: [{ part, x, y, z, radius }] }].
 * Returns { kind: 'target' | 'world' | 'none', distance, target?, part?, point }.
 */
function resolveShot(origin, dir, maxDistance, colliders, targets, vehicles = []) {
  const wall = castWorld(origin, dir, maxDistance, colliders);
  const car = vehicles.length ? castVehicles(origin, dir, wall ? wall.distance : maxDistance, vehicles) : null;
  const world = car ?? wall;
  let limit = world ? world.distance : maxDistance;
  let best = null;
  for (const target of targets) {
    if (target.alive === false) continue;
    for (const p of target.parts) {
      const t = raySphere(origin.x, origin.y, origin.z, dir.x, dir.y, dir.z, p.x, p.y, p.z, p.radius);
      if (t < limit) {
        limit = t;
        best = { target, part: p.part };
      }
    }
  }
  const point = (t) => ({ x: origin.x + dir.x * t, y: origin.y + dir.y * t, z: origin.z + dir.z * t });
  if (best) {
    return { kind: 'target', distance: limit, target: best.target, part: best.part, point: point(limit) };
  }
  if (car) return { kind: 'world', ...car, point: point(car.distance) };
  if (world) return { kind: 'world', distance: world.distance, collider: world.collider, point: point(world.distance) };
  return { kind: 'none', distance: maxDistance, point: point(maxDistance) };
}

// Metres a falling round is followed in one straight piece
const DROP_STEP = 25;

/**
 * A round that falls: straight for `drop.from` metres, then in straight pieces under gravity as it flies at
 * `drop.speed`. The same answer as resolveShot, `distance` being what it travelled.
 */
function resolveDropping(origin, dir, maxDistance, colliders, targets, vehicles, drop) {
  const heightAt = (d) => origin.y + dir.y * d - (d > drop.from ? 4.9 * ((d - drop.from) / drop.speed) ** 2 : 0);
  let done = Math.min(drop.from, maxDistance);
  let hit = resolveShot(origin, dir, done, colliders, targets, vehicles);
  while (hit.kind === 'none' && done < maxDistance) {
    const next = Math.min(maxDistance, done + DROP_STEP);
    const from = { x: origin.x + dir.x * done, y: heightAt(done), z: origin.z + dir.z * done };
    const x = dir.x * (next - done), y = heightAt(next) - from.y, z = dir.z * (next - done);
    const length = Math.hypot(x, y, z);
    const part = resolveShot(from, { x: x / length, y: y / length, z: z / length }, length, colliders, targets, vehicles);
    hit = { ...part, distance: done + part.distance };
    done = next;
  }
  return hit;
}

/** True when nothing in the city stands between two points. */
function lineOfSight(a, b, colliders) {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  const length = Math.hypot(dx, dy, dz);
  if (length < 1e-6) return true;
  return !castWorld(a, { x: dx / length, y: dy / length, z: dz / length }, length, colliders);
}

export { castWorld, lineOfSight, rayBox, raySphere, resolveDropping, resolveShot };
