/**
 * Reading a log as data: the fields structured lines carry, what each field's values
 * are, how much was logged when, and the lines around a match.
 */

import { z } from "zod";
import * as logLines from "./log-lines";

/** What a reader narrowed a log to, as a saved search keeps it. */
export const logSearchSchema = z.object({
    query: z.string().max(200),
    levels: z.array(z.enum(["error", "warn", "info"])).min(1).max(3),
    fields: z.record(z.string().min(1).max(80), z.array(z.string().max(120)).min(1).max(20))
});
export type LogSearch = z.infer<typeof logSearchSchema>;

export const logSearchInputSchema = z.object({
    name: z.string().transform((value) => value.trim().replace(/\s+/g, " ")).pipe(z.string().min(1).max(60)),
    search: logSearchSchema
});

export interface SavedLogSearch {
    readonly id: string;
    readonly name: string;
    readonly search: LogSearch;
}

/** Shown in columns of their own, or different on every line. */
const NOT_FACETS = new Set([
    "level", "lvl", "severity", "log.level", "msg", "message", "time", "timestamp", "ts", "@timestamp"
]);
const MAX_KEYS = 40;
const MAX_VALUE = 120;
const LOGFMT_RE = /(?:^|\s)([A-Za-z_][\w.-]*)=(?:"((?:[^"\\]|\\.)*)"|([^\s"]+))/g;
/** The container's name, put before each line when several are read together. */
const LABEL_RE = /^\[[^\]]+\] /;

/** The named values of a structured line, JSON or `key=value`. Empty for plain text. */
export function logFields(text: string): ReadonlyMap<string, string> {
    const fields = new Map<string, string>();
    const body = text.replace(LABEL_RE, "").trim();
    if (body.startsWith("{")) {
        try {
            collect(JSON.parse(body), "", fields);
        } catch {
            // A line that only looks like JSON has no fields.
        }
        return fields;
    }
    if (!body.includes("=")) return fields;
    for (const [, key, quoted, bare] of body.matchAll(LOGFMT_RE)) {
        if (fields.size >= MAX_KEYS) break;
        add(fields, key!, quoted ?? bare ?? "");
    }
    // One pair is a sentence with an equals sign in it.
    if (fields.size < 2) fields.clear();
    return fields;
}

function collect(value: unknown, prefix: string, fields: Map<string, string>): void {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return;
    for (const [key, item] of Object.entries(value)) {
        if (fields.size >= MAX_KEYS) return;
        if (typeof item === "object") {
            // One level down: `http.status` is worth a filter, a whole request is not.
            if (!prefix) collect(item, `${key}.`, fields);
        } else add(fields, prefix + key, String(item));
    }
}

function add(fields: Map<string, string>, key: string, value: string): void {
    if (key.length <= 80 && value !== "" && value.length <= MAX_VALUE) fields.set(key, value);
}

export interface LogFacet {
    readonly key: string;
    /** Most frequent first. */
    readonly values: readonly { readonly value: string; readonly count: number }[];
}

const MOST_FACETS = 12;
const MOST_VALUES = 8;
/** Past this many different values a field is an identifier, not something to pick from. */
const TOO_MANY_VALUES = 50;

/** The fields worth filtering by. */
export function logFacets(entries: readonly { readonly text: string }[]): LogFacet[] {
    const found = new Map<string, Map<string, number>>();
    for (const entry of entries) {
        for (const [key, value] of logFields(entry.text)) {
            if (NOT_FACETS.has(key.toLowerCase())) continue;
            let counts = found.get(key);
            if (!counts) found.set(key, (counts = new Map()));
            if (counts.size <= TOO_MANY_VALUES || counts.has(value))
                counts.set(value, (counts.get(value) ?? 0) + 1);
        }
    }
    return [...found]
        .map(([key, counts]) => ({
            key,
            different: counts.size,
            lines: [...counts.values()].reduce((sum, count) => sum + count, 0),
            values: [...counts]
                .map(([value, count]) => ({ value, count }))
                .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
                .slice(0, MOST_VALUES)
        }))
        .filter(({ different, lines }) => different > 1 && different <= TOO_MANY_VALUES && (different <= 5 || different < lines))
        .sort((a, b) => b.lines - a.lines || a.key.localeCompare(b.key))
        .slice(0, MOST_FACETS)
        .map(({ key, values }) => ({ key, values }));
}

/** Whether a line has one of the chosen values in every chosen field. */
export function matchesFields(text: string, chosen: LogSearch["fields"]): boolean {
    const wanted = Object.entries(chosen);
    if (wanted.length === 0) return true;
    const fields = logFields(text);
    return wanted.every(([key, values]) => {
        const value = fields.get(key);
        return value !== undefined && values.includes(value);
    });
}

/** `chosen` with one value switched on or off. */
export function toggleField(chosen: LogSearch["fields"], key: string, value: string): LogSearch["fields"] {
    const { [key]: held = [], ...rest } = chosen;
    const values = held.includes(value) ? held.filter((item) => item !== value) : [...held, value];
    return values.length > 0 ? { ...rest, [key]: values } : rest;
}

/** When each entry was logged, in epoch ms. One without a stamp happened with the one
 *  above it; null before the first stamp. */
export function entryTimes(entries: readonly logLines.LogEntry[]): (number | null)[] {
    let last: number | null = null;
    return entries.map((entry) => {
        const at = entry.time ? Date.parse(entry.time) : Number.NaN;
        if (Number.isFinite(at)) last = at;
        return last;
    });
}

export interface LogBar extends Record<logLines.LogBucket, number> {
    readonly from: number;
    /** Exclusive. */
    readonly to: number;
}

/** How much was logged when, in bars of equal length. Empty when nothing is stamped or
 *  everything happened in the same second. */
export function logBars(
    entries: readonly logLines.LogEntry[],
    times: readonly (number | null)[],
    count = 60
): LogBar[] {
    let from = Number.POSITIVE_INFINITY;
    let to = Number.NEGATIVE_INFINITY;
    for (const at of times) {
        if (at === null) continue;
        if (at < from) from = at;
        if (at > to) to = at;
    }
    if (!(to - from >= 1000)) return [];
    const width = (to - from + 1) / count;
    const bars = Array.from({ length: count }, (_, index) => ({
        from: from + index * width,
        to: from + (index + 1) * width,
        error: 0,
        warn: 0,
        info: 0
    }));
    entries.forEach((entry, index) => {
        const at = times[index];
        if (at === null || at === undefined) return;
        const bar = bars[Math.min(count - 1, Math.floor((at - from) / width))];
        if (bar) bar[logLines.bucketOf(entry.level)] += 1;
    });
    return bars;
}

/** The positions to show for these matches with `around` lines on each side, in order. */
export function withSurrounding(matches: readonly number[], around: number, length: number): number[] {
    const shown: number[] = [];
    let next = 0;
    for (const match of matches) {
        for (let at = Math.max(next, match - around); at <= Math.min(length - 1, match + around); at += 1) {
            shown.push(at);
            next = at + 1;
        }
    }
    return shown;
}
