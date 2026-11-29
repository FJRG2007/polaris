/**
 * Adding Polar to a conversation, and taking it out (docs/chat-e2ee-mls.md,
 * "Server-run members"). Polar is added the way a person is: by whoever may
 * add people there - whoever runs a channel, a group's owner or, where the
 * owner left it open, anybody in it.
 *
 * It mattered only for a sealed conversation, and Polar no longer reads or
 * answers in one (`apps-off.ts`): what is said there stays on its members'
 * devices. So it is never added any more, and only taking it out is left, for
 * a conversation it was added to before: everything the server held for its
 * device there is dropped, and the remover's device takes its leaf out of the
 * group.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { publishChatChange } from "./live";
import { sealedChatServed } from "./e2ee/flag";
import { polarAdded, removePolar } from "./service-members";
import { ChatAccessError, ChatRuleError, invitesAllowed, requireChannel, type ChatActor } from "./access";

export interface PolarMembership {
    readonly added: boolean;
    /** Whether this reader may add or remove it. */
    readonly mayChange: boolean;
}

async function mayChangePolar(actor: ChatActor, channelId: string): Promise<boolean> {
    const access = await requireChannel(actor, channelId);
    if (access.archived) return false;
    if (access.mayAdminister) return true;
    if (access.kind !== "group") return false;
    // Asked of the row, as adding a person is (`addMembers`).
    const room = await prisma.chatChannel.findUnique({
        where: { id: channelId },
        select: { kind: true, spaceId: true, ownerId: true, createdById: true, membersMayInvite: true }
    });
    return room !== null && invitesAllowed({ ...room, mayAdminister: false }, actor.id);
}

/** Whether Polar is in this conversation, and whether this reader may change that. */
export async function polarMembership(actor: ChatActor, channelId: string): Promise<PolarMembership> {
    const [mayChange, added] = await Promise.all([mayChangePolar(actor, channelId), polarAdded(channelId)]);
    return { added, mayChange };
}

/** Take Polar out of a conversation (`on` false); twice is the same as once. Adding it (`on`) is refused. */
export async function setPolarMember(actor: ChatActor, channelId: string, on: boolean): Promise<void> {
    if (on) throw new ChatRuleError({ key: "errors.sealedChatNoApps" });
    if (!(await mayChangePolar(actor, channelId))) throw new ChatAccessError({ key: "errors.channelAddNotAllowed" });
    await removePolar(channelId);
    if (await sealedChatServed()) {
        const { forgetServiceDevice } = await import("./e2ee/service-device");
        await forgetServiceDevice("polar", channelId);
    }
    publishChatChange({ channelId, kind: "channels", actorId: actor.id });
}
