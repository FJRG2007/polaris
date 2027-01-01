import * as core from "@polaris/core";
import { NextResponse } from "next/server";
import { markDecrypted, markDelivered } from "@/lib/chat/delivered";
import { sealedDeliveredSchema } from "@/lib/chat/e2ee/sealed-delivered";
import { rateLimit } from "@/lib/rate-limit-service";
import { backgroundUser, sessionCan } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Acknowledgments a minute, per person. A screen gathers a burst into one,
 *  so this is several devices' worth of a busy afternoon. */
const ACKS_PER_MINUTE = 120;

/**
 * "This device now holds what arrived in these conversations" - the second tick.
 *
 * Sent by the screen that holds the live channel when it is told a message
 * landed, whether or not the conversation is open. A route rather than an
 * action so anything signed in with the page's cookie can say it, and JSON
 * only, which a cross-site form cannot send without asking first.
 *
 * A sealed message is not delivered by landing: the device that opened it says
 * so with `opened` (`lib/chat/e2ee/sealed-delivered.ts`), naming the messages.
 *
 * Only ever moves the caller's own marks, only forwards, and only in
 * conversations they are a member of (see `markDelivered`): a conversation they
 * are not in is ignored rather than refused, so the answer says nothing about
 * which conversations exist.
 */
export async function POST(request: Request): Promise<Response> {
    // i18n-ignore: status bodies no screen shows
    if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
        return NextResponse.json({ error: "Expected JSON" }, { status: 415 });
    }
    const session = await backgroundUser();
    // i18n-ignore: status bodies no screen shows
    if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (!(await sessionCan(session, "chat.use"))) return NextResponse.json({ moved: 0 });

    const body: unknown = await request.json().catch(() => null);
    // Either conversations a message landed in, or - for sealed messages, which
    // count as delivered only once opened - the messages this device decrypted.
    const plain = core.chatDeliveredSchema.safeParse(body);
    const sealed = plain.success ? null : sealedDeliveredSchema.safeParse(body);
    // i18n-ignore: status bodies no screen shows
    if (!plain.success && !sealed?.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
    // A view as somebody opens nothing sealed in their name, so it can say none was.
    // i18n-ignore: a status body no screen shows
    if (session.viewingAs && !plain.success) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (!(await rateLimit(`chat-delivered:${session.id}`, ACKS_PER_MINUTE, 60_000)).ok) {
        return NextResponse.json({ moved: 0 }, { status: 429 });
    }
    const moved = plain.success
        ? await markDelivered(session.id, plain.data.channelIds)
        : await markDecrypted(session.id, sealed!.data!.opened);
    return NextResponse.json({ moved: moved.length });
}
