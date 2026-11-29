/**
 * The hash chain over a venue's audit trail. Each event carries its place in
 * the chain (`seq`), the hash of the event before it and its own hash, which
 * covers every field of the event plus that previous hash. Editing an event,
 * deleting one or cutting the tail no longer adds up, and `verifyChain` says
 * where. This is the same idea Spain's Verifactu asks of invoicing software
 * (each record chained to the previous one by a SHA-256 hash, RD 1007/2023
 * and Orden HAC/1177/2024): the record cannot be altered without it showing.
 *
 * Steps taken offline are chained when they reach the server, in arrival
 * order; their own time travels in the payload (`offlineAt`).
 *
 * Pure (node:crypto only), server-only.
 */

import { createHash } from "node:crypto";

/** The hash a venue's first event points back to. */
export const GENESIS = "0".repeat(64);

/** What the hash covers: everything stored about the event except its row id. */
export interface ChainFields {
    readonly venueId: string;
    readonly seq: number;
    readonly kind: string;
    readonly orderId: string | null;
    readonly shiftId: string | null;
    readonly subjectId: string | null;
    readonly actorId: string | null;
    readonly actorName: string;
    readonly actorKind: string;
    readonly payload: unknown;
    readonly at: Date;
}

/**
 * JSON with its keys sorted at every level and nothing undefined, so the same
 * event hashes the same after a round trip through the database's jsonb.
 */
export function canonical(value: unknown): string {
    if (value === null || value === undefined) return "null";
    if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : canonical(v))).join(",")}]`;
    if (value instanceof Date) return JSON.stringify(value.toISOString());
    if (typeof value === "object") {
        const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
    }
    if (typeof value === "number" && !Number.isFinite(value)) return "null";
    return JSON.stringify(value);
}

export function eventHash(prevHash: string, event: ChainFields): string {
    // Named one by one: a stored row also carries its id and its own hash, which the hash never covers.
    const { venueId, seq, kind, orderId, shiftId, subjectId, actorId, actorName, actorKind, payload } = event;
    const body = canonical({ venueId, seq, kind, orderId, shiftId, subjectId, actorId, actorName, actorKind, payload, at: event.at.toISOString(), prevHash });
    return createHash("sha256").update(body, "utf8").digest("hex");
}

export interface StoredEvent extends ChainFields {
    readonly prevHash: string | null;
    readonly hash: string | null;
}

export type ChainBreak =
    /** The event's fields no longer give its hash: it was edited. */
    | { readonly reason: "edited"; readonly seq: number }
    /** The event points back to a hash that is not the one before it: one was removed or replaced. */
    | { readonly reason: "relinked"; readonly seq: number }
    /** A number is missing between two events: one was deleted. */
    | { readonly reason: "missing"; readonly seq: number }
    /** The chain stops before its head: the newest events were removed. */
    | { readonly reason: "cut"; readonly seq: number };

export interface ChainCursor {
    /** The last seq checked (0 before the first). */
    readonly seq: number;
    /** That event's hash (GENESIS before the first). */
    readonly hash: string;
}

export const START: ChainCursor = { seq: 0, hash: GENESIS };

/**
 * Checks one page of events, in seq order, carrying on from `cursor`. Answers
 * where it stopped, or the first break. Pages chain: pass the returned cursor
 * to the next page.
 */
export function verifyPage(events: readonly StoredEvent[], cursor: ChainCursor): { readonly cursor: ChainCursor; readonly broken: ChainBreak | null } {
    let at = cursor;
    for (const event of events) {
        if (event.seq !== at.seq + 1) return { cursor: at, broken: { reason: "missing", seq: at.seq + 1 } };
        if (event.prevHash !== at.hash) return { cursor: at, broken: { reason: "relinked", seq: event.seq } };
        if (event.hash !== eventHash(event.prevHash, event)) return { cursor: at, broken: { reason: "edited", seq: event.seq } };
        at = { seq: event.seq, hash: event.hash };
    }
    return { cursor: at, broken: null };
}

/** After the last page: the chain must end exactly at its stored head. */
export function verifyHead(cursor: ChainCursor, head: { readonly seq: number; readonly head: string } | null): ChainBreak | null {
    if (!head) return cursor.seq === 0 ? null : { reason: "cut", seq: cursor.seq };
    if (cursor.seq < head.seq) return { reason: "cut", seq: cursor.seq + 1 };
    if (cursor.seq > head.seq || cursor.hash !== head.head) return { reason: "relinked", seq: cursor.seq };
    return null;
}
