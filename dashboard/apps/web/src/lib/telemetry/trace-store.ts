/**
 * Traces as they are kept: a row per trace to list and sort, and the spans of each
 * report beside it. A trace arrives in pieces, from several services at once, so its row
 * is only ever added to.
 */

import { z } from "zod";
import { Prisma, prisma } from "@polaris/db";
import { TraceSampler, summarize, type TraceSpan } from "./traces";

/** Spans kept of one trace. Past this it is a loop, not something to read. */
export const TRACE_SPAN_CAP = 5000;
/** Traces kept of one project: the newest. */
const TRACES_KEPT = 50_000;
/** Spans a project keeps in a minute before it starts keeping a share of its traces. */
const sampler = new TraceSampler(5000);
export const TRACE_PAGE = 50;

/** An instant as its UTC wall clock: a Date in a raw statement is written in the
 *  database's own time zone, which is not always UTC. */
const utc = (ms: number): string => new Date(ms).toISOString().slice(0, -1);

/** Keep these spans. Never throws: a report's answer does not depend on it. */
export async function recordSpans(projectId: string, spans: readonly TraceSpan[], now: Date = new Date()): Promise<void> {
    for (const trace of summarize(sampler.take(projectId, spans, now.getTime()))) {
        // A clock a year out would sort above everything that comes after it.
        const drift = Math.abs(now.getTime() - trace.startMs);
        if (drift > 2 * 86_400_000) continue;
        try {
            const [row] = await prisma.$queryRaw<{ id: string; spanCount: number }[]>`
                INSERT INTO "TelemetryTrace"
                    ("id", "projectId", "traceId", "name", "service", "rooted", "environment", "release",
                     "startedAt", "endedAt", "durationMs", "spanCount", "errorCount")
                VALUES (gen_random_uuid(), ${projectId}::uuid, ${trace.traceId}, ${trace.name}, ${trace.service},
                        ${trace.rooted}, ${trace.environment}, ${trace.release},
                        ${utc(trace.startMs)}::text::timestamp, ${utc(trace.endMs)}::text::timestamp, ${trace.endMs - trace.startMs},
                        ${trace.spans.length}, ${trace.errors})
                ON CONFLICT ("projectId", "traceId") DO UPDATE SET
                    "name" = CASE WHEN EXCLUDED."rooted" AND NOT "TelemetryTrace"."rooted" THEN EXCLUDED."name" ELSE "TelemetryTrace"."name" END,
                    "service" = CASE WHEN EXCLUDED."rooted" AND NOT "TelemetryTrace"."rooted" THEN EXCLUDED."service" ELSE "TelemetryTrace"."service" END,
                    "rooted" = "TelemetryTrace"."rooted" OR EXCLUDED."rooted",
                    "environment" = COALESCE("TelemetryTrace"."environment", EXCLUDED."environment"),
                    "release" = COALESCE("TelemetryTrace"."release", EXCLUDED."release"),
                    "startedAt" = LEAST("TelemetryTrace"."startedAt", EXCLUDED."startedAt"),
                    "endedAt" = GREATEST("TelemetryTrace"."endedAt", EXCLUDED."endedAt"),
                    "durationMs" = GREATEST(
                        "TelemetryTrace"."durationMs",
                        EXCLUDED."durationMs",
                        EXTRACT(EPOCH FROM GREATEST("TelemetryTrace"."endedAt", EXCLUDED."endedAt")
                            - LEAST("TelemetryTrace"."startedAt", EXCLUDED."startedAt")) * 1000
                    ),
                    "spanCount" = "TelemetryTrace"."spanCount" + EXCLUDED."spanCount",
                    "errorCount" = "TelemetryTrace"."errorCount" + EXCLUDED."errorCount"
                RETURNING "id", "spanCount"`;
            if (!row || row.spanCount - trace.spans.length >= TRACE_SPAN_CAP) continue;
            await prisma.telemetryTracePart.create({
                data: {
                    traceId: row.id,
                    spans: trace.spans.map(({ traceId: _, ...span }) => span) as unknown as Prisma.InputJsonValue
                }
            });
        } catch (error) {
            console.error("polaris: could not store a trace:", error);
        }
    }
}

export const tracesPageSchema = z.object({
    projectId: z.string().uuid(),
    cursor: z.string().uuid().nullable().default(null),
    query: z.string().trim().max(200).default(""),
    failed: z.boolean().default(false),
    sort: z.enum(["recent", "slowest"]).default("recent")
});
export const traceRefSchema = z.object({
    projectId: z.string().uuid(),
    traceId: z.string().trim().toLowerCase().regex(/^[0-9a-f]{32}$/)
});

const ROW = {
    id: true,
    traceId: true,
    name: true,
    service: true,
    environment: true,
    release: true,
    startedAt: true,
    durationMs: true,
    spanCount: true,
    errorCount: true
} as const;
type StoredRow = Prisma.TelemetryTraceGetPayload<{ select: typeof ROW }>;
export type TraceListRow = Omit<StoredRow, "startedAt"> & { readonly startedAt: string };
const sent = <T extends StoredRow>(row: T) => ({ ...row, startedAt: row.startedAt.toISOString() });

export async function listTraces(
    input: z.infer<typeof tracesPageSchema>
): Promise<{ items: TraceListRow[]; next: string | null }> {
    const rows = await prisma.telemetryTrace.findMany({
        where: {
            projectId: input.projectId,
            ...(input.failed ? { errorCount: { gt: 0 } } : {}),
            ...(input.query
                ? {
                      OR: [
                          { name: { contains: input.query, mode: "insensitive" } },
                          { service: { contains: input.query, mode: "insensitive" } },
                          { traceId: input.query.toLowerCase() }
                      ]
                  }
                : {})
        },
        orderBy: input.sort === "slowest" ? [{ durationMs: "desc" }, { id: "desc" }] : [{ startedAt: "desc" }, { id: "desc" }],
        take: TRACE_PAGE + 1,
        ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
        select: ROW
    });
    const items = rows.slice(0, TRACE_PAGE).map(sent);
    return { items, next: rows.length > TRACE_PAGE ? (items.at(-1)?.id ?? null) : null };
}

export interface TraceDetail extends TraceListRow {
    readonly spans: readonly TraceSpan[];
    /** The errors reported from inside it. */
    readonly events: readonly { readonly id: string; readonly message: string }[];
}

export async function readTrace(projectId: string, traceId: string): Promise<TraceDetail | null> {
    const trace = await prisma.telemetryTrace.findUnique({
        where: { projectId_traceId: { projectId, traceId } },
        select: { ...ROW, parts: { select: { spans: true }, orderBy: { id: "asc" }, take: 1000 } }
    });
    if (!trace) return null;
    const { parts, ...row } = trace;
    // Bounded by the time the trace was alive, which is what the index is on.
    const events = await prisma.telemetryEvent.findMany({
        where: {
            projectId,
            at: { gte: new Date(row.startedAt.getTime() - 60_000), lte: new Date(row.startedAt.getTime() + row.durationMs + 600_000) },
            detail: { contains: traceId }
        },
        orderBy: { at: "asc" },
        take: 20,
        select: { id: true, message: true }
    });
    const spans = parts.flatMap((part) => part.spans as unknown as Omit<TraceSpan, "traceId">[]);
    return { ...sent(row), events, spans: spans.slice(0, TRACE_SPAN_CAP).map((span) => ({ ...span, traceId })) };
}

/** Traces go with the project's events, and the oldest past what one project may hold. */
export async function pruneTraces(projectId: string, before: Date): Promise<void> {
    await prisma.telemetryTrace.deleteMany({ where: { projectId, startedAt: { lt: before } } });
    const last = await prisma.telemetryTrace.findFirst({
        where: { projectId },
        orderBy: { startedAt: "desc" },
        skip: TRACES_KEPT,
        select: { startedAt: true }
    });
    if (last) await prisma.telemetryTrace.deleteMany({ where: { projectId, startedAt: { lte: last.startedAt } } });
}
