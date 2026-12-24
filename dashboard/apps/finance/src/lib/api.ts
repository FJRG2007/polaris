/**
 * Finance's REST API for Polaris API keys (`/api/finance/v1/...`, host API
 * 1.5's `apiKeyAuth`). The key's scopes are the Finance permissions (cut to
 * what its owner holds now); the books are the owner's own, or an
 * organization's with `?org=<id>`, where the owner's role there decides as it
 * does on screen. Each key is rate-limited per minute, writes apart. Answers
 * are JSON with money as integer cents and its currency; a failure is
 * `{ error: { code, message } }` in the owner's language.
 *
 * Server-only.
 */

import { z, ZodError } from "zod";
import { financeTFor } from "./i18n";
import { host } from "@polaris/app-host";
import { FinanceRefusal } from "./errors";
import { actorOnShelf, type FinanceActor } from "./access";
import { own, type FinancePermission } from "./own-permission";

const WINDOW_MS = 60_000;
const LIMITS = { read: 120, write: 30 } as const;
const MAX_BODY_BYTES = 64 * 1024;
const NO_STORE = { "cache-control": "no-store" };

export interface ApiCall {
    readonly actor: FinanceActor;
    readonly url: URL;
    readonly request: Request;
}

function problem(status: number, code: string, message: string, headers: Record<string, string> = {}): Response {
    return Response.json({ error: { code, message } }, { status, headers: { ...NO_STORE, ...headers } });
}

const org = z.string().uuid();

/** The request body, parsed against `schema`; a body over 64 KB or not JSON is refused. */
export async function body<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
    const text = await request.text();
    if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) throw new z.ZodError([{ code: "custom", path: ["body"], message: "too large" }]);
    let raw: unknown;
    try {
        raw = text.trim() === "" ? {} : JSON.parse(text);
    } catch {
        throw new z.ZodError([{ code: "custom", path: ["body"], message: "not JSON" }]);
    }
    return schema.parse(raw);
}

/** One route: the key, its scope and budget, the shelf, then `handler`. */
export function apiRoute(spec: { readonly scope: FinancePermission; readonly write: boolean }, handler: (call: ApiCall) => Promise<unknown>) {
    return async (request: Request): Promise<Response> => {
        const principal = await host.apiKeyAuth.authenticateApiKey(request);
        if (!principal) return problem(401, "unauthorized", "A Polaris API key is needed: send it as Authorization: Bearer <key>.");
        const { t } = await financeTFor(principal.userId);
        try {
            for (const [bucket, limit] of [[`finance.api.read:${principal.keyId}`, LIMITS.read], ...(spec.write ? [[`finance.api.write:${principal.keyId}`, LIMITS.write] as const] : [])] as const) {
                const result = await host.rateLimitService.rateLimit(bucket, limit, WINDOW_MS);
                if (!result.ok) {
                    const seconds = Math.max(1, Math.ceil(result.retryAfterMs / 1000));
                    return problem(429, "rate_limited", t("api.rateLimited", { seconds }), { "retry-after": String(seconds) });
                }
            }
            if (!principal.scopes.includes(own(spec.scope))) return problem(403, "forbidden", t("api.forbidden", { scope: spec.scope }));
            const url = new URL(request.url);
            const orgParam = url.searchParams.get("org");
            const shelf = orgParam ? `org:${org.parse(orgParam)}` : `user:${principal.userId}`;
            const actor = await actorOnShelf(principal.userId, shelf);
            const allowed = actor && (spec.scope === "finance.view" ? actor.can.view : spec.scope === "finance.manage" ? actor.can.manage : actor.can.purchases);
            if (!actor || !allowed) return problem(403, "forbidden", t("api.forbidden", { scope: spec.scope }));
            return Response.json(await handler({ actor, url, request }), { headers: NO_STORE });
        } catch (caught) {
            if (caught instanceof ZodError) return problem(400, "invalid", t("api.invalid", { field: caught.issues[0]?.path.join(".") || "body" }));
            if (caught instanceof FinanceRefusal) return problem(caught.key === "errors.notFound" ? 404 : 409, "refused", t(caught.key, caught.values));
            console.error("finance: an API call failed:", caught);
            return problem(500, "failed", t("errors.generic"));
        }
    };
}
