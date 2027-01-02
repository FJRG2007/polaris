// The arena maps as data: walled, small and point symmetric, so neither side has the better half.
// An obstacle is [kind, x, z, width, depth, height]; `pillar` is round (width is its diameter).

// Far from the city, which is hidden while an arena is played
export const ARENA_ORIGIN = Object.freeze({ x: 6000, z: 0 });

const mirror = (half) => half.flatMap(([kind, x, z, w, d, h]) => [[kind, x, z, w, d, h], [kind, -x, -z, w, d, h]]);

// Team 0 starts at the south (+z), team 1 at the north, each behind a strip kept clear. Every map has three ways
// across: two side lanes and a middle.
const LAYOUTS = {
  // A downtown block: a street either side of two rows of buildings, a plaza between
  yard: {
    half: { x: 30, z: 38 }, hillRadius: 6, cars: [[20, 2, 0.3]],
    obstacles: mirror([
      // Screens before each spawn: nobody is seen from the other side's, and the three ways out stay open
      ['wall', 0, 29, 12, 1.2, 2.4], ['wall', -12, 29, 7, 1.2, 2.4], ['wall', 12, 29, 7, 1.2, 2.4],
      ['wall', -10, 18, 4, 16, 4], ['wall', 10, 17, 4, 14, 4], ['barrier', 0, 8, 6, 0.6, 1.1], ['crate', -4, 19, 2, 2, 1.1],
      ['crate', -20, 7, 2.4, 2.4, 1.1], ['crate', -22.4, 7, 2.4, 2.4, 2.2], ['kiosk', 19, 11, 3, 3, 2.8],
      ['barrier', -21, 23, 6, 0.6, 1.1], ['bench', 4, 24, 2.4, 0.7, 0.9], ['deck', 24, 28, 8, 9, 1.1]
    ])
  },
  // The docks: long lanes between containers, with a loading deck on each flank
  docks: {
    half: { x: 26, z: 44 }, hillRadius: 7, cars: [[0, 20, 1.57]],
    obstacles: mirror([
      // Screens before each spawn: nobody is seen from the other side's, and the three ways out stay open
      ['wall', 0, 35, 12, 1.2, 2.4], ['wall', -12, 35, 7, 1.2, 2.4], ['wall', 12, 35, 7, 1.2, 2.4],
      ['container', -9, 8, 2.6, 18, 2.6], ['container', -9, 30, 2.6, 8, 2.6], ['container', 9, 24, 2.6, 14, 2.6],
      ['crate', -18, 18, 3, 3, 1.1], ['crate', -18, 21, 3, 3, 2.2], ['crate', 17, 6, 2, 2, 1.4],
      ['deck', 20, 30, 7, 8, 1.1], ['barrier', 0, 12, 6, 0.6, 1.1]
    ])
  },
  // A subway station: two stopped trains part the platforms from the hall and its columns
  court: {
    half: { x: 34, z: 34 }, hillRadius: 7, cars: [],
    obstacles: mirror([
      // Screens before each spawn: nobody is seen from the other side's, and the three ways out stay open
      ['wall', 0, 25, 12, 1.2, 2.4], ['wall', -12, 25, 7, 1.2, 2.4], ['wall', 12, 25, 7, 1.2, 2.4],
      ['train', -15, 0, 3, 18, 3], ['pillar', -6, 13, 1.4, 1.4, 4], ['pillar', 6, 13, 1.4, 1.4, 4], ['pillar', -6, 22, 1.4, 1.4, 4],
      ['pillar', 16, 20, 1.4, 1.4, 4], ['deck', -27, 9, 8, 12, 0.9], ['kiosk', 22, 10, 4, 3, 2.8],
      ['bench', 0, 9, 3, 0.7, 0.9], ['barrier', 10, 22, 6, 0.6, 1.1], ['crate', 27, 2, 2, 3, 1.4]
    ])
  },
  // Rooftops: stair houses, cooling units and a water tank to fight round, a raised roof on each flank
  roofs: {
    half: { x: 30, z: 32 }, hillRadius: 6, cars: [],
    obstacles: mirror([
      // Screens before each spawn: nobody is seen from the other side's, and the three ways out stay open
      ['wall', 0, 23, 12, 1.2, 2.4], ['wall', -12, 23, 7, 1.2, 2.4], ['wall', 12, 23, 7, 1.2, 2.4],
      ['wall', -10, 12, 5, 5, 3], ['wall', 13, 5, 3, 10, 2.4], ['unit', 0, 9, 4, 2, 1.3], ['deck', -23, 5, 8, 10, 1],
      ['crate', -18, 5, 2, 2, 0.5], ['unit', 5, 18, 3, 3, 1.4], ['pillar', 20, 18, 3.4, 3.4, 3.5], ['unit', -18, 21, 5, 2, 1.3]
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
