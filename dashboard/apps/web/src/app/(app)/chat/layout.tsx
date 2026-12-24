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

import { can } from "@polaris/auth";
import type { ReactNode } from "react";
import { ChatShell } from "./chat-shell";
import { Messages } from "@/components/i18n/messages";
import { requirePermission } from "@/lib/session";
import { resolveScope } from "@/lib/workspace-scope";
import { chatE2eeState } from "@/lib/chat/e2ee/flag";

export const dynamic = "force-dynamic";

export default async function ChatLayout({ children }: { children: ReactNode }) {
    const user = await requirePermission("chat.use");
    // The shelf somebody is working from, so a space they start belongs to the
    // organization they are standing in rather than to them personally. It is
    // already memoized for this request by the app shell above.
    //
    // The grants beside it are what the screens draw from: resolved once here
    // rather than asked for by each button, which would be a policy evaluation
    // per button per render of a rail.
    const [scope, spaces, groups, attach, call, meetings, e2ee] = await Promise.all([
        resolveScope(user.id),
        can(user.id, "chat.spaces"),
        can(user.id, "chat.groups"),
        can(user.id, "chat.attach"),
        can(user.id, "chat.call"),
        can(user.id, "chat.meetings"),
        chatE2eeState()
    ]);

    // The file viewer an attachment opens in is Drive's, and says Drive's words;
    // the badges beside a name in a profile say their own.
    return (
        <Messages namespaces={["driveViewer", "badges"]}>
            <ChatShell
                viewerId={user.id}
                viewerName={user.name}
                may={{ spaces, groups, attach, call, meetings, settings: user.isAdmin }}
                sealed={e2ee !== "off"}
                sealedHeld={e2ee === "held"}
                orgId={scope.org?.id ?? null}
                orgName={scope.org?.name ?? null}
            >
                {children}
            </ChatShell>
        </Messages>
    );
}
