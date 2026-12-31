/** What the chat's client provider is handed, resolved for one reader. */

import { can } from "@polaris/auth";
import { resolveScope } from "@/lib/workspace-scope";
import { chatE2eeState } from "@/lib/chat/e2ee/flag";

export async function chatProviderProps(user: { id: string; name: string; isAdmin: boolean }) {
    // The shelf somebody is working from, so a space they start belongs to the
    // organization they are standing in rather than to them personally. It is
    // already memoized for this request by the app shell.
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
    return {
        viewerId: user.id,
        viewerName: user.name,
        may: { spaces, groups, attach, call, meetings, settings: user.isAdmin },
        sealed: e2ee !== "off",
        sealedHeld: e2ee === "held",
        orgId: scope.org?.id ?? null,
        orgName: scope.org?.name ?? null
    };
}
