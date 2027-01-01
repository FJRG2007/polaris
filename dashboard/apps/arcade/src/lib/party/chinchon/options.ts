/** The house rules of Chinchon. */

import { bounded, choice, toggle, type RuleOptions } from "../rules/options";

export const CHINCHON_OPTIONS: RuleOptions = {
    players: bounded(2, 6, 4),
    limit: choice("100", "50", "150"),
    close: bounded(0, 5, 5),
    chinchonWins: toggle(true),
    jokers: toggle(false),
    eightNine: toggle(false)
};
