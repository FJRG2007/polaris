/**
 * The sealed content of the conversation list's last messages, many at once:
 * see `lib/chat/e2ee/sealed-lasts.ts`. A route rather than a server action,
 * since a tab left open calls it after an update renamed every action. 404
 * while sealed chat is off, as the delivery route.
 */

import { NextResponse } from "next/server";
import { backgroundUser } from "@/lib/session";
import { rateLimit } from "@/lib/rate-limit-service";
import { sealedChatServed } from "@/lib/chat/e2ee/flag";
import { sealedLasts, sealedLastsBody } from "@/lib/chat/e2ee/sealed-lasts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const WINDOW_MS = 15 * 60 * 1000;
const PER_ACCOUNT = 600;

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });

export async function POST(request: Request): Promise<Response> {
    // i18n-ignore: a status body no screen shows
    if (!(await sealedChatServed())) return json({ error: "Not found" }, 404);
    const user = await backgroundUser();
    // i18n-ignore: a status body no screen shows
    if (!user) return json({ error: "Unauthorized" }, 401);
    // i18n-ignore: a status body no screen shows
    if (user.viewingAs) return json({ error: "refused" }, 403);
    const parsed = sealedLastsBody.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return json({ error: "invalid" }, 400);
    const limit = await rateLimit(`chat-sealed-lasts:${user.id}`, PER_ACCOUNT, WINDOW_MS);
    // i18n-ignore: a status body no screen shows
    if (!limit.ok) return json({ error: "tooMany", retryAfterMs: limit.retryAfterMs }, 429);
    return json({ lasts: await sealedLasts(user.id, parsed.data.lasts) });
}
