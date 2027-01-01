/**
 * Bearer-token authentication for API routes acting on a user's behalf. This is
 * the counterpart of the session guard: same account, different credential, and
 * the same network rules applied before anything is served.
 *
 * A key is presented as `Authorization: Bearer plk_....`. Verification resolves
 * the owner and intersects the key's scopes with what that owner holds right now,
 * so a demoted user's keys shrink with them and nothing survives in the token
 * itself. Failures are reported as one generic 401 - which key, why, and whether
 * it exists are all the caller's problem, not information to hand out.
 */

import { prisma } from "@polaris/db";
import { touchApiKey, verifyApiKey, type ApiKeyKind } from "@polaris/auth";
import { isDeviceBlocked } from "@/lib/device-sessions/device-key";
import { deviceAddressAllows } from "@/lib/device-sessions/sessions";
import { isDeviceSessionKind } from "@/lib/device-sessions/kinds";
import { evaluateAccountAccess } from "@/lib/network-rules";
import { userAgentAllowed, type Permission } from "@polaris/core";
import { clientIp, clientUserAgent } from "@/lib/request-context";
import { readerWords } from "@/lib/i18n/reader-words";
import { noteKeyCall } from "@/lib/api-usage/recorder";

export interface ApiKeyPrincipal {
    keyId: string;
    userId: string;
    scopes: Permission[];
    /** Set on a token minted from a Deploy project's settings. The Deploy API and
     *  its MCP tools confine such a key to that project. */
    projectId: string | null;
    /** What issued it; a device kind (`lib/device-sessions/kinds`) for an app's sign-in. */
    kind: ApiKeyKind;
}

async function isWatchKey(id: string): Promise<boolean> {
    const row = await prisma.apiKey.findUnique({ where: { id }, select: { kind: true } });
    return row?.kind === "watch";
}

/** Extract the presented key, or null when the header is absent or malformed. */
function bearerToken(request: Request): string | null {
    const header = request.headers.get("authorization");
    if (!header) return null;
    const [scheme, ...rest] = header.trim().split(/\s+/);
    if (scheme?.toLowerCase() !== "bearer") return null;
    const token = rest.join("");
    return token.length > 0 ? token : null;
}

/**
 * Resolve the caller from an API key, or null when there is no usable one. The
 * usage stamp is written on success and never blocks the request.
 *
 * A TV's key is no key here unless the caller is one of Polaris TV's own routes
 * and says so: it promises its owner it opens nothing else.
 */
export async function authenticateApiKey(
    request: Request,
    { tv = false }: { tv?: boolean } = {}
): Promise<ApiKeyPrincipal | null> {
    const token = bearerToken(request);
    if (!token) return null;
    const [ip, userAgent] = await Promise.all([clientIp(), clientUserAgent()]);
    return authenticateKeyToken(token, ip, userAgent, { tv });
}

/**
 * The same checks as `authenticateApiKey`, for a key that did not arrive on this
 * request - the WebSocket sidecar passing on what a socket presented, with the
 * address and user-agent the socket came from.
 */
export async function authenticateKeyToken(
    token: string,
    ip: string | undefined,
    userAgent: string | undefined,
    { tv = false }: { tv?: boolean } = {}
): Promise<ApiKeyPrincipal | null> {
    const verified = await verifyApiKey(token);
    if (!verified || (verified.kind === "tv" && !tv)) return null;
    // A watch's key is no key outside `/api/v1/watch` (`lib/polar/wrist/auth`). It
    // carries no scope, which no key made on the API keys screen can.
    if (verified.kind === "key" && verified.scopes.length === 0 && (await isWatchKey(verified.id))) return null;

    // The key's own allowlist, and whatever an administrator imposed on the
    // account behind it: a key must not be a way around a limit set on its owner.
    const decision = await evaluateAccountAccess(verified.userId, ip, verified.rules);
    if (!decision.allowed) return null;

    // And what is presenting it, which the key may also have been narrowed to.
    // A user-agent is written by whoever makes the request, so this narrows a
    // credential that has already been proven; it never stands in for proving one.
    if (!userAgentAllowed(verified.clients, userAgent)) return null;

    // A device's sign-in is also a session, and answers to the address lock
    // like one: used from somewhere other than where it was last seen while
    // locked, it is signed out rather than let through.
    if (isDeviceSessionKind(verified.kind) && !(await deviceAddressAllows(verified, ip)))
        return null;
    // And a device its owner blocked. Blocking revokes the key already; this is
    // the check that still holds should a key on that device outlive the write.
    if (await isDeviceBlocked(verified.userId, verified.clientDeviceKey)) return null;

    // Not waited for: a usage stamp is two or three writes that decide nothing
    // about this request, and every API call was paying for them before its
    // answer. touchApiKey never throws.
    void touchApiKey(verified.id, ip, userAgent);
    // And which route it was, what it answered and how long it took, counted
    // when the response is handed back - see withKeyUsage.
    noteKeyCall(verified.id);
    return {
        keyId: verified.id,
        userId: verified.userId,
        scopes: verified.scopes,
        projectId: verified.projectId,
        kind: verified.kind
    };
}

/**
 * Guard for an API route: resolve the key and require one scope. Returns either
 * the principal or the Response to send back, so a handler stays a single
 * `if (result instanceof Response) return result` away from its work.
 */
export async function requireApiKey(
    request: Request,
    required?: Permission
): Promise<ApiKeyPrincipal | Response> {
    const principal = await authenticateApiKey(request);
    if (!principal)
        return Response.json(
            { error: (await readerWords("api"))("errors.unauthorized") },
            { status: 401 }
        );
    if (required && !principal.scopes.includes(required)) {
        return Response.json(
            { error: (await readerWords("api"))("errors.forbidden"), requiredScope: required },
            { status: 403 }
        );
    }
    return principal;
}
