/** What the watch apps and the server say to each other. Pure: no database. */

import { z } from "zod";

export const WRIST_STATES = ["waiting", "working", "done", "failed"] as const;
export type WristState = (typeof WRIST_STATES)[number];

/** The most agents one watch screen lists. */
export const WRIST_LIST = 20;
export const WRIST_TEXT_MAX = 2000;
/** What is shown of an agent's answer or question. */
export const WRIST_SHOWN = 1200;

/** A watch has three things to say about a session: it wants you, it is busy, it is over. */
export function wristState(state: string, turnFailed: boolean, asking: boolean): WristState {
    if (state === "failed") return "failed";
    if (state === "stopped") return "done";
    if (asking || state === "waiting") return "waiting";
    if (turnFailed) return "failed";
    // "idle" is at its prompt: the turn is finished and the next word is the person's.
    return state === "idle" ? "done" : "working";
}

/** Waiting ones first, then the ones still working, each newest first. */
export function wristOrder<T extends { state: WristState; at: string }>(rows: readonly T[]): T[] {
    const rank: Record<WristState, number> = { waiting: 0, working: 1, failed: 2, done: 3 };
    return [...rows].sort((a, b) => rank[a.state] - rank[b.state] || b.at.localeCompare(a.at));
}

export function clipped(text: string, max = WRIST_SHOWN): string {
    const trimmed = text.trim();
    return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

const said = z.string().trim().min(1).max(WRIST_TEXT_MAX);

export const replyBody = z.object({ text: said }).strict();
export const decisionBody = z
    .object({
        requestId: z.string().uuid(),
        choice: z.enum(["allow", "deny"]),
        /** The option picked, for a question. */
        option: z.string().trim().min(1).max(200).optional()
    })
    .strict();
export const startBody = z.object({ project: z.string().uuid().nullable(), text: said }).strict();
export const talkBody = z
    .object({
        turns: z
            .array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(20_000) }).strict())
            .min(1)
            .max(20)
            .refine((turns) => turns.at(-1)?.role === "user" && Boolean(turns.at(-1)?.text.trim()))
    })
    .strict();
export const pairBody = z
    .object({
        deviceName: z.string().trim().min(1).max(60),
        clientVersion: z.string().trim().max(40).regex(/^[0-9A-Za-z.+-]+$/).optional()
    })
    .strict();
