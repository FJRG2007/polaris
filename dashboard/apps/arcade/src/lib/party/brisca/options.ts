/** The house rules of Brisca. The standard ones are a single deal between two. */

import { choice, toggle, type RuleOptions } from "../rules/options";

export const BRISCA_OPTIONS: RuleOptions = {
    players: choice("2", "4"),
    deals: choice("one", "three"),
    exchange: toggle(false),
    songs: toggle(false)
};
