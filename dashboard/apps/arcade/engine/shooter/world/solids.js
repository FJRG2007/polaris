// The colliders of the things standing about (rocks, benches, posts, statues), in the shape buildingContact and the
// collider grid read: world bounds plus the turned box or the outline that is really solid.

const ROUND_SIDES = 12;

/** A box `w` x `d` centered at (x, z), turned `rot` radians about the vertical. `thin` ones do not pull the camera in. */
export function boxSolid({ x, z, w, d, minY = 0, maxY, rot = 0, thin = false }) {
  const cs = Math.cos(rot), sn = Math.sin(rot), hx = w / 2, hz = d / 2;
  const ex = Math.abs(cs) * hx + Math.abs(sn) * hz, ez = Math.abs(sn) * hx + Math.abs(cs) * hz;
  return { minX: x - ex, maxX: x + ex, minZ: z - ez, maxZ: z + ez, minY, maxY, obb: { cx: x, cz: z, hx, hz, cs, sn }, ...(thin && { thin }) };
}

/** A round or oval thing with radii `rx` and `rz`, as a many-sided outline. */
export function roundSolid({ x, z, rx, rz = rx, minY = 0, maxY, rot = 0, thin = false }) {
  const cs = Math.cos(rot), sn = Math.sin(rot);
  const outer = Array.from({ length: ROUND_SIDES }, (_, i) => {
    const a = (i / ROUND_SIDES) * Math.PI * 2;
    const u = Math.cos(a) * rx, v = Math.sin(a) * rz;
    return { x: x + u * cs + v * sn, z: z - u * sn + v * cs };
  });
  const xs = outer.map((p) => p.x), zs = outer.map((p) => p.z);
  return {
    minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs), minY, maxY,
    polygon: { outer, holes: [] }, ...(thin && { thin })
  };
}

/**
 * Fences, walls, railings and parapets from their runs on the ground, [[x1, z1, x2, z2], ...], `minY` to `maxY`, as
 * thin solids. Their bounds are indexed like any other, so a long run costs only the cells it crosses.
 */
export function wallSolids(segments, minY, maxY, thickness = 0.2) {
  return segments.flatMap(([x1, z1, x2, z2]) => {
    const length = Math.hypot(x2 - x1, z2 - z1);
    if (length < 0.4) return [];
    return [boxSolid({
      x: (x1 + x2) / 2, z: (z1 + z2) / 2, w: length, d: thickness, minY, maxY, rot: Math.atan2(z1 - z2, x2 - x1), thin: true
    })];
  });
}

/** Whether (x, z) is within `margin` of a turned box's footprint. */
export function withinBox({ obb }, x, z, margin = 0) {
  const dx = x - obb.cx, dz = z - obb.cz;
  return Math.abs(dx * obb.cs - dz * obb.sn) <= obb.hx + margin && Math.abs(dx * obb.sn + dz * obb.cs) <= obb.hz + margin;
}
