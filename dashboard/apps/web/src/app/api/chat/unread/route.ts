import { NextResponse } from "next/server";
import { sealedWaiting } from "@/lib/chat/delivered";
import { backgroundUser, sessionCan } from "@/lib/session";
import { chatWaitingOnShelf, NO_CHAT_WAITING } from "@/lib/shelf-counts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * How much of Chat is waiting for whoever is asking.
 *
 * Read from every screen in Polaris rather than only from Chat, which is the
 * point of it: the badge on the tab icon and on the Chat entry has to be right
 * for somebody who spends the day in Deploy and never opens the app the count
 * lives in. Asked when the live channel says something moved, not on a timer.
 * Counted over the open shelf's chat, the conversations Chat lists there.
 *
 * Zero rather than an error for an account that may not be in Chat at all, so
 * the badge is simply absent instead of the layout having to know why.
 *
 * Also names the sealed messages no device of theirs has opened yet
 * (`sealedWaiting`), so the asking one opens them and the sender's tick moves.
 */
export async function GET(): Promise<Response> {
    const session = await backgroundUser();
    // i18n-ignore: a status body the badge poll never shows
    if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (!(await sessionCan(session, "chat.use"))) return NextResponse.json(NO_CHAT_WAITING);
    const [counts, sealed] = await Promise.all([
        chatWaitingOnShelf(session.id),
        // Nothing to open in a view as somebody: no device of theirs is opened there.
        session.viewingAs
            ? []
            : sealedWaiting(session.id).catch((caught: unknown) => {
                  // The counts are still worth answering.
                  console.error("[chat] could not list sealed messages to open", caught);
                  return [];
              })
    ]);
    return NextResponse.json(sealed.length ? { ...counts, sealed } : counts);
}
