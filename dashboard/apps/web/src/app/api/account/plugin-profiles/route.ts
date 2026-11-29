/**
 * A device plugin's profiles kept on the account (see `planPluginProfileSync`).
 *
 * Called by the Polaris page inside the desktop app, on the session it is signed
 * in with: GET lists the account's profiles for one plugin, POST sends one
 * change made from a revision, answered 409 with what the account has when it
 * moved on since. One change a request keeps a request inside the body cap even
 * with a profile's pictures; the rate limit sits far above a round's dozen.
 */

import { z } from "zod";
import { backgroundUser } from "@/lib/session";
import { rateLimit } from "@/lib/rate-limit-service";
import { readerWords } from "@/lib/i18n/reader-words";
import { listAccountPluginProfiles, writeAccountPluginProfile } from "@/lib/device-plugin-profiles";
import { accountPluginProfileChangeSchema, MAX_SYNCED_PLUGIN_PROFILE_BYTES } from "@polaris/core/device-plugins";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const REQUEST_LIMIT = 120;
const REQUEST_WINDOW_MS = 60_000;
const NO_STORE = { "Cache-Control": "private, no-store" };

const pluginSchema = z.string().regex(/^[a-z][a-z0-9-]{1,47}$/);

async function refuse(key: "signIn" | "unreadable" | "tooManyRequests", status: number, headers: Record<string, string> = {}): Promise<Response> {
    return Response.json({ error: (await readerWords("api"))(`errors.${key}`) }, { status, headers: { ...NO_STORE, ...headers } });
}

async function caller(): Promise<{ id: string } | Response> {
    const user = await backgroundUser();
    if (!user) return refuse("signIn", 401);
    const throttle = await rateLimit(`plugin-profiles:${user.id}`, REQUEST_LIMIT, REQUEST_WINDOW_MS);
    if (!throttle.ok) return refuse("tooManyRequests", 429, { "Retry-After": String(Math.ceil(throttle.retryAfterMs / 1000)) });
    return user;
}

export async function GET(request: Request): Promise<Response> {
    const user = await caller();
    if (user instanceof Response) return user;
    const plugin = pluginSchema.safeParse(new URL(request.url).searchParams.get("plugin"));
    if (!plugin.success) return refuse("unreadable", 400);
    return Response.json({ profiles: await listAccountPluginProfiles(user.id, plugin.data) }, { headers: NO_STORE });
}

export async function POST(request: Request): Promise<Response> {
    const user = await caller();
    if (user instanceof Response) return user;
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (declared > MAX_SYNCED_PLUGIN_PROFILE_BYTES) return refuse("unreadable", 413);
    let body: unknown;
    try {
        const text = await request.text();
        if (text.length > MAX_SYNCED_PLUGIN_PROFILE_BYTES) return refuse("unreadable", 413);
        body = JSON.parse(text);
    } catch {
        return refuse("unreadable", 400);
    }
    const change = accountPluginProfileChangeSchema.safeParse(body);
    if (!change.success) return refuse("unreadable", 400);
    const outcome = await writeAccountPluginProfile(user.id, change.data);
    if (outcome === "full") return Response.json({ ok: false, error: "full" }, { status: 409, headers: NO_STORE });
    return Response.json(outcome, { status: outcome.ok ? 200 : 409, headers: NO_STORE });
}
