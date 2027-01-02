/**
 * /api/agents/sessions/:id/browser - the session's worker browser.
 *
 * GET streams its frames and state as length-prefixed packets
 * (`session-browser-protocol.ts`), or with `?log` answers the page's console
 * and requests, or with `?download=` one file the page downloaded; POST relays
 * one input event from the person; PUT hands files to a file field of the
 * page. All only for the session's owner: the browser may be signed in to
 * something on the agent's behalf, and steering it is acting as the owner, so
 * a reader the session was shared with gets neither.
 */

import { downloadTicketHeaders } from "@/lib/download-ticket";
import { readerWords } from "@/lib/i18n/reader-words";
import { getSession } from "@/lib/agents/session-service";
import { backgroundUser, sessionCan } from "@/lib/session";
import type { BrowserFailure } from "@/lib/agents/session-browser";
import * as browser from "@/lib/agents/session-browser";
import { browserInputSchema, browserUploadSchema } from "@/lib/agents/session-browser-protocol";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FAILURE_KEYS = {
    gone: { key: "errors.browserGone", status: 404 },
    closed: { key: "errors.browserClosed", status: 409 },
    agentDriving: { key: "errors.browserAgentDriving", status: 409 },
    noBrowser: { key: "errors.browserNoBrowser", status: 409 },
    refused: { key: "errors.browserRefused", status: 400 },
    unreachable: { key: "errors.browserUnreachable", status: 502 }
} as const satisfies Record<BrowserFailure, { key: string; status: number }>;

async function owned(id: string): Promise<boolean> {
    const user = await backgroundUser();
    return Boolean(user && (await sessionCan(user, "agents.read")) && (await getSession(id, user.id)));
}

async function failed(error: unknown): Promise<Response> {
    const failure = error instanceof browser.BrowserError ? error.failure : "unreachable";
    if (!(error instanceof browser.BrowserError)) console.warn("polaris: the session browser failed:", error);
    const { key, status } = FAILURE_KEYS[failure];
    return Response.json({ error: (await readerWords("api"))(key), failure }, { status });
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
    const { id } = await params;
    if (!(await owned(id)))
        return Response.json({ error: (await readerWords("api"))("errors.unauthorized") }, { status: 401 });
    try {
        const query = new URL(request.url).searchParams;
        if (query.has("log"))
            return Response.json({ value: await browser.readBrowserLog(id, request.signal) });
        const file = query.get("download");
        if (file !== null) {
            const download = await browser.openBrowserDownload(id, file, request.signal);
            // Always saved, never drawn: the page wrote it.
            return new Response(download.stream, {
                headers: {
                    "content-type": "application/octet-stream",
                    "content-disposition": `attachment; filename*=UTF-8''${download.name}`,
                    "x-content-type-options": "nosniff",
                    "cache-control": "no-store",
                    ...downloadTicketHeaders(request),
                    ...(download.size ? { "content-length": download.size } : {})
                }
            });
        }
        const stream = await browser.openBrowserStream(id, request.signal);
        return new Response(stream, {
            headers: {
                "content-type": "application/octet-stream",
                "cache-control": "no-store",
                "x-accel-buffering": "no"
            }
        });
    } catch (error) {
        return failed(error);
    }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
    const { id } = await params;
    if (!(await owned(id)))
        return Response.json({ error: (await readerWords("api"))("errors.unauthorized") }, { status: 401 });
    const parsed = browserInputSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success)
        return Response.json({ error: (await readerWords("api"))("errors.invalidRequest") }, { status: 400 });
    try {
        const result = await browser.sendBrowserInput(id, parsed.data, request.signal);
        return Response.json({ ok: true, result });
    } catch (error) {
        return failed(error);
    }
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
    const { id } = await params;
    if (!(await owned(id)))
        return Response.json({ error: (await readerWords("api"))("errors.unauthorized") }, { status: 401 });
    const parsed = browserUploadSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success)
        return Response.json({ error: (await readerWords("api"))("errors.invalidRequest") }, { status: 400 });
    try {
        await browser.uploadToBrowser(id, parsed.data, request.signal);
        return Response.json({ ok: true });
    } catch (error) {
        return failed(error);
    }
}
