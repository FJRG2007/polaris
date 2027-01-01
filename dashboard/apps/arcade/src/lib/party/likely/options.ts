import { bounded, toggle, type RuleOptions } from "../rules/options";

export const LIKELY_MIN = 3;
export const LIKELY_SEATS = 16;
export const LIKELY_OPTIONS: RuleOptions = {
    rounds: bounded(3, 20, 8),
    voteSeconds: bounded(10, 90, 30),
    selfVote: toggle(true)
};
