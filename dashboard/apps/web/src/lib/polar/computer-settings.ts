/**
 * How one person wants Polar to use their computer, kept with their Polar
 * preferences. Client-safe; anything unreadable is the default.
 */

import { z } from "zod";

export const COMPUTER_INSTRUCTIONS_MAX = 2_000;
export const POINTER_SPEEDS = ["instant", "smooth", "slow"] as const;

const fields = {
    instructions: z.string().trim().max(COMPUTER_INSTRUCTIONS_MAX),
    pointer: z.enum(POINTER_SPEEDS),
    /** The floating bar keeps its chat from one task to the next. */
    remember: z.boolean(),
    /** When a task ends, the window that was in front comes back. */
    restoreFocus: z.boolean(),
    /** The model and thinking the floating bar starts on; null is the chat's usual. */
    model: z
        .object({
            provider: z.string().min(1).max(64),
            model: z.string().min(1).max(200),
            payer: z.unknown().optional(),
            intelligence: z.string().max(20).optional()
        })
        .nullable()
};

export type ComputerSettings = z.infer<z.ZodObject<typeof fields>>;

export const DEFAULT_COMPUTER_SETTINGS: ComputerSettings = {
    instructions: "",
    pointer: "smooth",
    remember: true,
    restoreFocus: true,
    model: null
};

/** A change: only what is named. */
export const computerSettingsPatchSchema = z.object(fields).partial().strict();

export function readComputerSettings(raw: unknown): ComputerSettings {
    const stored = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const read = <K extends keyof ComputerSettings>(key: K): ComputerSettings[K] => {
        const parsed = fields[key].safeParse(stored[key]);
        return parsed.success ? (parsed.data as ComputerSettings[K]) : DEFAULT_COMPUTER_SETTINGS[key];
    };
    return {
        instructions: read("instructions"),
        pointer: read("pointer"),
        remember: read("remember"),
        restoreFocus: read("restoreFocus"),
        model: read("model")
    };
}
