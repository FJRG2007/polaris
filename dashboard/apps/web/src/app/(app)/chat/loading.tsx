"use client";

/**
 * What Chat's own pane shows while the server answers for the next screen.
 *
 * Every Chat page is dynamic, so moving between them asks the server first, and
 * with no loading boundary of Chat's own Next kept the old screen up and the
 * address unchanged until that answer arrived: the phone's back arrow from a
 * conversation to the list, and a tap from the list into a conversation, did
 * nothing at all for as long as the round trip took - seconds on a phone on a
 * slow link (BUG-0207). With this boundary the navigation commits at once: the
 * address changes, the shell (`ChatShell`, drawn by the layout and never
 * re-fetched) swaps the list and the conversation on the spot, and only this
 * pane waits, as the skeleton of what is opening.
 */

import { usePathname } from "next/navigation";
import { ConversationSkeleton } from "./messages-skeleton";

export default function ChatLoading() {
    const pathname = usePathname();
    const conversation = pathname.startsWith("/chat/c/") || pathname.startsWith("/chat/with/");
    return conversation ? <ConversationSkeleton /> : <div className="min-h-0 flex-1" aria-busy="true" />;
}
