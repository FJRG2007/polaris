/** The reader's own house rules for a party game: read (`?kind=`) and replace. */

import { z } from "zod";
import { host } from "@polaris/app-host";
import { readBody } from "../../../../lib/party/http";
import { PARTY_KINDS } from "../../../../lib/party/schema";
import { parseRules } from "../../../../lib/party/house-rules";
import { loadSavedRules, saveRules } from "../../../../lib/rules-settings";

/** Saves a reader may make in a minute. */
const MAX_SAVES = 60;
const NO_STORE = { headers: { "Cache-Control": "no-store" } };
const kindSchema = z.enum(PARTY_KINDS);
const bodySchema = z.object({ kind: kindSchema, rules: z.record(z.string(), z.unknown()) }).strict();

const refused = (status: number) => new Response(null, { status });

/** The reader who may play games, or the response that refuses them. */
async function reader() {
    const user = await host.apiSession.apiUser();
    if (user instanceof Response) return user;
    return (await host.session.sessionCan(user, "arcade.open")) ? user : refused(403);
}

export async function GET(request: Request): Promise<Response> {
    const user = await reader();
    if (user instanceof Response) return user;
    const kind = kindSchema.safeParse(new URL(request.url).searchParams.get("kind"));
    if (!kind.success) return refused(400);
    return Response.json({ rules: await loadSavedRules(user.id, kind.data) }, NO_STORE);
}

export async function PUT(request: Request): Promise<Response> {
    const user = await reader();
    if (user instanceof Response) return user;
    const limit = await host.rateLimitService.rateLimit(
        `arcade-rules:${user.id}`,
        MAX_SAVES,
        60_000
    );
    if (!limit.ok) return refused(429);
    const body = await readBody(request, bodySchema);
    const rules = body && parseRules(body.kind, body.rules);
    if (!body || !rules) return refused(400);
    await saveRules(user.id, body.kind, rules);
    return Response.json({ rules }, NO_STORE);
}
