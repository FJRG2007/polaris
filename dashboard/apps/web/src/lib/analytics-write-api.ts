/**
 * The shared front of the two write endpoints, `identify` and `events`: the key
 * and its scope, the rate limit, the body, and the reader's right to change the
 * site - checked in this order so a refusal never says more than it has to.
 */

import type { z } from "zod";
import { requireApiKey } from "@/lib/api-key-auth";
import { rateLimit } from "@/lib/rate-limit-service";
import { readerWords } from "@/lib/i18n/reader-words";
import { allows, siteAccess, type SiteAccess } from "@/app/(app)/analytics/site-access";

/** Calls one key may make in a minute. Well past a server sending every sign-in and sale. */
const LIMIT = 600;
const WINDOW_MS = 60_000;

interface SiteScope {
    scopeType: "application" | "polaris" | "external";
    scopeId: string;
}

export async function authorizeAnalyticsWrite<Body extends SiteScope>(
    request: Request,
    schema: z.ZodType<Body, z.ZodTypeDef, unknown>
): Promise<{ body: Body; access: SiteAccess } | Response> {
    const principal = await requireApiKey(request, "analytics.write");
    if (principal instanceof Response) return principal;
    const words = await readerWords("api");

    if (!(await rateLimit(`analytics-write:${principal.keyId}`, LIMIT, WINDOW_MS)).ok) {
        return Response.json({ error: words("errors.tooManyRequests") }, { status: 429, headers: { "Retry-After": "60" } });
    }

    let raw: unknown;
    try {
        raw = await request.json();
    } catch {
        return Response.json({ error: words("errors.invalidRequest") }, { status: 400 });
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
        return Response.json(
            { error: words("errors.invalidRequest"), issues: parsed.error.issues.map((issue) => ({ path: issue.path, message: issue.message })) },
            { status: 400 }
        );
    }
    const body = parsed.data;
    const access = await siteAccess(principal.userId, principal.scopes.includes("system.manage"), body.scopeType, body.scopeId);
    // Someone else's site is a 404, never a hint that it exists; a site the key's
    // owner may only look at is a 403, because they can see it is there.
    if (!access) return Response.json({ error: words("errors.notFound") }, { status: 404 });
    if (!allows(access.level, "edit")) return Response.json({ error: words("errors.forbidden") }, { status: 403 });
    return { body, access };
}
