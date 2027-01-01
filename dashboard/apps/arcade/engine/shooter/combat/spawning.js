// Where a hostile may appear: never near the player, never where they would watch it happen. Pure.

export const SPAWN_RULES = Object.freeze({
  minDistance: 70,      // metres; further than anybody sees (combat-ai.js)
  maxDistance: 130,
  openDistance: 110,    // with no cover to be had, only this far out and behind the player
  viewHalfAngle: 65,    // degrees either side of where the camera looks
  attempts: 24
});

/**
 * @param {object} options
 * @param {{ x: number, z: number }} options.player
 * @param {{ x: number, z: number }} [options.forward]  where the camera looks, on the ground
 * @param {(x: number, z: number) => boolean} options.blocked   inside a building
 * @param {(x: number, z: number) => boolean} options.visible   a clear line from the player's eyes
 * @param {(x: number, z: number) => boolean} [options.inside]  within the match's arena
 * @returns {{ x: number, z: number } | null} null when nowhere will do yet: try again later
 */
export function findSpawnPoint({ player, forward = { x: 0, z: 1 }, blocked, visible, inside = () => true, random = Math.random, rules = SPAWN_RULES }) {
  const length = Math.hypot(forward.x, forward.z) || 1;
  const cone = Math.cos((rules.viewHalfAngle * Math.PI) / 180);
  let open = null;
  for (let attempt = 0; attempt < rules.attempts; attempt++) {
    const angle = random() * Math.PI * 2;
    const distance = rules.minDistance + random() * (rules.maxDistance - rules.minDistance);
    const x = player.x + Math.sin(angle) * distance;
    const z = player.z + Math.cos(angle) * distance;
    if (!inside(x, z) || blocked(x, z)) continue;
    if (!visible(x, z)) return { x, z };
    const ahead = (Math.sin(angle) * forward.x + Math.cos(angle) * forward.z) / length > cone;
    if (!ahead && distance >= rules.openDistance) open ??= { x, z };
  }
  return open;
}
