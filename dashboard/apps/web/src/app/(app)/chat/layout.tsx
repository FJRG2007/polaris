/**
 * Chat (/chat).
 *
 * The layout draws the shell and nothing else - no query is awaited here. Two
 * reasons, and they point the same way: a layout's data does not reliably
 * re-render when the route refreshes, and Chat is the one app where the data
 * changes while you are looking at it. So the conversation list and the messages
 * are fetched by the client that keeps them live, and what the server renders is
 * the part that is the same on every screen.
 *
 * That is also what makes the first paint instant: the rail, the header and the
 * composer are on screen before anything has been asked for, and only the two
 * regions genuinely waiting on an answer carry a skeleton.
 */

import type { ReactNode } from "react";
import { ChatShell } from "./chat-shell";
import { Messages } from "@/components/i18n/messages";
import { requirePermission } from "@/lib/session";
import { chatProviderProps } from "@/lib/chat/provider-props";

export const dynamic = "force-dynamic";

export default async function ChatLayout({ children }: { children: ReactNode }) {
    const user = await requirePermission("chat.use");
    const props = await chatProviderProps(user);

    // The file viewer an attachment opens in is Drive's, and says Drive's words;
    // the badges beside a name in a profile say their own.
    return (
        <Messages namespaces={["driveViewer", "badges"]}>
            <ChatShell {...props}>{children}</ChatShell>
        </Messages>
    );
}
