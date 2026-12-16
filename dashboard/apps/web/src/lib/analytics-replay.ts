/**
 * Session replay: taking a recording in, keeping it, handing it back, and letting it go.
 *
 * A recording is a run of gzip chunks of rrweb events. The chunks live in the same
 * storage uploads go to (the NAS when there is one, otherwise the disk next to
 * Polaris's data), written as a stream; the database holds one row per recording
 * for the list and its filters, and one per chunk saying where the file went. A
 * chunk is checked before anything is stored: schema, size, the recording's caps,
 * and that the site really has replay switched on.
 *
 * Nothing in a chunk is trusted for who or when: the country, browser and device
 * come from the request that carried it, the time is the server's.
 */

import { prisma } from "@polaris/db";
import { dailySalt } from "@/lib/analytics-service";
import { countryForIp } from "@/lib/analytics-geoip";
import { removeStoredFiles } from "@/lib/chat/attachments";
import { parseTrackerOptions, type TrackerOptions } from "@/lib/analytics-tracker-options";
import { parseVisitAgent, parseVisitSource, resolveCountry, visitSessionId } from "@polaris/core";
import { driverForTarget, LOCAL_TARGET, resolveStorageTarget, streamFile } from "@/lib/storage-target";
import {
    chunkRefusal,
    deriveSignals,
    overCapVictims,
    REPLAY_CAPS,
    replayExpired,
    type ReplayQuery
} from "./analytics-replay-model";
import { unpackChunk } from "./analytics-replay-unpack";

/** The setting an administrator may point recordings at, like the other kinds of upload. Unset: the automatic rule. */
export const REPLAY_TARGET_KEY = "analytics.replay.storage.target";
const LOCAL_FOLDER = "analytics";
const ROOT = "polaris/analytics/replays";

const folderOf = (siteId: string, id: string) => `${ROOT}/${siteId}/${id}`;

export type ReplayOutcome = "stored" | "ignored" | "refused";

export interface ReplayRequest {
    readonly site: { readonly id: string };
    readonly options: TrackerOptions;
    readonly query: ReplayQuery;
    readonly body: Uint8Array;
    readonly ip: string;
    readonly userAgent: string | null;
    readonly countryHeader: string | null;
    readonly now: number;
}

/** Take one chunk in. Never throws for a bad chunk: it is `ignored` or `refused`, and the route answers the same either way. */
export async function ingestReplayChunk(input: ReplayRequest): Promise<ReplayOutcome> {
    const { site, options, query, now } = input;
    if (!options.replay) return "ignored";
    if (parseVisitAgent(input.userAgent).device === "bot") return "ignored";

    const unpacked = unpackChunk(input.body, query.enc);
    if ("error" in unpacked) return "refused";
    const { events, gzipped } = unpacked;

    const held = await prisma.analyticsReplay.findUnique({
        where: { id: query.id },
        select: { siteId: true, startedAt: true, chunks: true, events: true, bytes: true }
    });
    // A recording id belongs to one site; another site's key cannot add to it.
    if (held && held.siteId !== site.id) return "refused";

    if (held) {
        const duplicate = await prisma.analyticsReplayChunk.findUnique({
            where: { replayId_seq: { replayId: query.id, seq: query.seq } },
            select: { seq: true }
        });
        if (duplicate) return "ignored";
    } else if (await siteFull(site.id, options)) return "refused";

    const refusal = chunkRefusal(
        held ? { startedAt: held.startedAt.getTime(), chunks: held.chunks, events: held.events, bytes: held.bytes } : null,
        { seq: query.seq, bytes: gzipped.length, events: events.length },
        now
    );
    if (refusal) return "refused";

    const signals = deriveSignals(events);
    const path = `${folderOf(site.id, query.id)}/${query.seq}.gz`;
    const placed = await streamFile({
        target: await resolveStorageTarget(REPLAY_TARGET_KEY),
        localFolder: LOCAL_FOLDER,
        folder: folderOf(site.id, query.id),
        path,
        body: new Blob([new Uint8Array(gzipped)]).stream() as ReadableStream<Uint8Array>,
        mime: "application/gzip",
        declared: gzipped.length,
        what: "session recording"
    });

    const stamps = events.map((event) => event.timestamp);
    const span = Math.max(...stamps) - Math.min(...stamps);
    const base = {
        chunks: 1,
        events: events.length,
        bytes: gzipped.length,
        clicks: signals.clicks,
        rageClicks: signals.rageClicks,
        deadClicks: signals.deadClicks
    };
    const link = await sessionLink(site.id, input);
    try {
        await prisma.$transaction([
            prisma.analyticsReplay.upsert({
                where: { id: query.id },
                create: {
                    id: query.id,
                    siteId: site.id,
                    sessionId: link.sessionId,
                    // The first chunk is of the last seconds, so the recording began that long ago.
                    startedAt: new Date(now - Math.min(Math.max(span, 0), 60_000)),
                    lastAt: new Date(now),
                    durationMs: Math.min(Math.max(span, 0), 60_000),
                    ...base,
                    pages: Math.max(signals.pages, 1),
                    entryPath: query.u.slice(0, 300),
                    width: query.w,
                    height: query.h,
                    maskText: query.mt === "1",
                    ...(await describeVisit(input)),
                    linked: link.linked,
                    customEvents: link.customEvents
                },
                update: {
                    lastAt: new Date(now),
                    chunks: { increment: base.chunks },
                    events: { increment: base.events },
                    bytes: { increment: base.bytes },
                    clicks: { increment: base.clicks },
                    rageClicks: { increment: base.rageClicks },
                    deadClicks: { increment: base.deadClicks },
                    pages: { increment: query.p === "1" ? 1 : 0 },
                    customEvents: link.customEvents
                }
            }),
            prisma.analyticsReplayChunk.create({
                data: {
                    replayId: query.id,
                    seq: query.seq,
                    connectionId: placed.targetId === LOCAL_TARGET ? null : placed.targetId,
                    path,
                    bytes: gzipped.length,
                    events: events.length
                }
            })
        ]);
        // The duration is the server's clock from the first chunk, not the client's.
        await prisma.$executeRaw`UPDATE "AnalyticsReplay" SET "durationMs" = GREATEST(0, LEAST(${REPLAY_CAPS.durationMs}, (EXTRACT(EPOCH FROM ("lastAt" - "startedAt")) * 1000)::int)) WHERE "id" = ${query.id}::uuid`;
    } catch (error) {
        // The file is there and its row is not: take the file away rather than keep what nothing can list.
        await removeStoredFiles([{ connectionId: placed.targetId === LOCAL_TARGET ? null : placed.targetId, path }], LOCAL_FOLDER).catch(() => undefined);
        throw error;
    }
    return "stored";
}

/** The columns a list filters on, from the request that carried the first chunk. */
async function describeVisit(input: ReplayRequest) {
    const { query } = input;
    const agent = parseVisitAgent(input.userAgent);
    const search = query.u.includes("?") ? query.u.slice(query.u.indexOf("?") + 1) : null;
    const source = parseVisitSource(query.r ?? null, search, null);
    return {
        country: resolveCountry(input.countryHeader, null) ?? countryForIp(input.ip),
        browser: agent.browser,
        os: agent.os,
        device: agent.device,
        referrerKind: source.kind,
        referrerSource: source.source
    };
}

/** Which analytics session this recording is, and how many custom events it has had. */
async function sessionLink(siteId: string, input: ReplayRequest): Promise<{ sessionId: string; linked: boolean; customEvents: number }> {
    const sessionId = await visitSessionId({
        salt: await dailySalt(input.now),
        siteId,
        ip: input.ip,
        userAgent: input.userAgent ?? ""
    });
    const known = await prisma.analyticsSession.findUnique({ where: { id: sessionId }, select: { id: true } });
    if (!known) return { sessionId, linked: false, customEvents: 0 };
    const customEvents = await prisma.analyticsEvent.count({ where: { siteId, sessionId, kind: "event" } });
    return { sessionId, linked: true, customEvents };
}

async function siteFull(siteId: string, options: TrackerOptions): Promise<boolean> {
    const held = await prisma.analyticsReplay.aggregate({ where: { siteId }, _sum: { bytes: true } });
    return (held._sum.bytes ?? 0) >= options.replayCapMb * 1024 * 1024;
}

// --- reading ---------------------------------------------------------------------------

export interface ReplayFilter {
    readonly since: Date;
    readonly country?: string;
    readonly device?: string;
    readonly referrer?: string;
    readonly hasEvent?: boolean;
    readonly rage?: boolean;
    readonly dead?: boolean;
}

export interface ReplayRow {
    readonly id: string;
    readonly sessionId: string;
    readonly startedAt: string;
    readonly durationMs: number;
    readonly pages: number;
    readonly clicks: number;
    readonly rageClicks: number;
    readonly deadClicks: number;
    readonly customEvents: number;
    readonly entryPath: string;
    readonly country: string | null;
    readonly browser: string | null;
    readonly os: string | null;
    readonly device: string | null;
    readonly referrer: string | null;
    readonly bytes: number;
    readonly width: number;
    readonly height: number;
}

const PAGE_SIZE = 25;

/** Recordings newest first, a page at a time, filtered in the database. */
export async function listReplays(siteId: string, filter: ReplayFilter, after: string | null): Promise<{ rows: ReplayRow[]; next: string | null }> {
    const cursor = decodeCursor(after);
    const rows = await prisma.analyticsReplay.findMany({
        where: {
            siteId,
            startedAt: { gte: filter.since },
            ...(filter.country ? { country: filter.country } : {}),
            ...(filter.device ? { device: filter.device } : {}),
            ...(filter.referrer ? { referrerSource: filter.referrer } : {}),
            ...(filter.hasEvent ? { customEvents: { gt: 0 } } : {}),
            ...(filter.rage ? { rageClicks: { gt: 0 } } : {}),
            ...(filter.dead ? { deadClicks: { gt: 0 } } : {}),
            ...(cursor ? { OR: [{ startedAt: { lt: cursor.at } }, { startedAt: cursor.at, id: { lt: cursor.id } }] } : {})
        },
        orderBy: [{ startedAt: "desc" }, { id: "desc" }],
        take: PAGE_SIZE + 1
    });
    const page = rows.slice(0, PAGE_SIZE);
    const last = page[page.length - 1];
    return {
        rows: page.map((row) => ({
            id: row.id,
            sessionId: row.sessionId,
            startedAt: row.startedAt.toISOString(),
            durationMs: row.durationMs,
            pages: row.pages,
            clicks: row.clicks,
            rageClicks: row.rageClicks,
            deadClicks: row.deadClicks,
            customEvents: row.customEvents,
            entryPath: row.entryPath,
            country: row.country,
            browser: row.browser,
            os: row.os,
            device: row.device,
            referrer: row.referrerSource ?? row.referrerKind,
            bytes: row.bytes,
            width: row.width,
            height: row.height
        })),
        next: rows.length > PAGE_SIZE && last ? Buffer.from(JSON.stringify([last.startedAt.getTime(), last.id])).toString("base64url") : null
    };
}

function decodeCursor(value: string | null): { at: Date; id: string } | null {
    if (!value) return null;
    try {
        const [at, id] = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as [number, string];
        return typeof at === "number" && typeof id === "string" ? { at: new Date(at), id } : null;
    } catch {
        return null;
    }
}

/** The chunks of one recording, in order, or null when the site has no such recording. */
export async function replayChunks(siteId: string, id: string): Promise<{ seq: number; events: number; bytes: number }[] | null> {
    const replay = await prisma.analyticsReplay.findFirst({
        where: { id, siteId },
        select: { chunkFiles: { orderBy: { seq: "asc" }, select: { seq: true, events: true, bytes: true } } }
    });
    return replay ? replay.chunkFiles : null;
}

/** One chunk as a stream of its gzip bytes, closed storage and all when it ends. Null when it is gone. */
export async function openReplayChunk(siteId: string, id: string, seq: number): Promise<{ stream: ReadableStream<Uint8Array>; bytes: number } | null> {
    const chunk = await prisma.analyticsReplayChunk.findFirst({
        where: { replayId: id, seq, replay: { siteId } },
        select: { connectionId: true, path: true, bytes: true }
    });
    if (!chunk) return null;
    const driver = await driverForTarget(chunk.connectionId ?? LOCAL_TARGET, LOCAL_FOLDER).catch(() => null);
    if (!driver) return null;
    try {
        const source = await driver.readStream(chunk.path);
        const reader = source.getReader();
        const stream = new ReadableStream<Uint8Array>({
            async pull(controller) {
                try {
                    const { done, value } = await reader.read();
                    if (done) {
                        controller.close();
                        await driver.dispose().catch(() => undefined);
                    } else controller.enqueue(value);
                } catch (error) {
                    controller.error(error);
                    await driver.dispose().catch(() => undefined);
                }
            },
            async cancel() {
                await reader.cancel().catch(() => undefined);
                await driver.dispose().catch(() => undefined);
            }
        });
        return { stream, bytes: chunk.bytes };
    } catch {
        await driver.dispose().catch(() => undefined);
        return null;
    }
}

// --- letting go ------------------------------------------------------------------------

/** Remove recordings: their files first, then their rows. Bounded by the caller. */
export async function removeReplays(ids: readonly string[]): Promise<number> {
    if (ids.length === 0) return 0;
    const chunks = await prisma.analyticsReplayChunk.findMany({
        where: { replayId: { in: [...ids] } },
        select: { connectionId: true, path: true }
    });
    await removeStoredFiles(chunks, LOCAL_FOLDER);
    const { count } = await prisma.analyticsReplay.deleteMany({ where: { id: { in: [...ids] } } });
    return count;
}

/** One recording, for somebody who may edit the site. */
export async function deleteReplay(siteId: string, id: string): Promise<boolean> {
    const found = await prisma.analyticsReplay.findFirst({ where: { id, siteId }, select: { id: true } });
    if (!found) return false;
    await removeReplays([id]);
    return true;
}

/** Every recording of a site, files included. Called before the site itself is removed, because its rows go by cascade and the files would not. */
export async function discardSiteReplays(siteIds: readonly string[]): Promise<void> {
    for (const siteId of siteIds) {
        for (;;) {
            const batch = await prisma.analyticsReplay.findMany({ where: { siteId }, select: { id: true }, take: 200 });
            if (batch.length === 0) break;
            await removeReplays(batch.map((row) => row.id));
        }
    }
}

/** How many a pass removes at most, so a first run against a long backlog does not hold the process. */
const PASS_LIMIT = 500;

/**
 * The retention pass: recordings past their site's retention go, and so do the oldest
 * of a site that is over its cap. Sites with no recordings cost nothing.
 */
export async function pruneReplays(now = Date.now()): Promise<number> {
    const sites = await prisma.analyticsReplay.groupBy({ by: ["siteId"], _sum: { bytes: true } });
    let removed = 0;
    for (const entry of sites) {
        if (removed >= PASS_LIMIT) break;
        const site = await prisma.analyticsSite.findUnique({ where: { id: entry.siteId }, select: { trackerOptions: true } });
        const options = parseTrackerOptions(site?.trackerOptions);
        const expired = await prisma.analyticsReplay.findMany({
            where: { siteId: entry.siteId, startedAt: { lt: new Date(now - options.replayRetentionDays * 86_400_000) } },
            select: { id: true, startedAt: true },
            orderBy: { startedAt: "asc" },
            take: PASS_LIMIT - removed
        });
        removed += await removeReplays(expired.filter((row) => replayExpired(row.startedAt.getTime(), now, options.replayRetentionDays)).map((row) => row.id));

        const capBytes = options.replayCapMb * 1024 * 1024;
        if ((entry._sum.bytes ?? 0) > capBytes) {
            const oldest = await prisma.analyticsReplay.findMany({
                where: { siteId: entry.siteId },
                orderBy: { startedAt: "asc" },
                select: { id: true, bytes: true },
                take: PASS_LIMIT
            });
            const total = (await prisma.analyticsReplay.aggregate({ where: { siteId: entry.siteId }, _sum: { bytes: true } }))._sum.bytes ?? 0;
            // The slice is the oldest; the rest of the site's bytes are counted as one block that stays.
            const rest = total - oldest.reduce((sum, row) => sum + row.bytes, 0);
            const victims = overCapVictims(rest > 0 ? [...oldest, { id: "", bytes: rest }] : oldest, capBytes).filter((id) => id !== "");
            removed += await removeReplays(victims);
        }
    }
    return removed;
}
