/** The trivia wheel's categories and house rules. */

import { choice, toggle, type HouseRules, type RuleOptions } from "../rules/options";

export const CATEGORIES = [
    "geography",
    "history",
    "science",
    "sports",
    "entertainment",
    "general"
] as const;
export type BuiltInCategory = (typeof CATEGORIES)[number];
/** `custom` is the host's own questions, a slice of the wheel like any other. */
export type Category = BuiltInCategory | "custom";

/** How long the wheel turns before a question can be answered. */
export const SPIN_MS = 2600;
/** Teams are only for a match of at least this many players. */
export const MIN_TEAM_PLAYERS = 3;

export const TRIVIA_OPTIONS: RuleOptions = {
    goal: choice("tokens", "points"),
    play: choice("all", "takeTurns"),
    rounds: { type: "choice", values: ["10", "20", "30", "40"], default: "30" },
    seconds: { type: "choice", values: ["10", "20", "30", "60"], default: "20" },
    difficulty: choice("mixed", "easy", "medium", "hard"),
    teams: choice("off", "2", "3", "4"),
    teamAnswer: choice("first", "majority"),
    speedBonus: toggle(true),
    ...Object.fromEntries(CATEGORIES.map((category) => [category, toggle(true)]))
};

/** How many teams the rules ask for, or 0 for everyone on their own. */
export const teamCount = (rules: HouseRules): number => Number(rules.teams) || 0;

/** The players a match needs before it can start. */
export function playersNeeded(rules: HouseRules): number {
    const teams = teamCount(rules);
    return teams ? Math.max(MIN_TEAM_PLAYERS, teams) : 1;
}
