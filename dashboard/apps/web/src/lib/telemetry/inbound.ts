/**
 * What a project turns away before storing it, and how much it takes in.
 *
 * The filters are pure. The counting is one row per project, day and reason, so
 * the usage a quota is held against and the reasons events were dropped come
 * from the same place.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import type { CapturedEvent } from "@polaris/core";
import { matchesPattern } from "@/lib/telemetry/grouping-rules";
import { type DropReason } from "@/lib/telemetry/drop-reasons";

export type TallyKind = DropReason | "accepted";

const patterns = z.array(z.string().trim().min(1).max(300)).max(100);

export const filtersSchema = z.object({
    messages: patterns.default([]),
    releases: patterns.default([]),
    browsers: patterns.default([]),
    extensionNoise: z.boolean().default(false)
});

export type InboundFilters = z.infer<typeof filtersSchema>;

export function readFilters(column: string | null | undefined): InboundFilters {
    try {
        const read = filtersSchema.safeParse(JSON.parse(column || "{}"));
        if (read.success) return read.data;
    } catch {
        // An unreadable column filters nothing.
    }
    return filtersSchema.parse({});
}

/** Failures a browser extension raises inside somebody else's page. */
const EXTENSION_FILES = /^(chrome|moz|safari|safari-web|ms-browser)-extension:\/\//i;
const EXTENSION_MESSAGES = [
    "extension context invalidated",
    "could not establish connection. receiving end does not exist",
    "the message port closed before a response was received",
    "resizeobserver loop limit exceeded",
    "resizeobserver loop completed with undelivered notifications"
];

/** `Chrome 141.0` as the report names its browser, else the client's own
 *  user-agent. */
function browserOf(event: CapturedEvent, userAgent: string | null): string {
    const group = event.contexts.find((one) => one.name === "browser");
    const fact = (key: string) => group?.fields.find((entry) => entry.key === key)?.value ?? "";
    const named = `${fact("name")} ${fact("version")}`.trim();
    return named || event.tags.browser || userAgent || "";
}

export function filteredAs(
    filters: InboundFilters,
    event: CapturedEvent,
    userAgent: string | null
): DropReason | null {
    const said = `${event.type}: ${event.value}`;
    if (filters.messages.some((one) => matchesPattern(said, one))) return "message";
    if (event.release && filters.releases.some((one) => matchesPattern(event.release!, one))) return "release";
    if (filters.browsers.length > 0) {
        const browser = browserOf(event, userAgent);
        if (filters.browsers.some((one) => matchesPattern(browser, one))) return "browser";
    }
    if (filters.extensionNoise) {
        const value = event.value.toLowerCase();
        const thrownAt = event.frames[event.frames.length - 1]?.file ?? "";
        if (EXTENSION_FILES.test(thrownAt) || EXTENSION_MESSAGES.some((one) => value.includes(one))) {
            return "extension";
        }
    }
    return null;
}

const dayOf = (at: Date): Date => new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
const monthOf = (at: Date): Date => new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));

/** How long a month's usage is trusted before it is read again. Between reads
 *  this process adds what it accepts, so the ingest reads nothing per event. */
const USAGE_TTL_MS = 30_000;
const usage = new Map<string, { month: number; used: number; readAt: number }>();

export async function monthUsage(projectId: string, now: Date): Promise<number> {
    const month = monthOf(now).getTime();
    const held = usage.get(projectId);
    if (held && held.month === month && now.getTime() - held.readAt < USAGE_TTL_MS) return held.used;
    const sum = await prisma.telemetryTally.aggregate({
        where: { projectId, kind: "accepted", day: { gte: monthOf(now) } },
        _sum: { count: true }
    });
    const used = sum._sum.count ?? 0;
    usage.set(projectId, { month, used, readAt: now.getTime() });
    return used;
}

/** Add one request's counts. Never throws: counting must not lose an event. */
export async function tally(
    projectId: string,
    counts: Partial<Record<TallyKind, number>>,
    now: Date
): Promise<void> {
    const day = dayOf(now);
    const held = usage.get(projectId);
    if (held && counts.accepted) held.used += counts.accepted;
    for (const [kind, count] of Object.entries(counts)) {
        if (!count) continue;
        try {
            await prisma.telemetryTally.upsert({
                where: { projectId_day_kind: { projectId, day, kind } },
                create: { projectId, day, kind, count },
                update: { count: { increment: count } }
            });
        } catch (error) {
            console.error("polaris: could not count telemetry usage:", error);
        }
    }
}

const RATE_FLUSH_MS = 10_000;
const refused = new Map<string, { count: number; flushedAt: number }>();

/** Count a request refused by the rate limit, writing at most once every few
 *  seconds per project: a flood must not become a write per request. */
export async function countRateLimited(projectId: string, now: Date): Promise<void> {
    const held = refused.get(projectId) ?? { count: 0, flushedAt: 0 };
    refused.set(projectId, held);
    held.count += 1;
    if (now.getTime() - held.flushedAt < RATE_FLUSH_MS) return;
    const count = held.count;
    held.count = 0;
    held.flushedAt = now.getTime();
    await tally(projectId, { rate: count }, now);
}

export interface InboundUsage {
    /** Events stored this calendar month. */
    readonly accepted: number;
    /** Events turned away in the last 30 days, by why. */
    readonly dropped: Partial<Record<DropReason, number>>;
}

export async function inboundUsage(projectId: string, now: Date = new Date()): Promise<InboundUsage> {
    const since = new Date(dayOf(now).getTime() - 29 * 24 * 60 * 60 * 1000);
    const [accepted, rows] = await Promise.all([
        prisma.telemetryTally.aggregate({
            where: { projectId, kind: "accepted", day: { gte: monthOf(now) } },
            _sum: { count: true }
        }),
        prisma.telemetryTally.groupBy({
            by: ["kind"],
            where: { projectId, kind: { not: "accepted" }, day: { gte: since } },
            _sum: { count: true }
        })
    ]);
    return {
        accepted: accepted._sum.count ?? 0,
        dropped: Object.fromEntries(rows.map((row) => [row.kind, row._sum.count ?? 0]))
    };
}

/** Counts older than a year, which nothing shows. */
export async function pruneTallies(now: Date): Promise<void> {
    await prisma.telemetryTally.deleteMany({
        where: { day: { lt: new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000) } }
    });
}
