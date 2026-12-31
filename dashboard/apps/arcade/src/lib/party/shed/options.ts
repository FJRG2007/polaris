/** The house rules of Prism Rush. The standard ones are the classic rules. */

import { bounded, choice, toggle, type RuleOptions } from "../rules/options";

export const MAX_SHED_PLAYERS = 10;

export const SHED_OPTIONS: RuleOptions = {
    players: bounded(2, MAX_SHED_PLAYERS, 4),
    cards: bounded(5, 10, 7),
    scoring: choice("match", "round"),
    challenge: toggle(true),
    stackTwo: toggle(false),
    stackFour: toggle(false),
    twoOnFour: toggle(false),
    fourOnTwo: toggle(false),
    jumpIn: toggle(false),
    sevenZero: toggle(false),
    drawUntil: toggle(false),
    forcePlay: toggle(false)
};

/** The points that win a match played over several rounds. */
export const TARGET_POINTS = 500;
