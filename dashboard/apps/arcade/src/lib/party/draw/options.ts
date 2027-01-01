/** The house rules and fixed limits of the drawing game. */

import { choice, toggle, type RuleOptions } from "../rules/options";

export const DRAW_OPTIONS: RuleOptions = {
    rounds: choice("3", "1", "2", "4", "5"),
    seconds: choice("80", "45", "60", "100", "120"),
    choices: choice("3", "2", "4"),
    hints: toggle(true),
    customOnly: toggle(false)
};

export const DRAW_PLAYERS = 12;
export const CHOOSE_MS = 15_000;
export const REVEAL_MS = 6_000;
export const MAX_CUSTOM_WORDS = 100;
