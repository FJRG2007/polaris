/**
 * What the two flag endpoints share: who is asking, about whom, and the limits.
 *
 * Asked by apps in a browser as well as on a server, so any page may call it; the
 * key says what it may read, and nothing here changes anything.
 */

import { flagContextSchema, type FlagContext } from "@polaris/core";
import { readCappedBody } from "@/lib/request-body";
import { flagReader, type FlagReader } from "./app-flag-serve";

export const FLAG_CORS = {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type, authorization, x-api-key, if-none-match",
    "access-control-expose-headers": "etag, retry-after",
    "access-control-max-age": "86400"
};

const MAX_BODY = 32 * 1024;
/** Per address and minute, for keys that ship inside a page. A server's own key is
 *  asked once per request that server serves, so it has no ceiling here. */
const CLIENT_LIMIT = 600;
const WINDOW_MS = 60_000;
const asked = new Map<string, { until: number; count: number }>();

/** Counted in memory: a query per question would cost more than the answer. */
function waitOf(address: string): number | null {
    const now = Date.now();
    const entry = asked.get(address);
    if (!entry || entry.until <= now) {
        if (asked.size >= 20_000) asked.clear();
        asked.set(address, { until: now + WINDOW_MS, count: 1 });
        return null;
    }
    entry.count += 1;
    return entry.count > CLIENT_LIMIT ? Math.ceil((entry.until - now) / 1000) : null;
}

export function flagOptions(): Response {
    return new Response(null, { status: 204, headers: FLAG_CORS });
}

export function refused(
    status: number,
    body: Record<string, unknown>,
    headers: Record<string, string> = {}
): Response {
    return Response.json(body, { status, headers: { ...FLAG_CORS, ...headers } });
}

/** The key, in either of the two places the protocol puts it. */
function keyOf(request: Request): string {
    const bearer = /^Bearer +(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    return request.headers.get("x-api-key")?.trim() || bearer || "";
}

export async function readFlagRequest(
    request: Request,
    about: Record<string, unknown> = {}
): Promise<Response | { reader: FlagReader; context: FlagContext }> {
    let reader: FlagReader | null;
    try {
        reader = await flagReader(keyOf(request));
    } catch (caught) {
        console.error("polaris: could not read an environment's feature flags:", caught);
        return refused(500, { errorDetails: "The flags could not be read. Try again." });
    }
    if (!reader) return refused(401, { ...about, errorDetails: "That key is not valid." });
    if (reader.kind === "client") {
        const from = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "?";
        const wait = waitOf(from);
        if (wait) return refused(429, {}, { "retry-after": String(wait) });
    }
    const invalid = (errorDetails: string) =>
        refused(400, { ...about, errorCode: "INVALID_CONTEXT", errorDetails });
    const bytes = await readCappedBody(request, MAX_BODY);
    if (!bytes) return invalid("The context is too large.");
    let body: unknown;
    try {
        body = JSON.parse(new TextDecoder().decode(bytes) || "{}");
    } catch {
        return refused(400, {
            ...about,
            errorCode: "PARSE_ERROR",
            errorDetails: "The body is not JSON."
        });
    }
    const given = typeof body === "object" && body !== null && "context" in body ? body.context : {};
    const context = flagContextSchema.safeParse(given ?? {});
    if (!context.success) return invalid("The context has to be an object of attributes.");
    return { reader, context: context.data };
}
