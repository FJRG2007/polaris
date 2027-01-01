/** The house rules of the real-time games, declared like every other game's. */

import type { LiveKind } from "./types";
import { parseOptions } from "../party/house-rules";
import { bounded, choice, toggle, type HouseRules, type RuleOptions } from "../party/rules/options";

export const ARENA_OPTIONS: RuleOptions = {
    mode: choice("endless", "rounds"),
    minutes: bounded(1, 15, 5),
    teams: toggle(false),
    bots: bounded(0, 100, 20),
    size: choice("medium", "small", "large"),
    hazards: toggle(true)
};

export const MAZE_OPTIONS: RuleOptions = {
    mode: choice("classic", "coop", "versus"),
    maze: choice("orchard", "lanterns", "marsh"),
    pace: choice("normal", "calm", "brisk"),
    lives: bounded(1, 9, 3),
    bonus: toggle(true),
    /** Computer runners that fill the places nobody takes, outside classic. */
    partners: toggle(true)
};

export const SNAKE_OPTIONS: RuleOptions = {
    walls: choice("walls", "wrap"),
    pace: choice("normal", "calm", "brisk"),
    color: choice("lime", "coral", "sky", "violet", "random"),
    /** A computer ribbon to outlast. */
    rival: toggle(false)
};

const OPTIONS: Record<LiveKind, RuleOptions> = {
    tidepool: ARENA_OPTIONS,
    fireflies: MAZE_OPTIONS,
    snake: SNAKE_OPTIONS
};

export const liveOptions = (kind: LiveKind): RuleOptions => OPTIONS[kind];

export const parseLiveOptions = (kind: LiveKind, input: unknown): HouseRules | null =>
    parseOptions(liveOptions(kind), input);
