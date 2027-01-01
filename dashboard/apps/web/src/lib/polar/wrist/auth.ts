/**
 * The watch's credential. It is a device sign-in like a TV's (an API key of kind
 * "watch" with no scopes, listed and removed under Account > Sessions), and it
 * opens `/api/v1/watch` and nothing else: every other route refuses it
 * (`lib/api-key-auth`). What the watch may then do is what its owner may do,
 * read again on every call.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { createHash } from "node:crypto";
import { clientIp } from "@/lib/request-context";
import { polarAccessFor } from "@/lib/polar/access";
import { rateLimit } from "@/lib/rate-limit-service";
import { evaluateAccountAccess } from "@/lib/network-rules";
import { SessionRefusal } from "@/lib/agents/session-service";
import { isDeviceBlocked } from "@/lib/device-sessions/device-key";
import { deviceAddressAllows } from "@/lib/device-sessions/sessions";
import { scopesAvailableTo, touchApiKey, verifyApiKey } from "@polaris/auth";

export interface Wrist {
    readonly keyId: string;
    readonly userId: string;
    /** What the account may do now. */
    readonly can: ReadonlySet<string>;
}

const CALLS_PER_MINUTE = 120;
const NO_STORE = { "cache-control": "no-store" };

/** A refusal the watch shows as a sentence of its own, chosen by `error`. */
export class WristRefusal extends Error {
    constructor(
        readonly status: number,
        readonly code: string
    ) {
        super(code);
    }
}

export function wristError(status: number, code: string): Response {
    return Response.json({ error: code }, { status, headers: NO_STORE });
}

export async function wristCaller(request: Request): Promise<Wrist | null> {
    const [scheme, token] = (request.headers.get("authorization") ?? "").trim().split(/\s+/);
    if (scheme?.toLowerCase() !== "bearer" || !token) return null;
    const verified = await verifyApiKey(token);
    if (!verified) return null;
    const row = await prisma.apiKey.findUnique({
        where: { id: verified.id },
        select: { kind: true, user: { select: { isAdmin: true, disabledAt: true } } }
    });
    if (row?.kind !== "watch" || row.user.disabledAt) return null;
    const ip = await clientIp();
    if (!(await evaluateAccountAccess(verified.userId, ip, verified.rules)).allowed) return null;
    if (!(await deviceAddressAllows(verified, ip))) return null;
    if (await isDeviceBlocked(verified.userId, verified.clientDeviceKey)) return null;
    void touchApiKey(verified.id, ip, request.headers.get("user-agent") ?? undefined);
    return {
        keyId: verified.id,
        userId: verified.userId,
        can: new Set<string>(await scopesAvailableTo(verified.userId, row.user.isAdmin))
    };
}

type Segment = { params: Promise<Record<string, string>> };

/** A watch route: who is calling, what they may do, how often, and safe failures. */
export function wristRoute(
    permission: "agents.read" | "agents.manage" | null,
    handler: (wrist: Wrist, request: Request, params: Record<string, string>) => Promise<Response>
) {
    return async (request: Request, segment?: Segment): Promise<Response> => {
        const wrist = await wristCaller(request);
        if (!wrist) return wristError(401, "signed_out");
        if (!(await polarAccessFor(wrist.userId)).use) return wristError(403, "not_allowed");
        if (permission && !wrist.can.has(permission)) return wristError(403, "not_allowed");
        if (!(await rateLimit(`wrist:${wrist.keyId}`, CALLS_PER_MINUTE, 60_000)).ok)
            return wristError(429, "slow_down");
        try {
            return await handler(wrist, request, segment ? await segment.params : {});
        } catch (caught) {
            if (caught instanceof WristRefusal) return wristError(caught.status, caught.code);
            if (caught instanceof SessionRefusal)
                return Response.json({ error: "refused", message: caught.message }, { status: 409, headers: NO_STORE });
            console.error(`polaris: ${request.method} ${new URL(request.url).pathname} failed:`, caught);
            return wristError(500, "failed");
        }
    };
}

/** A read the watch repeats: unchanged since `If-None-Match` costs it no body. */
export function wristRead(request: Request, body: unknown): Response {
    const text = JSON.stringify(body);
    const tag = `"${createHash("sha1").update(text).digest("base64url")}"`;
    const headers = { etag: tag, "cache-control": "private, no-cache" };
    if (request.headers.get("if-none-match") === tag) return new Response(null, { status: 304, headers });
    return new Response(text, { headers: { ...headers, "content-type": "application/json" } });
}

export function wristAnswer(body: unknown, status = 200): Response {
    return Response.json(body, { status, headers: NO_STORE });
}

/** The body as `schema` reads it, refused when it is not that or is far too big. */
export async function wristBody<T>(
    request: Request,
    schema: { safeParse(raw: unknown): { success: true; data: T } | { success: false } }
): Promise<T> {
    const text = await request.text();
    let raw: unknown = null;
    try {
        raw = text.length <= 512 * 1024 ? JSON.parse(text) : null;
    } catch {
        raw = null;
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new WristRefusal(400, "invalid");
    return parsed.data;
}
