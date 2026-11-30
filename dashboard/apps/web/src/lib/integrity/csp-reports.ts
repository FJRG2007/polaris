/**
 * What the page policy (lib/integrity/csp) reported, kept so Management >
 * Security can say whether it is safe to enforce, and what to fix first.
 *
 * Bounded three ways: one report is reduced to the few fields that say what to
 * fix (no query strings, ids in a path folded to `:id`, no script sample
 * beyond a Trusted Types sink's name); identical reports are one row with a
 * count; and at most `MAX_ROWS` rows, none older than `MAX_AGE_MS`, live in one
 * `Setting` row, written at most once a minute.
 */

import { z } from "zod";
import { getSetting, setSetting } from "@/lib/setting-store";

const SETTING = "integrity.csp.violations";
export const MAX_ROWS = 200;
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const FLUSH_MS = 60 * 1000;

export interface Violation {
    /** The directive that would refuse it, e.g. `script-src-elem`, `require-trusted-types-for`. */
    readonly directive: string;
    /** `inline`, `eval`, `trusted-types-sink`, or the refused address without its query. */
    readonly blocked: string;
    /** The page's path, ids folded to `:id`. */
    readonly page: string;
    /** The script it came from, without a query, with its line when known. */
    readonly source: string;
    /** For Trusted Types: the sink, e.g. `Element innerHTML`. */
    readonly sink: string;
    readonly count: number;
    readonly firstSeen: number;
    readonly lastSeen: number;
}

const rowSchema = z.object({
    directive: z.string().max(64),
    blocked: z.string().max(512),
    page: z.string().max(512),
    source: z.string().max(512),
    sink: z.string().max(64),
    count: z.number().int().min(1),
    firstSeen: z.number().int(),
    lastSeen: z.number().int()
});

/** A segment that names one record rather than a screen. */
const ID_SEGMENT = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,}|[A-Za-z0-9_-]{24,}|\d+)$/i;

/** An address down to its origin and path, ids folded: a query can carry a token. */
export function bareAddress(value: string | undefined, page = false): string {
    if (!value) return "";
    if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) return value.slice(0, 32);
    try {
        const url = new URL(value);
        const path = url.pathname
            .split("/")
            .map((segment) => (ID_SEGMENT.test(segment) ? ":id" : segment))
            .join("/");
        if (url.protocol !== "http:" && url.protocol !== "https:") return (url.protocol + (url.protocol === "about:" ? url.pathname : "")).slice(0, 64);
        return (page ? path : `${url.origin}${path}`).slice(0, 512);
    } catch {
        return value.slice(0, 32);
    }
}

export interface Incoming {
    readonly directive?: string;
    readonly blocked?: string;
    readonly document?: string;
    readonly source?: string;
    readonly line?: number;
    readonly sample?: string;
}

/** One report reduced to what is kept, or null when it says nothing usable. */
export function reduce(report: Incoming, now: number): Violation | null {
    const directive = (report.directive ?? "").trim().split(/\s+/)[0]?.slice(0, 64) ?? "";
    if (!/^[a-z-]+$/.test(directive)) return null;
    const trusted = directive === "require-trusted-types-for";
    const rawBlocked = (report.blocked ?? "").trim();
    const blocked = rawBlocked === "" ? "inline" : /^(inline|eval|wasm-eval|trusted-types-[a-z-]+)$/.test(rawBlocked) ? rawBlocked : bareAddress(rawBlocked);
    const source = report.source ? `${bareAddress(report.source)}${report.line ? `:${report.line}` : ""}`.slice(0, 512) : "";
    // A sample is the first characters of the script or the markup: only a
    // sink's name, which comes before the "|", is kept.
    const sink = trusted && report.sample ? (report.sample.split("|")[0] ?? "").trim().slice(0, 64) : "";
    return { directive, blocked, page: bareAddress(report.document, true), source, sink, count: 1, firstSeen: now, lastSeen: now };
}

const keyOf = (v: Pick<Violation, "directive" | "blocked" | "page" | "source" | "sink">) =>
    `${v.directive}\u0000${v.blocked}\u0000${v.page}\u0000${v.source}\u0000${v.sink}`;

/** Rows newest first, merged, aged out and capped. */
export function merge(rows: readonly Violation[], now: number): Violation[] {
    const byKey = new Map<string, Violation>();
    for (const row of rows) {
        if (now - row.lastSeen > MAX_AGE_MS) continue;
        const key = keyOf(row);
        const seen = byKey.get(key);
        byKey.set(
            key,
            seen
                ? { ...seen, count: seen.count + row.count, firstSeen: Math.min(seen.firstSeen, row.firstSeen), lastSeen: Math.max(seen.lastSeen, row.lastSeen) }
                : row
        );
    }
    return [...byKey.values()].sort((a, b) => b.lastSeen - a.lastSeen).slice(0, MAX_ROWS);
}

function parseStored(value: string | null): Violation[] {
    if (!value) return [];
    try {
        const parsed = z.array(z.unknown()).safeParse(JSON.parse(value));
        if (!parsed.success) return [];
        // Row by row: one row that no longer fits must not take the rest with it.
        return parsed.data.slice(0, MAX_ROWS * 2).flatMap((row) => {
            const valid = rowSchema.safeParse(row);
            return valid.success ? [valid.data] : [];
        });
    } catch {
        return [];
    }
}

let pending: Violation[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;

async function flush(): Promise<void> {
    flushTimer = null;
    const batch = pending;
    pending = [];
    if (batch.length === 0) return;
    try {
        const stored = parseStored(await getSetting(SETTING));
        await setSetting(SETTING, JSON.stringify(merge([...batch, ...stored], Date.now())));
    } catch (error) {
        console.warn(`polaris: csp reports not stored: ${error instanceof Error ? error.message : String(error)}`);
    }
}

/** Keep one reduced report; written with the others of the same minute. */
export function record(violation: Violation): void {
    pending = merge([violation, ...pending], violation.lastSeen);
    if (flushTimer) return;
    flushTimer = setTimeout(() => void flush(), FLUSH_MS);
    flushTimer.unref?.();
}

/** Everything kept, including what has not been written yet. */
export async function violations(): Promise<Violation[]> {
    return merge([...pending, ...parseStored(await getSetting(SETTING))], Date.now());
}
