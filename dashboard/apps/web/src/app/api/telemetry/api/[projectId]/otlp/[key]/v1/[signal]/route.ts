/**
 * Where an OpenTelemetry exporter sends its traces and metrics.
 *
 * An exporter is given one address and adds `/v1/traces` or `/v1/metrics` itself, so the project's public
 * key is part of the path: one variable is the whole setup. Everything else follows the
 * rules of the error endpoint beside it: the key names a project and proves nothing, the
 * same reporters are allowed, everything is bounded, and the answer is always the same.
 *
 * Logs are accepted and dropped: an exporter that sends all three to one
 * address would otherwise retry and log failures for what is not kept here.
 */

import * as core from "@polaris/core";
import { NextResponse } from "next/server";
import * as otlp from "@/lib/telemetry/otlp";
import * as inbound from "@/lib/telemetry/inbound";
import { captureEvent } from "@/lib/telemetry/store";
import { rateLimit } from "@/lib/rate-limit-service";
import { recordSpans } from "@/lib/telemetry/trace-store";
import { readOtlpMetrics } from "@/lib/telemetry/metrics";
import { recordMetrics } from "@/lib/telemetry/metric-store";
import { readIngestBytes } from "@/lib/telemetry/ingest-body";
import { routeName } from "@/lib/telemetry/performance";
import { recordDurations } from "@/lib/telemetry/performance-store";
import { projectForIngest, recordRefusal, secretAccepted } from "@/lib/telemetry/project-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CORS = {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type, content-encoding, x-polaris-key, authorization",
    "access-control-max-age": "86400"
};
const MAX_BYTES = 4 * 1024 * 1024;
const WINDOW_MS = 60_000;
/** Exports a minute: a batching exporter sends one every five seconds per process. */
const LIMIT = 1200;
const ADDRESS_LIMIT = 600;
/** What one export may add to Issues. */
const MOST_ERRORS = 20;

export function OPTIONS(): NextResponse {
    return new NextResponse(null, { status: 204, headers: CORS });
}

/** Success, in the encoding that was sent: an empty message, or an empty object. */
function accepted(request: Request): NextResponse {
    const json = /\bjson\b/i.test(request.headers.get("content-type") ?? "");
    return new NextResponse(json ? "{}" : null, {
        status: 200,
        headers: { ...CORS, "content-type": json ? "application/json" : "application/x-protobuf" }
    });
}

export async function POST(
    request: Request,
    { params }: { params: Promise<{ projectId: string; key: string; signal: string }> }
): Promise<NextResponse> {
    const { projectId, key, signal } = await params;
    const number = Number(projectId);
    if ((signal !== "traces" && signal !== "metrics") || !Number.isSafeInteger(number) || number <= 0 || key.length > 200) return accepted(request);

    const caller = {
        ip:
            request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
            request.headers.get("x-real-ip")?.trim() ||
            null,
        userAgent: request.headers.get("user-agent")
    };
    if (caller.ip && !(await rateLimit(`telemetry:otlp:${caller.ip}`, ADDRESS_LIMIT, WINDOW_MS)).ok) return accepted(request);
    if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES) return accepted(request);

    const project = await projectForIngest(number, key);
    if (!project) return accepted(request);
    const refusal = core.reporterRefusal(project.rules, {
        ...caller,
        secretOk: secretAccepted(
            project,
            core.readIngestSecret({
                header: request.headers.get("x-polaris-key"),
                authorization: request.headers.get("authorization"),
                sentryAuth: null
            })
        )
    });
    if (refusal) {
        await recordRefusal(project.id, { reason: refusal, ...caller });
        return accepted(request);
    }
    if (!(await rateLimit(`telemetry:${signal}:${project.id}`, LIMIT, WINDOW_MS)).ok) return accepted(request);

    const body = await readIngestBytes(request, MAX_BYTES);
    if (signal === "metrics") {
        const points = body && readOtlpMetrics(body, request.headers.get("content-type"));
        if (points) await recordMetrics(project.id, points);
        return accepted(request);
    }
    const read = body && otlp.readOtlpTraces(body, request.headers.get("content-type"));
    if (!read) return accepted(request);

    const now = new Date();
    await recordSpans(project.id, read.spans, now);
    await recordDurations(
        project.id,
        read.spans
            .filter((span) => /(^|\.)server$/.test(span.op))
            .map((span) => ({
                op: "http.server",
                name: routeName(span.name, undefined),
                durationMs: span.durationMs,
                at: new Date(span.startMs + span.durationMs)
            })),
        now
    );

    const counts: Partial<Record<inbound.TallyKind, number>> = {};
    const count = (kind: inbound.TallyKind) => (counts[kind] = (counts[kind] ?? 0) + 1);
    const exceptions = otlp.distinctExceptions(read.exceptions).slice(0, MOST_ERRORS);
    let used = project.monthlyQuota && exceptions.length > 0 ? await inbound.monthUsage(project.id, now) : 0;
    for (const exception of exceptions) {
        const event = core.readEvent(otlp.eventOfException(exception), now);
        if (!event) continue;
        const filtered = project.filters ? inbound.filteredAs(project.filters, event, caller.userAgent) : null;
        if (filtered) count(filtered);
        else if (project.monthlyQuota && used >= project.monthlyQuota) count("quota");
        else {
            await captureEvent(project, event);
            count("accepted");
            used += 1;
        }
    }
    await inbound.tally(project.id, counts, now);
    return accepted(request);
}
