/**
 * What a replay chunk may be, the hard caps a recording lives under, what is
 * worked out of the events, and which recordings a cleanup removes.
 *
 * Pure: the same functions run on the server when a chunk arrives and in the
 * browser when a recording is watched, so what the list says (rage clicks, dead
 * clicks) and what the timeline shows come from one place. Nothing here reads a
 * database, a file or the network.
 */

import { z } from "zod";

/** Hard caps. The recorder keeps to the same numbers; the server holds it to them. */
export const REPLAY_CAPS = {
    /** One chunk as it is sent, compressed. */
    chunkBytes: 1024 * 1024,
    /** One chunk once unpacked. A full snapshot of a heavy page is a few megabytes. */
    unpackedBytes: 12 * 1024 * 1024,
    chunkEvents: 20_000,
    /** Across the recording. */
    events: 30_000,
    /** Compressed bytes across the recording. */
    bytes: 12 * 1024 * 1024,
    chunks: 600,
    /** A recording stops this long after it started. */
    durationMs: 30 * 60 * 1000,
    /** And is not taken from a client that is a minute past it. */
    graceMs: 60 * 1000,
    /** Chunks accepted per address per minute: one every five seconds is twelve, over a few tabs. */
    perMinute: 240
} as const;

/** How long a recording is kept unless the site says otherwise, and the most one site keeps. */
export const REPLAY_RETENTION_DAYS = 30;
export const REPLAY_SITE_CAP_MB = 2048;

export const replayQuerySchema = z.object({
    key: z.string().min(1).max(64),
    id: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
    seq: z.coerce.number().int().min(0).max(REPLAY_CAPS.chunks - 1),
    enc: z.enum(["gzip", "raw"]),
    w: z.coerce.number().int().min(0).max(20_000).default(0),
    h: z.coerce.number().int().min(0).max(20_000).default(0),
    mt: z.enum(["0", "1"]).default("0"),
    /** "1" on the first chunk of each page load. */
    p: z.enum(["0", "1"]).default("0"),
    /** The page being recorded, query cut to the campaign parameters. */
    u: z.string().max(300).default("/"),
    /** Where the visit came from, on the first chunk of a recording. */
    r: z.string().max(300).optional()
});
export type ReplayQuery = z.infer<typeof replayQuerySchema>;

/** An rrweb event as far as this module reads it; the rest is left alone and stored whole. */
const eventSchema = z.object({ type: z.number().int().min(0).max(10), timestamp: z.number().min(0), data: z.unknown() }).passthrough();
export const replayEventsSchema = z.array(eventSchema).min(1).max(REPLAY_CAPS.chunkEvents);
export type ReplayEvent = z.infer<typeof eventSchema>;

// --- what is worked out of the events -------------------------------------------------

/** rrweb's own numbers, spelled out once. */
const EVENT = { fullSnapshot: 2, incremental: 3, meta: 4 } as const;
const SOURCE = { mutation: 0, mouseInteraction: 2, scroll: 3, input: 5 } as const;
const CLICK = 2;

/** Three clicks inside a second and this many pixels of the first is somebody who is frustrated. */
const RAGE = { count: 3, windowMs: 1000, radius: 40 } as const;
/** A click that changed nothing within this long is a dead click. */
const REACTION_MS = 1000;

export type MarkerKind = "page" | "click" | "rage" | "dead";

export interface ReplayMarker {
    readonly at: number;
    readonly kind: MarkerKind;
}

export interface ReplaySignals {
    readonly clicks: number;
    readonly rageClicks: number;
    readonly deadClicks: number;
    readonly pages: number;
    readonly markers: readonly ReplayMarker[];
}

interface Click {
    readonly at: number;
    readonly x: number;
    readonly y: number;
}

function clickOf(event: ReplayEvent): Click | null {
    if (event.type !== EVENT.incremental) return null;
    const data = event.data as { source?: number; type?: number; x?: number; y?: number } | null;
    if (!data || data.source !== SOURCE.mouseInteraction || data.type !== CLICK) return null;
    return { at: event.timestamp, x: Number(data.x ?? 0), y: Number(data.y ?? 0) };
}

/** Whether an event is the page answering somebody: something changed, moved, was typed, or loaded. */
function reacts(event: ReplayEvent): boolean {
    if (event.type === EVENT.meta || event.type === EVENT.fullSnapshot) return true;
    if (event.type !== EVENT.incremental) return false;
    const data = event.data as { source?: number; adds?: unknown[]; removes?: unknown[]; texts?: unknown[]; attributes?: unknown[] } | null;
    if (!data) return false;
    if (data.source === SOURCE.scroll || data.source === SOURCE.input) return true;
    if (data.source !== SOURCE.mutation) return false;
    return [data.adds, data.removes, data.texts, data.attributes].some((list) => Array.isArray(list) && list.length > 0);
}

/**
 * The clicks of a recording, its rage clicks (a burst on one spot, counted once per
 * burst) and its dead clicks (a click the page did not answer, outside a burst).
 * The last second of a recording is never judged: nothing after it says whether the
 * page would have reacted.
 */
export function deriveSignals(events: readonly ReplayEvent[]): ReplaySignals {
    const ordered = [...events].sort((a, b) => a.timestamp - b.timestamp);
    const last = ordered[ordered.length - 1]?.timestamp ?? 0;
    const clicks: Click[] = [];
    const markers: ReplayMarker[] = [];
    let pages = 0;
    for (const event of ordered) {
        if (event.type === EVENT.meta) {
            pages += 1;
            markers.push({ at: event.timestamp, kind: "page" });
        }
        const click = clickOf(event);
        if (click) clicks.push(click);
    }

    const inBurst = new Set<number>();
    let rage = 0;
    for (let index = 0; index < clicks.length; index++) {
        if (inBurst.has(index)) continue;
        const first = clicks[index]!;
        const burst = [index];
        for (let next = index + 1; next < clicks.length; next++) {
            const other = clicks[next]!;
            if (other.at - first.at > RAGE.windowMs) break;
            if (Math.hypot(other.x - first.x, other.y - first.y) <= RAGE.radius) burst.push(next);
        }
        if (burst.length >= RAGE.count) {
            rage += 1;
            for (const member of burst) inBurst.add(member);
            markers.push({ at: first.at, kind: "rage" });
        }
    }

    let dead = 0;
    const times = ordered.map((event) => event.timestamp);
    clicks.forEach((click, index) => {
        if (inBurst.has(index)) return;
        if (last - click.at < REACTION_MS) {
            markers.push({ at: click.at, kind: "click" });
            return;
        }
        // The events are ordered, so the first one after the click is found by search.
        let low = 0;
        let high = times.length;
        while (low < high) {
            const middle = (low + high) >> 1;
            if ((times[middle] ?? 0) <= click.at) low = middle + 1;
            else high = middle;
        }
        let answered = false;
        for (let at = low; at < ordered.length && (times[at] ?? 0) - click.at <= REACTION_MS; at++) {
            if (reacts(ordered[at]!)) {
                answered = true;
                break;
            }
        }
        if (answered) markers.push({ at: click.at, kind: "click" });
        else {
            dead += 1;
            markers.push({ at: click.at, kind: "dead" });
        }
    });

    return { clicks: clicks.length, rageClicks: rage, deadClicks: dead, pages, markers: markers.sort((a, b) => a.at - b.at) };
}

// --- keeping and removing ---------------------------------------------------------------

/** Whether a recording is past its site's retention. */
export function replayExpired(startedAt: number, now: number, retentionDays: number): boolean {
    return startedAt < now - retentionDays * 86_400_000;
}

/**
 * The oldest recordings of a site that have to go for it to fit under its cap.
 * `rows` are oldest first; the newest one is never chosen on its own account, so a
 * cap smaller than a single recording does not erase the recording being made.
 */
export function overCapVictims(rows: readonly { readonly id: string; readonly bytes: number }[], capBytes: number): string[] {
    let total = rows.reduce((sum, row) => sum + row.bytes, 0);
    const victims: string[] = [];
    for (const row of rows.slice(0, -1)) {
        if (total <= capBytes) break;
        victims.push(row.id);
        total -= row.bytes;
    }
    return victims;
}

/** Whether a chunk may be added to a recording that is at this state. */
export function chunkRefusal(
    state: { startedAt: number; chunks: number; events: number; bytes: number } | null,
    chunk: { seq: number; bytes: number; events: number },
    now: number
): "chunks" | "events" | "bytes" | "time" | null {
    if (!state) return null;
    if (now - state.startedAt > REPLAY_CAPS.durationMs + REPLAY_CAPS.graceMs) return "time";
    if (state.chunks >= REPLAY_CAPS.chunks || chunk.seq >= REPLAY_CAPS.chunks) return "chunks";
    if (state.events + chunk.events > REPLAY_CAPS.events) return "events";
    if (state.bytes + chunk.bytes > REPLAY_CAPS.bytes) return "bytes";
    return null;
}
