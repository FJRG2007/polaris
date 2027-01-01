// The arena maps as data: walled, small and point symmetric, so neither side has the better half.
// An obstacle is [kind, x, z, width, depth, height]; `pillar` is round (width is its diameter).

// Far from the city, which is hidden while an arena is played
export const ARENA_ORIGIN = Object.freeze({ x: 6000, z: 0 });

const mirror = (half) => half.flatMap(([kind, x, z, w, d, h]) => [[kind, x, z, w, d, h], [kind, -x, -z, w, d, h]]);

// Team 0 starts at the south (+z), team 1 at the north
const LAYOUTS = {
  // An open yard with containers flanking a middle lane
  yard: {
    half: { x: 30, z: 36 }, hillRadius: 6, cars: [[-20, 8, 0.3]],
    obstacles: mirror([
      ['container', -14, 12, 6, 2.6, 2.6], ['container', 14, 14, 2.6, 8, 2.6], ['crate', -4, 18, 2, 2, 1.4],
      ['crate', 7, 7, 2.4, 2.4, 2.4], ['barrier', 0, 10, 7, 0.6, 1.1], ['barrier', -22, 0, 8, 0.6, 1.1]
    ])
  },
  // Long lanes between stacked containers
  docks: {
    half: { x: 26, z: 44 }, hillRadius: 7, cars: [[0, 20, 1.57]],
    obstacles: mirror([
      ['container', -9, 8, 2.6, 18, 2.6], ['container', -9, 30, 2.6, 8, 2.6], ['container', 9, 24, 2.6, 14, 2.6],
      ['crate', -18, 18, 3, 3, 1.4], ['crate', 17, 6, 2, 2, 1.4], ['barrier', 0, 12, 6, 0.6, 1.1]
    ])
  },
  // A square court: pillars round a walled middle
  court: {
    half: { x: 34, z: 34 }, hillRadius: 7, cars: [[-24, 20, 0.8]],
    obstacles: mirror([
      ['wall', -9, 0, 1, 10, 2.2], ['wall', 0, 10, 8, 1, 1.1], ['pillar', -17, 17, 3, 3, 4], ['pillar', 17, 17, 3, 3, 4],
      ['pillar', -6, 22, 2, 2, 4], ['crate', 20, 2, 3, 2, 1.4], ['barrier', 8, 18, 6, 0.6, 1.1]
    ])
  }
};

const WALL_HEIGHT = 5;

/**
 * A map in world coordinates: { id, half, hill, flags, spawns: [team0[], team1[]], obstacles, cars }, its boundary
 * walls among the obstacles.
 */
export function arenaMap(id) {
  const layout = LAYOUTS[id] ?? LAYOUTS.yard;
  const { x: ox, z: oz } = ARENA_ORIGIN;
  const { x: hx, z: hz } = layout.half;
  const walls = [
    ['boundary', 0, -hz - 0.5, hx * 2 + 2, 1, WALL_HEIGHT], ['boundary', 0, hz + 0.5, hx * 2 + 2, 1, WALL_HEIGHT],
    ['boundary', -hx - 0.5, 0, 1, hz * 2, WALL_HEIGHT], ['boundary', hx + 0.5, 0, 1, hz * 2, WALL_HEIGHT]
  ];
  const side = (sign) => [-12, -6, 0, 6, 12].map((x) => ({ x: ox + x, z: oz + sign * (hz - 3) }));
  return {
    id, half: layout.half,
    hill: { x: ox, z: oz, r: layout.hillRadius },
    flags: [{ x: ox, z: oz + hz - 6 }, { x: ox, z: oz - hz + 6 }],
    spawns: [side(1), side(-1)],
    obstacles: [...walls, ...layout.obstacles].map(([kind, x, z, w, d, h]) => ({ kind, x: ox + x, z: oz + z, w, d, h })),
    cars: layout.cars.flatMap(([x, z, heading]) => [
      { mode: 'car', x: ox + x, z: oz + z, heading }, { mode: 'car', x: ox - x, z: oz - z, heading: heading + Math.PI }
    ])
  };
}
