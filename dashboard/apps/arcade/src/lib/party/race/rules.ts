/** Every race game's rules, by kind, and the throw that moves them on. */

import { z } from "zod";
import { goose } from "./goose";
import { parchis } from "./parchis";
import { rollDice } from "../rules/dice";
import type { HouseRules, RuleOption } from "../rules/options";
import { RACE_KINDS, type RaceKind, type RaceRules, type RaceState } from "./types";

export const RACES: Readonly<Record<RaceKind, RaceRules>> = { parchis, goose };

export function isRaceKind(kind: string): kind is RaceKind {
    return (RACE_KINDS as readonly string[]).includes(kind);
}

function valueSchema(option: RuleOption): z.ZodTypeAny {
    if (option.type === "boolean") return z.boolean();
    if (option.type === "number") return z.number().int().min(option.min).max(option.max);
    return z.enum(option.values as [string, ...string[]]);
}

/** A game's house rules as sent: nothing it does not offer, and every one left
 *  out is the standard one. Null where any of it is not allowed. */
export function parseRaceRules(kind: RaceKind, input: unknown): HouseRules | null {
    const shape = Object.fromEntries(
        Object.entries(RACES[kind].options).map(([key, option]) => [
            key,
            valueSchema(option).default(option.default)
        ])
    );
    const parsed = z.object(shape).strict().safeParse(input);
    return parsed.success ? (parsed.data as HouseRules) : null;
}

export const raceDefaults = (kind: RaceKind): HouseRules => parseRaceRules(kind, {})!;

export const raceSeats = (rules: HouseRules): number => Number(rules.players);

/** The state after the seat to play throws, or null where it has a move to make. */
export function throwDice(
    kind: RaceKind,
    state: RaceState,
    rules: HouseRules,
    random: () => number
): RaceState | null {
    if (state.step !== "roll" || state.winner !== null) return null;
    const game = RACES[kind];
    return game.roll(state, rollDice(game.diceCount(state, rules), random), rules);
}

/** The state after `move`, or null where it is not allowed. */
export function playRace(
    kind: RaceKind,
    state: RaceState,
    rules: HouseRules,
    move: number
): RaceState | null {
    const game = RACES[kind];
    return game.moves(state, rules).includes(move) ? game.apply(state, move, rules) : null;
}
