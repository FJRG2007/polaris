/**
 * The edge's own log as a list to look through: the newest requests first, narrowed
 * by what somebody typed, a page at a time.
 *
 * Pure. The read around it is `waf-analytics-service`, over the same bounded tail as
 * every other reader of the log.
 */

import type { HttpLogEntry } from "@polaris/deploy";

/** How a list can be narrowed by what was answered. `slow` is over a second. */
export const REQUEST_OUTCOMES = ["all", "2xx", "3xx", "4xx", "5xx", "refused", "slow"] as const;
export type RequestOutcome = (typeof REQUEST_OUTCOMES)[number];

export const REQUEST_METHODS = [
    "all",
    "GET",
    "POST",
    "PUT",
    "PATCH",
    "DELETE",
    "HEAD",
    "OPTIONS"
] as const;
export type RequestMethod = (typeof REQUEST_METHODS)[number];

export const SLOW_MS = 1000;
export const REQUESTS_PER_PAGE = 50;

export interface RequestFilter {
    /** Every word has to appear somewhere in the request. */
    readonly text: string;
    readonly method: RequestMethod;
    readonly outcome: RequestOutcome;
    /** Epoch ms; earlier requests are left out. */
    readonly from: number;
}

export interface LoggedRequest {
    readonly time: string;
    readonly ip: string;
    readonly country: string | null;
    readonly method: string;
    readonly host: string | null;
    readonly path: string;
    readonly status: number;
    readonly bytes: number | null;
    readonly durationMs: number | null;
    readonly referer: string | null;
    readonly userAgent: string | null;
}

export interface RequestPage {
    readonly requests: readonly LoggedRequest[];
    /** Where the next page starts; null at the end. */
    readonly next: string | null;
}

function answered(entry: HttpLogEntry, outcome: RequestOutcome): boolean {
    switch (outcome) {
        case "all":
            return true;
        case "refused":
            return entry.status === 403 || entry.status === 429;
        case "slow":
            return entry.durationMs !== null && entry.durationMs > SLOW_MS;
        default:
            return Math.floor(entry.status / 100) === Number(outcome[0]);
    }
}

/**
 * One page. The log keeps growing while it is read, so a page is found by the moment
 * the last one ended at and how many of that same moment it had shown, never by a
 * position in the file.
 */
export function pageRequests(
    entries: readonly HttpLogEntry[],
    filter: RequestFilter,
    cursor: string | null,
    countryOf: (ip: string) => string | null,
    limit = REQUESTS_PER_PAGE
): RequestPage {
    const words = filter.text.toLowerCase().split(/\s+/).filter(Boolean);
    const [at, shown] = readCursor(cursor);
    const matching = entries.filter((entry): entry is HttpLogEntry & { time: string } => {
        if (!entry.time || (at !== null && entry.time > at)) return false;
        if (filter.method !== "all" && entry.method !== filter.method) return false;
        if (!answered(entry, filter.outcome) || !(Date.parse(entry.time) >= filter.from)) return false;
        if (words.length === 0) return true;
        const text =
            `${entry.host ?? ""}${entry.path} ${entry.ip} ${entry.status} ${entry.userAgent ?? ""} ${entry.referer ?? ""}`.toLowerCase();
        return words.every((word) => text.includes(word));
    });
    matching.sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0));
    const rest = matching.slice(shown);
    const page = rest.slice(0, limit);
    const last = page.at(-1)?.time;
    const more = rest.length > page.length && last !== undefined;
    return {
        requests: page.map((entry) => ({
            time: entry.time,
            ip: entry.ip,
            country: countryOf(entry.ip),
            method: entry.method,
            host: entry.host,
            path: entry.path,
            status: entry.status,
            bytes: entry.bytes,
            durationMs: entry.durationMs,
            referer: entry.referer,
            userAgent: entry.userAgent
        })),
        next: more
            ? `${last}|${page.filter((entry) => entry.time === last).length + (last === at ? shown : 0)}`
            : null
    };
}

function readCursor(cursor: string | null): [string | null, number] {
    const match = /^(\d{4}-[\dT:.+Z-]{1,40})\|(\d{1,7})$/.exec(cursor ?? "");
    return match ? [match[1]!, Number(match[2])] : [null, 0];
}
