/**
 * A page of a conversation: the newest one, the one above a message, or what
 * was said after one.
 *
 * A route rather than a server action because a tab runs its actions one at a
 * time: opening a conversation and loading the page above it waited behind
 * the typing signal, the rail's reread and every other action the screen had
 * sent. The answers are the ones `readChannelAction` and `readSinceAction`
 * give, so nothing about a page depends on which door it came through, and the
 * same access checks run in `messages.readChannel` / `messages.readSince`.
 *
 * The unlock proof of a conversation behind the reader's chat lock travels in
 * a header, never in the address.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import * as chat from "@/lib/chat/chat-service";
import * as messages from "@/lib/chat/messages";
import * as sealedMessages from "@/lib/chat/e2ee/sealed-messages";
import { guardChat } from "@/lib/chat/chat-guard";
import { backgroundUser, sessionCan } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UNLOCK_HEADER = "x-polaris-chat-unlock";

const NO_STORE = { headers: { "Cache-Control": "no-store" } };

const querySchema = z
    .object({
        channelId: z.string().trim().uuid(),
        before: z.string().trim().min(1).max(64).optional(),
        after: z.string().trim().min(1).max(64).optional(),
        proof: z.string().max(200).optional()
    })
    .refine((query) => !(query.before && query.after), { message: "before and after are exclusive" });

export async function GET(
    request: Request,
    { params }: { params: Promise<{ channelId: string }> }
): Promise<Response> {
    const user = await backgroundUser();
    // i18n-ignore: a status body the conversation never shows
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (!(await sessionCan(user, "chat.use"))) {
        // i18n-ignore: a status body the conversation never shows
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const search = new URL(request.url).searchParams;
    const parsed = querySchema.safeParse({
        channelId: (await params).channelId,
        before: search.get("before") ?? undefined,
        after: search.get("after") ?? undefined,
        proof: request.headers.get(UNLOCK_HEADER) ?? undefined
    });
    // i18n-ignore: a status body the conversation never shows
    if (!parsed.success) return NextResponse.json({ error: "Bad request" }, { status: 400 });
    const { channelId, before, after, proof } = parsed.data;
    const me = { id: user.id, name: user.name };

    if (after !== undefined) {
        const result = await guardChat(() => messages.readSince(me, channelId, after, proof ?? null));
        const page = result.value;
        if (result.error || !page) return NextResponse.json(result.error ? { error: result.error } : {}, NO_STORE);
        // The sealed content rides with the page: the device opens a new message
        // without asking for it again (`read-sealed`). A failure leaves it to ask.
        const ids = user.viewingAs ? [] : page.messages.filter((message) => message.sealed).map((message) => message.id);
        const sealed = ids.length
            ? await sealedMessages
                  .readSealed(me.id, channelId, ids)
                  .then((rows) => rows.map(sealedMessages.sealedWire))
                  .catch(() => [])
            : [];
        return NextResponse.json(sealed.length ? { page, sealed } : { page }, NO_STORE);
    }

    const [result, described] = await Promise.all([
        guardChat(() => messages.readChannel(me, channelId, before, proof ?? null)),
        // Only for the newest page: an older one is somebody scrolling a
        // conversation whose header is already drawn.
        before === undefined
            ? chat.listChannels(me, channelId).then(
                  (found) => found[0] ?? null,
                  () => undefined
              )
            : Promise.resolve(undefined)
    ]);
    if (result.error) {
        return NextResponse.json(
            described ? { error: result.error, channel: described } : { error: result.error },
            NO_STORE
        );
    }
    return NextResponse.json(
        described === undefined ? { page: result.value } : { page: result.value, channel: described },
        NO_STORE
    );
}
