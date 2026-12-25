/**
 * What the party routes share: who is asking, how a body is read and how a
 * refusal is said. A refusal is a code the screen turns into words, so someone
 * without an account is told nothing about this server.
 */

import { z } from "zod";
import { createHash } from "node:crypto";
import { host } from "@polaris/app-host";

export type Refusal =
    "invalid" | "signin" | "denied" | "missing" | "full" | "taken" | "limited" | "refused";

const STATUS: Record<Refusal, number> = {
    invalid: 400,
    signin: 401,
    denied: 403,
    missing: 404,
    full: 409,
    taken: 409,
    refused: 409,
    limited: 429
};

const NO_STORE = { "Cache-Control": "no-store" };

export function refuse(error: Refusal): Response {
    return Response.json({ error }, { status: STATUS[error], headers: NO_STORE });
}

export function answer(body: unknown): Response {
    return Response.json(body, { headers: NO_STORE });
}

/** The signed-in reader who may play games, with others where `together`; or
 *  the refusal. */
export async function player(together: boolean) {
    // Refusing redirects, which a route answers as a status instead
    if (!(await host.session.requireUser().catch(() => null))) return refuse("signin");
    const user = await host.session.requirePermission("arcade.open").catch(() => null);
    if (!user) return refuse("denied");
    if (together && !(await host.session.sessionCan(user, "arcade.calls"))) return refuse("denied");
    return user;
}

/** The body as text, or null once it passes `maxBytes`: a declared length is
 *  optional, so what arrives is counted and the rest is never read. */
async function readText(request: Request, maxBytes: number): Promise<string | null> {
    if (Number(request.headers.get("content-length") ?? 0) > maxBytes) return null;
    if (!request.body) return null;
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) return Buffer.concat(chunks).toString("utf8");
        size += value.byteLength;
        if (size > maxBytes) {
            await reader.cancel().catch(() => undefined);
            return null;
        }
        chunks.push(value);
    }
}

/** A JSON body in this shape, or null. A JSON content type is required, which a
 *  form on another site cannot send without asking first. */
export async function readBody<T extends z.ZodTypeAny>(
    request: Request,
    schema: T,
    maxBytes = 4_000
): Promise<z.output<T> | null> {
    if (!request.headers.get("content-type")?.startsWith("application/json")) return null;
    const text = await readText(request, maxBytes).catch(() => null);
    if (!text) return null;
    try {
        const parsed = schema.safeParse(JSON.parse(text));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

export const tokenSchema = z.string().regex(/^[0-9a-f]{32}$/);

/** Counts this request against the caller's address. */
export async function addressAllows(what: string, limit: number): Promise<boolean> {
    const address = (await host.requestContext.clientIp()) ?? "unknown";
    const key = createHash("sha256").update(address).digest("hex").slice(0, 32);
    return (await host.rateLimitService.rateLimit(`arcade-party:${what}:${key}`, limit, 60_000)).ok;
}
