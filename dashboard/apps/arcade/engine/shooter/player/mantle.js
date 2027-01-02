// Climbing onto a ledge: finding one ahead of a jump and the way up it. Pure, over the same solids a body collides with.

export const MANTLE = Object.freeze({
  min: 0.45,      // metres above the feet: anything lower is just jumped
  max: 2.1,       // the highest edge the hands reach
  seconds: 0.6,
  headroom: 1.7   // metres of clear space needed to stand on top
});

const PROBES = [0.6, 0.85, 1.1]; // metres ahead the edge is looked for

/**
 * Where a body at `from` ({ x, y, z }, y at the feet) facing `dir` (flat, unit) would stand after climbing, or null.
 * `solids(x, z)` lists what is solid around there and `over(solid, x, z, radius)` says whether its footprint is there.
 */
export function findLedge(from, dir, solids, over) {
  for (const ahead of PROBES) {
    const x = from.x + dir.x * ahead, z = from.z + dir.z * ahead;
    const around = solids(x, z);
    let top = -Infinity;
    for (const c of around) {
      const rise = c.maxY - from.y;
      if (rise >= MANTLE.min && rise <= MANTLE.max && c.maxY > top && over(c, x, z, 0.05)) top = c.maxY;
    }
    if (top === -Infinity) continue;
    const taken = around.some((c) => !(c.maxY <= top + 0.05) && (c.minY ?? 0) < top + MANTLE.headroom && over(c, x, z, 0.3));
    return taken ? null : { x, y: top, z };
  }
  return null;
}

const smooth = (t) => t * t * (3 - 2 * t);

/** Where a climb from `from` to `to` is `t` (0..1) of the way through: up the face first, then over the edge. */
export function mantleAt(from, to, t) {
  const up = smooth(Math.min(1, Math.max(0, t / 0.65)));
  const over = smooth(Math.min(1, Math.max(0, (t - 0.45) / 0.55)));
  return { x: from.x + (to.x - from.x) * over, y: from.y + (to.y - from.y) * up, z: from.z + (to.z - from.z) * over };
}
