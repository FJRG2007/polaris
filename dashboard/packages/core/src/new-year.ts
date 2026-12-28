/**
 * The New Year moment: a countdown through the last ten minutes of 31 December
 * and a greeting through 1 January, both on the reader's own clock.
 *
 * It runs while the New Year season is switched on, whatever its dates were
 * moved to: midnight of 1 January is not a choice. What it looks like is the
 * operator's - colors, the year's lettering and a line of their own - kept as
 * only what differs from the defaults here, so an install that never touched it
 * has nothing stored.
 */

import { z } from "zod";

/** How long before midnight the countdown starts. */
export const NEW_YEAR_COUNTDOWN_MS = 10 * 60_000;
/** How long before midnight it takes over the screen, like the chimes. */
export const NEW_YEAR_CHIMES_MS = 60_000;

export type NewYearMoment =
    | { readonly phase: "countdown"; readonly year: number; readonly remainingMs: number }
    | { readonly phase: "greeting"; readonly year: number };

/** What `now` is to the New Year on its own local calendar, or null. */
export function newYearMoment(now: Date): NewYearMoment | null {
    if (now.getMonth() === 0 && now.getDate() === 1) {
        return { phase: "greeting", year: now.getFullYear() };
    }
    if (now.getMonth() !== 11 || now.getDate() !== 31) return null;
    const year = now.getFullYear() + 1;
    const remainingMs = new Date(year, 0, 1).getTime() - now.getTime();
    return remainingMs <= NEW_YEAR_COUNTDOWN_MS ? { phase: "countdown", year, remainingMs } : null;
}

/** How long until the next countdown starts, for a timer to sleep on. */
export function untilNewYearCountdown(now: Date): number {
    const midnight = new Date(now.getFullYear() + 1, 0, 1).getTime();
    return Math.max(0, midnight - NEW_YEAR_COUNTDOWN_MS - now.getTime());
}

/** The lettering the year is drawn in. */
export const NEW_YEAR_STYLES = ["marquee", "neon", "ribbon"] as const;
export type NewYearStyle = (typeof NEW_YEAR_STYLES)[number];

/** The night the artwork is drawn on, in every theme. */
export const NEW_YEAR_BACKDROP = "#0b1022";
export const NEW_YEAR_MESSAGE_MAX = 140;

export interface NewYearDesign {
    readonly style: NewYearStyle;
    readonly primary: string;
    readonly secondary: string;
    /** The operator's own line under the greeting; `{year}` is the year. Empty
     *  is Polaris's line, in the reader's language. */
    readonly message: string;
}

export const DEFAULT_NEW_YEAR_DESIGN: NewYearDesign = {
    style: "marquee",
    primary: "#ffd166",
    secondary: "#ff7ab6",
    message: ""
};

function luminance(hex: string): number {
    const [r, g, b] = [1, 3, 5].map((at) => {
        const c = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** WCAG's 3:1 for large graphics, against the backdrop. */
export function readableOnNight(hex: string): boolean {
    return (luminance(hex) + 0.05) / (luminance(NEW_YEAR_BACKDROP) + 0.05) >= 3;
}

const HEX = /^#[0-9a-f]{6}$/;

const colorSchema = z
    .string()
    .trim()
    .toLowerCase()
    .regex(HEX, "notAColor")
    .refine((value) => !HEX.test(value) || readableOnNight(value), "tooDark");

export const newYearDesignSchema = z
    .object({
        style: z.enum(NEW_YEAR_STYLES),
        primary: colorSchema,
        secondary: colorSchema,
        message: z.string().trim().max(NEW_YEAR_MESSAGE_MAX, "tooLong")
    })
    .strict();

/** A stored design read back, field by field: one that does not parse is the default. */
export function parseNewYearDesign(raw: string | null | undefined): NewYearDesign {
    let stored: Record<string, unknown> = {};
    try {
        const parsed: unknown = JSON.parse(raw ?? "{}");
        if (parsed && typeof parsed === "object") stored = parsed as Record<string, unknown>;
    } catch {
        // Unreadable: the defaults.
    }
    const design: Record<string, string> = { ...DEFAULT_NEW_YEAR_DESIGN };
    for (const [key, schema] of Object.entries(newYearDesignSchema.shape)) {
        const field = schema.safeParse(stored[key]);
        if (field.success) design[key] = field.data;
    }
    return design as unknown as NewYearDesign;
}

/** What is stored for a design: only what differs from the defaults. */
export function newYearOverride(design: NewYearDesign): Partial<NewYearDesign> {
    return Object.fromEntries(
        Object.entries(design).filter(
            ([key, value]) => value !== DEFAULT_NEW_YEAR_DESIGN[key as keyof NewYearDesign]
        )
    );
}
