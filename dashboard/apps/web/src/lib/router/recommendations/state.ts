/**
 * What is kept between scans of one device: what was found, what the reader put
 * off, and what somebody was already told. Pure.
 */

import { z } from "zod";
import * as types from "./types";

const itemSchema = z.object({
    id: z.string(),
    code: z.enum(types.RECOMMENDATION_CODES),
    severity: z.enum(types.SEVERITIES),
    names: z.array(z.string()),
    values: z.record(z.string(), z.string()),
    fixable: z.boolean(),
    place: z.enum(types.HOW_TO_PLACES).nullable()
});

const stateSchema = z.object({
    scannedAt: z.number().nullable().default(null),
    checkedUpdateAt: z.number().default(0),
    items: z.array(itemSchema).default([]),
    /** Put off until a time, or for good (null). */
    dismissed: z.record(z.string(), z.number().nullable()).default({}),
    /** Told about, by when it was last found. */
    told: z.record(z.string(), z.number()).default({})
});
export type State = z.infer<typeof stateSchema>;

export const EMPTY_STATE: State = stateSchema.parse({});

/** One gone this long and back again is news again; a flapping one is not. */
export const FORGET_TOLD_MS = 30 * 24 * 60 * 60_000;

export function parseState(raw: string | null): State {
    if (!raw) return EMPTY_STATE;
    try {
        const parsed = stateSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : EMPTY_STATE;
    } catch {
        return EMPTY_STATE;
    }
}

export function hidden(state: State, id: string, now: number): boolean {
    const until = state.dismissed[id];
    return until === null || (until !== undefined && until > now);
}

/** The state after a scan found `items`, and the high ones nobody has been told of. */
export function afterScan(
    state: State,
    items: readonly types.Recommendation[],
    now: number
): { next: State; news: types.Recommendation[] } {
    const told = Object.fromEntries(
        Object.entries(state.told).filter(([, seen]) => now - seen < FORGET_TOLD_MS)
    );
    const dismissed = Object.fromEntries(
        Object.entries(state.dismissed).filter(([, until]) => until === null || until > now)
    );
    const news: types.Recommendation[] = [];
    for (const item of items) {
        if (item.id in told) told[item.id] = now;
        else if (item.severity === "high" && !hidden(state, item.id, now)) {
            told[item.id] = now;
            news.push(item);
        }
    }
    const kept = items.map((one) => ({
        ...one,
        names: [...one.names],
        values: { ...one.values }
    }));
    return { next: { ...state, scannedAt: now, items: kept, dismissed, told }, news };
}
