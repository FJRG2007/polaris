/**
 * The web for a native Code session's `WebFetch` and `WebSearch`
 * (`lib/polar/native/web.ts`), with the session's own token.
 *
 * POST `{ kind: "fetch", url, offset }` reads one public page through the
 * guarded fetch Polar chat uses (`readPage`); `{ kind: "search", query }`
 * runs Polaris's keyless search (`searchWeb`). The session's machine never
 * fetches an address itself, so a page it is pointed at cannot reach this
 * network's private addresses. Bounded per session: a token that leaked out
 * of its sandbox cannot turn this into a crawler.
 */

import { rateLimit } from "@/lib/rate-limit-service";
import { readPage, searchWeb } from "@/lib/polar/web";
import { webRequestSchema } from "@/lib/polar/native/web";
import { hookBearer } from "@/lib/agents/session-hook-ingest";
import { sessionForToken, sessionStarter } from "@/lib/agents/session-service";
import { polarLockdownOn } from "@polaris/auth";
import type { PageAnswer, SearchAnswer } from "@/lib/polar/native/web";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BODY = 16 * 1024;
/** Reads and searches one session may make in a window. */
const WEB_CALLS_MOST = 300;
const WEB_WINDOW_MS = 60 * 60_000;

function json(status: number, body: unknown): Response {
    return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

export async function POST(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
    const { id } = await params;
    const session = await sessionForToken(hookBearer(request));
    if (!session || session.id !== id) return json(401, { ok: false, text: "Unauthorized." });
    const body = await request.text();
    if (body.length > MAX_BODY) return json(413, { ok: false, text: "That request is too large." });
    let raw: unknown;
    try {
        raw = JSON.parse(body);
    } catch {
        return json(400, { ok: false, text: "That request could not be read." });
    }
    const call = webRequestSchema.safeParse(raw);
    if (!call.success) return json(400, { ok: false, text: "That request could not be read." });
    const starter = await sessionStarter(id);
    if (starter && (await polarLockdownOn(starter))) {
        return json(403, {
            ok: false,
            text: "Lockdown mode is on for the account that started this session, so it cannot read the web. It can be turned off under Account > Security."
        });
    }
    const limit = await rateLimit(`agent-session-web:${id}`, WEB_CALLS_MOST, WEB_WINDOW_MS);
    if (!limit.ok) {
        const minutes = Math.max(1, Math.ceil(limit.retryAfterMs / 60_000));
        return json(429, {
            ok: false,
            text: `This session has read the web a lot in the last hour. Try again in ${minutes} min.`
        });
    }
    try {
        if (call.data.kind === "search") {
            const results = await searchWeb(call.data.query, "en");
            const answer: SearchAnswer = results
                ? { ok: true, results }
                : { ok: false, text: "The search could not be reached right now." };
            return json(200, answer);
        }
        const page = await readPage(call.data.url, { offset: call.data.offset });
        const answer: PageAnswer = page.ok
            ? { ok: true, url: page.url, title: page.title, text: page.text, next: page.next }
            : { ok: false, text: page.text };
        return json(200, answer);
    } catch (error) {
        console.error(`[agent-session] ${id}: web ${call.data.kind} failed:`, error);
        return json(500, {
            ok: false,
            text: "Polaris could not read the web just now. Try again."
        });
    }
}
