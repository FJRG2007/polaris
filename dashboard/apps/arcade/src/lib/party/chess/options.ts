/**
 * What a chess match is set up with, declared in the house rules' shape
 * (`rules/options`): the clock, the variant and how well the computer plays.
 */

import { z } from "zod";
import { choice, type HouseRules, type RuleOptions } from "../rules/options";

export const CHESS_CLOCKS = ["none", "1+0", "3+2", "5+0", "10+0", "15+10"] as const;
export const CHESS_VARIANTS = ["standard", "chess960"] as const;
export const CHESS_STRENGTHS = ["medium", "easy", "hard"] as const;
export type ChessStrength = (typeof CHESS_STRENGTHS)[number];

export const CHESS_OPTIONS: RuleOptions = {
    clock: choice(...CHESS_CLOCKS),
    variant: choice(...CHESS_VARIANTS),
    strength: choice(...CHESS_STRENGTHS)
};

const schema = z
    .object({
        clock: z.enum(CHESS_CLOCKS).default("none"),
        variant: z.enum(CHESS_VARIANTS).default("standard"),
        strength: z.enum(CHESS_STRENGTHS).default("medium")
    })
    .strict();

/** The whole set, or null where any of it is not offered. */
export function parseChessRules(input: unknown): HouseRules | null {
    const parsed = schema.safeParse(input ?? {});
    return parsed.success ? parsed.data : null;
}

export const defaultChessRules = (): HouseRules => parseChessRules({})!;

/** A clock preset as its time and increment in milliseconds; 0 is no clock. */
export function clockOf(preset: unknown): { time: number; increment: number } {
    const [minutes, seconds] = typeof preset === "string" ? preset.split("+") : [];
    return seconds === undefined
        ? { time: 0, increment: 0 }
        : { time: Number(minutes) * 60_000, increment: Number(seconds) * 1000 };
}
