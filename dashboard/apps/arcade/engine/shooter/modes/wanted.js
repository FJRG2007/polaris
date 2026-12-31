// A game mode is a plugin: when and how many opponents join, and how the player's deeds are judged. This one is the
// wanted level (combat-ai.js): it climbs with what the player does and each star allows more crew at once.
import { crewBudget, stars } from '../combat/combat-ai.js';

/** @typedef {{ id: string, spawnInterval: number, budget: (shooter: object) => number }} GameMode */

/** @type {GameMode} */
export const wantedMode = Object.freeze({
  id: 'wanted',
  spawnInterval: 3,
  budget: (shooter) => crewBudget(stars(shooter.wanted))
});

/** Nobody comes: a range to practise in. */
export const practiceMode = Object.freeze({ id: 'practice', spawnInterval: 3, budget: () => 0 });
