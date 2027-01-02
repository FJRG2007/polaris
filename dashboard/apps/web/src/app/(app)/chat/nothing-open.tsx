"use client";

/**
 * Chat with nothing open, which checks that this is so.
 *
 * Going back to the list and opening another conversation before the list's own
 * page has arrived can leave that page drawn under the conversation's address
 * (BUG-0574). On a phone it covers the screen and nothing replaces it. So under a
 * conversation's address this draws the conversation on its way, and asks the
 * router for it again.
 */

import { useEffect, type ReactNode } from "react";
import { conversationOnScreen } from "./chat-shell";
import { usePathname, useRouter } from "next/navigation";
import { ConversationSkeleton } from "./messages-skeleton";

/** A navigation still being drawn is given this long before it is asked for again. */
const SETTLE_MS = 250;
/** And this long after that before everything is asked for. */
const AGAIN_MS = 3000;

export function NothingOpen({ children }: { children: ReactNode }) {
    const router = useRouter();
    const pathname = usePathname();
    const left = conversationOnScreen(pathname);

    useEffect(() => {
        if (!left) return;
        // The query goes along: it can say to answer a call or join a room.
        const ask = () => router.replace(`${pathname}${window.location.search}`, { scroll: false });
        const first = setTimeout(ask, SETTLE_MS);
        const second = setTimeout(() => router.refresh(), AGAIN_MS);
        return () => {
            clearTimeout(first);
            clearTimeout(second);
        };
    }, [left, pathname, router]);

    return left ? <ConversationSkeleton /> : children;
}
