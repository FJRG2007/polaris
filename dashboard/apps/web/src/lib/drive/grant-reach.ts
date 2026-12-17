/**
 * What a Drive grant gives over time.
 *
 * An access rule holds one set of actions and one end date, and a person can hold
 * several grants on the same item that end on different days. `scheduleOf` says
 * that as the rule that applies now - every action still given, until the first
 * of them ends - and what is left after it, which the rule carries in its `later`
 * column until its turn comes. Pure: nothing here reads a row.
 */

import { z } from "zod";
import { DRIVE_ACTIONS, type DriveAction } from "@polaris/core";

/** What is allowed and when it stops, null being never. */
export interface Reach {
    readonly actions: DriveAction[];
    readonly expiresAt: Date | null;
}

const storedReaches = z.array(
    z.object({
        actions: z.array(z.enum(DRIVE_ACTIONS)).min(1),
        expiresAt: z
            .string()
            .datetime()
            .transform((value) => new Date(value))
            .nullable()
    })
);

/** `later` as it is stored, or null when nothing is left for later. */
export function encodeLater(reaches: readonly Reach[]): string | null {
    return reaches.length === 0 ? null : JSON.stringify(reaches);
}

/** A stored `later`. Anything unreadable gives nothing. */
export function decodeLater(raw: string | null | undefined): Reach[] {
    if (!raw) return [];
    try {
        const parsed = storedReaches.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : [];
    } catch {
        return [];
    }
}

const endOf = (date: Date | null): number => date?.getTime() ?? Number.POSITIVE_INFINITY;

/**
 * These grants as one rule and what follows it. Each action lasts as long as the
 * longest grant that gives it, so none is lost and none outlives its own grant.
 * Null when every one of them has ended.
 */
export function scheduleOf(
    reaches: readonly Reach[],
    now: Date = new Date()
): { row: Reach; after: Reach[] } | null {
    const ends = new Map<DriveAction, Date | null>();
    for (const { actions, expiresAt } of reaches) {
        if (endOf(expiresAt) <= now.getTime()) continue;
        for (const action of actions) {
            const known = ends.get(action);
            if (known === undefined || endOf(expiresAt) > endOf(known)) ends.set(action, expiresAt);
        }
    }
    const byEnd = new Map<number, Reach>();
    for (const [action, expiresAt] of ends) {
        const group = byEnd.get(endOf(expiresAt)) ?? { actions: [], expiresAt };
        group.actions.push(action);
        byEnd.set(endOf(expiresAt), group);
    }
    const [first, ...after] = [...byEnd].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, one]) => one);
    return first ? { row: { actions: [...ends.keys()], expiresAt: first.expiresAt }, after } : null;
}
