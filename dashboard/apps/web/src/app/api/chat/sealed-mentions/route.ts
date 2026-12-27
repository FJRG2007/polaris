/**
 * Who a sealed message names, said by its author's device right after it is
 * stored: see `lib/chat/e2ee/sealed-mentions.ts`. Ids and the room mention
 * only, never any words. 404 while sealed chat is off, as the delivery route.
 */

import { NextResponse } from "next/server";
import { backgroundUser } from "@/lib/session";
import { rateLimit } from "@/lib/rate-limit-service";
import { sealedChatServed } from "@/lib/chat/e2ee/flag";
import { noteSealedMentions, sealedMentionsBody, SealedMentionRefusal } from "@/lib/chat/e2ee/sealed-mentions";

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
    const parsed = sealedMentionsBody.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return json({ error: "invalid" }, 400);
    const limit = await rateLimit(`chat-sealed-mentions:${user.id}`, PER_ACCOUNT, WINDOW_MS);
    // i18n-ignore: a status body no screen shows
    if (!limit.ok) return json({ error: "tooMany", retryAfterMs: limit.retryAfterMs }, 429);
    try {
        return json(await noteSealedMentions({ id: user.id }, parsed.data));
    } catch (caught) {
        if (caught instanceof SealedMentionRefusal) return json({ error: caught.reason }, 409);
        // A chat rule (a room only its owner may name, a mute): refused, said by its key.
        if (caught instanceof Error && (caught.name === "ChatAccessError" || caught.name === "ChatRuleError")) return json({ error: "refused" }, 403);
        throw caught;
    }
}
