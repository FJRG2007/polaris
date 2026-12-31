/**
 * What a chess match is set up with, declared in the house rules' shape
 * (`rules/options`): the clock, the variant and how well the computer plays.
 */

import { z } from "zod";
import { choice, type HouseRules, type RuleOptions } from "../rules/options";

/** The presets by how much time they leave to think. */
export const CLOCK_CATEGORIES = [
    { id: "bullet", presets: ["1+0"] },
    { id: "blitz", presets: ["3+2", "5+0"] },
    { id: "rapid", presets: ["10+0", "15+10"] },
    { id: "classical", presets: ["30+0"] }
] as const;
export const CHESS_CLOCKS: [string, ...string[]] = [
    "none",
    ...CLOCK_CATEGORIES.flatMap((category): readonly string[] => category.presets)
];

/** A clock of one's own: minutes per player and seconds added per move. */
export const clockMinutesSchema = z.number().int().min(1).max(180);
export const clockIncrementSchema = z.number().int().min(0).max(60);
export const CHESS_VARIANTS = ["standard", "chess960"] as const;
export const CHESS_STRENGTHS = ["medium", "easy", "hard"] as const;
export type ChessStrength = (typeof CHESS_STRENGTHS)[number];

/** A clock written `minutes+seconds`, or null where it is not one. */
export function parseClock(value: unknown): { minutes: number; seconds: number } | null {
    const found = typeof value === "string" ? /^([1-9]\d{0,2})\+(0|[1-9]\d?)$/.exec(value) : null;
    if (!found) return null;
    const minutes = clockMinutesSchema.safeParse(Number(found[1]));
    const seconds = clockIncrementSchema.safeParse(Number(found[2]));
    return minutes.success && seconds.success
        ? { minutes: minutes.data, seconds: seconds.data }
        : null;
}

export function isClock(value: string): boolean {
    return value === "none" || parseClock(value) !== null;
}

export const CHESS_OPTIONS: RuleOptions = {
    clock: { type: "choice", values: CHESS_CLOCKS, default: CHESS_CLOCKS[0], accepts: isClock },
    variant: choice(...CHESS_VARIANTS),
    strength: choice(...CHESS_STRENGTHS)
};

const schema = z
    .object({
        clock: z.string().refine(isClock).default("none"),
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

/** A clock as its time and increment in milliseconds; 0 is no clock. */
export function clockOf(value: unknown): { time: number; increment: number } {
    const clock = parseClock(value);
    return clock
        ? { time: clock.minutes * 60_000, increment: clock.seconds * 1000 }
        : { time: 0, increment: 0 };
}
