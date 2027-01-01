/**
 * Where a crashing program reports to.
 *
 * The second endpoint in Polaris that anonymous outside traffic writes to, and
 * it is written to the same rules as the first one (`/api/analytics/collect`):
 * everything is bounded, the key names a project and proves nothing, and the
 * answer is the same whatever happened - a client that gets an error back
 * retries, and a retry storm from an application in a crash loop is how an
 * ingest takes the rest of the dashboard down with it.
 *
 * The path is the shape a Sentry client builds from a DSN, which is why it reads
 * oddly: given `https://<key>@<host>/api/telemetry/<n>`, every SDK posts to
 * `<host>/api/telemetry/api/<n>/envelope/`. That is the whole reason to speak
 * this protocol at all - the client already exists in every language, and
 * nothing about the application changes except one string.
 *
 * `envelope` is what current clients send and `store` is what older ones do.
 * Both end in the same place.
 *
 * Because the key proves nothing - it ships inside the browser bundle of every
 * web application that reports - a project also says who may report into it:
 * from which addresses, with which clients, and optionally carrying a key of its
 * own. Those rules are `reporterRefusal` in @polaris/core, and what they turn
 * away is counted on the project, because a project refusing everything and a
 * project nobody is reporting to look identical from the screen otherwise.
 */

import * as attachments from "@/lib/telemetry/attachments";
import { readSessions, recordSessions, type SessionBatch } from "@/lib/telemetry/sessions";
import * as inbound from "@/lib/telemetry/inbound";
import * as core from "@polaris/core";
import { NextResponse } from "next/server";
import { rateLimit } from "@/lib/rate-limit-service";
import { captureEvent } from "@/lib/telemetry/store";
import * as perf from "@/lib/telemetry/performance";
import { recordInteraction, recordTransaction } from "@/lib/telemetry/performance-store";
import { recordSpans } from "@/lib/telemetry/trace-store";
import { spansOfTransaction } from "@/lib/telemetry/traces";
import { readIngestBytes } from "@/lib/telemetry/ingest-body";
import { projectForIngest, recordRefusal, secretAccepted } from "@/lib/telemetry/project-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Reported from a browser, so the request is cross-origin by definition and the
 * preflight has to pass. Open, for the reason the analytics collector's is: this
 * endpoint reads nothing and returns nothing that is not already the caller's.
 *
 * `x-polaris-key` and `authorization` are named so a browser client that has been
 * given a key of its own can actually send it: a header the preflight does not
 * name is a header the browser drops.
 */
const CORS = {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers":
        "content-type, x-sentry-auth, x-requested-with, x-polaris-key, authorization",
    "access-control-max-age": "86400"
};

/** What one report may weigh. A stack with its source context and forty
 *  breadcrumbs is tens of kilobytes; past this is not an event. */
const MAX_ITEM_BYTES = 1_000_000;
/** And a whole request, which may carry attachments beside its event. */
const MAX_BYTES = 10 * 1024 * 1024;

/** Per project, per minute. High enough for a service under real load, low
 *  enough that one crash loop cannot fill the table. */
const LIMIT = 600;
const WINDOW_MS = 60_000;

/** What one request may have stored, sessions and attachments aside: clients send one
 *  event each, and the limit above counts requests. */
const MOST_STORED = 20;

/** Session reports per project, per minute. */
const SESSION_LIMIT = 3000;
const SESSION_ITEMS = new Set(["session", "sessions", "client_report"]);

/** And per address, before the project is looked up at all. The project limit is
 *  the one that protects the table; this one stops a single sender spending
 *  another project's budget, and stops an unidentified caller making the database
 *  work by asking. */
const ADDRESS_LIMIT = 300;

export function OPTIONS(): NextResponse {
    return new NextResponse(null, { status: 204, headers: CORS });
}

/**
 * The one answer.
 *
 * Accepted, refused, rate limited, unreadable and addressed to a project that
 * does not exist all look identical from outside - so this endpoint cannot be
 * used to find out which projects or which keys exist, nor which rule turned a
 * report away - and a client never has a reason to retry.
 */
function accepted(eventId?: string | null): NextResponse {
    return NextResponse.json({ id: eventId ?? "" }, { status: 200, headers: CORS });
}

/** Who is asking, as far as the edge can say. The same pair of headers the
 *  analytics collector reads, and the same nothing when neither is set. */
function callerOf(request: Request): { ip: string | null; userAgent: string | null } {
    const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
    return {
        ip: forwarded || request.headers.get("x-real-ip")?.trim() || null,
        userAgent: request.headers.get("user-agent")
    };
}

export async function POST(
    request: Request,
    { params }: { params: Promise<{ projectId: string; kind: string }> }
): Promise<NextResponse> {
    const { projectId, kind } = await params;
    if (kind !== "envelope" && kind !== "store") return accepted();

    const number = Number.parseInt(projectId, 10);
    if (!Number.isSafeInteger(number) || number <= 0) return accepted();

    const caller = callerOf(request);
    if (caller.ip) {
        const perAddress = await rateLimit(`telemetry:from:${caller.ip}`, ADDRESS_LIMIT, WINDOW_MS);
        if (!perAddress.ok) return accepted();
    }

    const length = Number.parseInt(request.headers.get("content-length") ?? "0", 10);
    if (Number.isFinite(length) && length > MAX_BYTES) return accepted();

    // Decoded: SDKs gzip (Python always, Node past 32 KiB), and a compressed report
    // read as text is a report silently lost.
    const body = await readIngestBytes(request, MAX_BYTES);
    if (!body) return accepted();

    const url = new URL(request.url);
    // An envelope names its own DSN in the header, which is the third of the
    // three ways clients identify themselves and the only one available when a
    // proxy has stripped the query.
    const envelope = kind === "envelope" ? core.parseEnvelope(body) : null;
    if (envelope === null && body.length > MAX_ITEM_BYTES) return accepted();
    const key = core.readIngestKey({
        query: url.searchParams.get("sentry_key"),
        header: request.headers.get("x-sentry-auth"),
        dsn: typeof envelope?.header.dsn === "string" ? envelope.header.dsn : null
    });
    if (!key) return accepted();

    const project = await projectForIngest(number, key);
    if (!project) return accepted();

    // Who may report into this project. The answer never says which rule turned a
    // report away - that would make this endpoint a way to map them - so the
    // reason is written on the project instead, where the person who set the rule
    // is the one who reads it.
    const refusal = core.reporterRefusal(project.rules, {
        ip: caller.ip,
        userAgent: caller.userAgent,
        secretOk: secretAccepted(
            project,
            core.readIngestSecret({
                header: request.headers.get("x-polaris-key"),
                authorization: request.headers.get("authorization"),
                sentryAuth: request.headers.get("x-sentry-auth")
            })
        )
    });
    if (refusal) {
        await recordRefusal(project.id, { reason: refusal, ...caller });
        return accepted();
    }

    const items =
        envelope === null
            ? [{ type: "event", payload: safeJson(body.toString("utf8")), header: {}, size: body.length }]
            : envelope.items;
    const envelopeEvent = attachments.eventKey(envelope?.header.event_id);
    // Sessions have a budget of their own: a page reports one on every load, and
    // they must not spend what errors need.
    const sessionsOnly = items.length > 0 && items.every((item) => SESSION_ITEMS.has(item.type));

    // Counted per project rather than per address: an application behind one
    // load balancer is one address, and a browser application is thousands.
    const limit = sessionsOnly
        ? await rateLimit(`telemetry:sessions:${project.id}`, SESSION_LIMIT, WINDOW_MS)
        : await rateLimit(`telemetry:${project.id}`, LIMIT, WINDOW_MS);
    if (!limit.ok) {
        // Counted as a request: reading it to count its events is the work
        // the limit is there to refuse.
        if (!sessionsOnly) await inbound.countRateLimited(project.id, new Date());
        return accepted();
    }

    const now = new Date();
    const sessions: SessionBatch = new Map();
    let stored: string | null = null;
    const counts: Partial<Record<inbound.TallyKind, number>> = {};
    const count = (kind: inbound.TallyKind) => (counts[kind] = (counts[kind] ?? 0) + 1);
    let used = project.monthlyQuota ? await inbound.monthUsage(project.id, now) : 0;
    // Attachments follow their event: nothing is kept of an event that was not.
    let dropped = false;
    const files: (typeof items)[number][] = [];
    let room = MOST_STORED;
    for (const item of items) {
        const { type, payload, size } = item;
        if (type === "attachment") {
            files.push(item);
            continue;
        }
        if (size > MAX_ITEM_BYTES) continue;
        if (type === "feedback" || type === "user_report") {
            const said = attachments.readFeedback(type, payload);
            if (said && room-- > 0) await attachments.saveFeedback(project.id, said, now);
            continue;
        }
        if (type === "session" || type === "sessions") {
            readSessions(sessions, type, payload);
            continue;
        }
        if (type === "client_report" || room <= 0) continue;
        // A transaction is how long a page or a request took, and a span item
        // is the browser SDK's INP. Neither is a failure: they become the
        // project's performance, never an issue of their own.
        if (type === "transaction") {
            room -= 1;
            const reading = perf.readTransaction(payload);
            if (reading) {
                await recordTransaction(project, reading, now);
                await recordSpans(project.id, spansOfTransaction(payload, reading), now);
            }
            continue;
        }
        if (type === "span") {
            room -= 1;
            const reading = perf.readInpSpan(payload);
            if (reading) await recordInteraction(project, reading, now);
            continue;
        }
        // A profile is a legitimate item on an envelope and is not a failure. Reading the rest and
        // storing what turns out to be an event is cheaper than a list of
        // types to keep in step.
        const event = core.readEvent(payload, now);
        if (!event) continue;
        const filtered = project.filters ? inbound.filteredAs(project.filters, event, caller.userAgent) : null;
        if (filtered) {
            count(filtered);
            dropped = true;
            continue;
        }
        if (project.monthlyQuota && used >= project.monthlyQuota) {
            count("quota");
            dropped = true;
            continue;
        }
        room -= 1;
        await captureEvent(project, event);
        count("accepted");
        used += 1;
        stored ??= event.eventId;
    }
    if (envelopeEvent && !dropped) {
        for (const file of files) {
            await attachments.saveAttachment(project.id, envelopeEvent, file.header, file.payload as Uint8Array, now);
        }
    }
    await inbound.tally(project.id, counts, now);
    if (sessions.size > 0) await recordSessions(project.id, sessions, now);
    return accepted(stored);
}

function safeJson(body: string): unknown {
    try {
        return JSON.parse(body);
    } catch {
        return null;
    }
}
