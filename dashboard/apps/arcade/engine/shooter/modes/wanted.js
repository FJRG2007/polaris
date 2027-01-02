// A game mode is a plugin: when and how many opponents join, and how the player's deeds are judged. This one is the
// open city: a couple of armed crews roam it, and the wanted level brings the police (police.js) on top of them.
import { crewBudget } from '../combat/combat-ai.js';

/** @typedef {{ id: string, spawnInterval: number, budget: (shooter: object) => number }} GameMode */

/** @type {GameMode} */
export const wantedMode = Object.freeze({
  id: 'wanted',
  spawnInterval: 8,
  budget: () => crewBudget(0)
});

/** Nobody comes: a range to practise in. */
export const practiceMode = Object.freeze({ id: 'practice', spawnInterval: 3, budget: () => 0 });
