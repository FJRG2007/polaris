"use server";

/**
 * One change to several conversations of the direct-message list at once. Each
 * one goes through the same service, and the same membership check, as the
 * change made from its own menu.
 */

import { z } from "zod";
import * as core from "@polaris/core";
import { revalidatePath } from "next/cache";
import * as vanish from "@/lib/chat/vanish";
import * as chat from "@/lib/chat/chat-service";
import * as messages from "@/lib/chat/messages";
import { guardChat } from "@/lib/chat/chat-guard";
import { requirePermission } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { setChannelHidden } from "@/lib/chat/chat-lock";
import { blockPersonAction } from "@/app/(app)/account/privacy/actions";

const ids = z.array(z.string().uuid()).min(1).max(500);
const changeSchema = z.discriminatedUnion("op", [
    z.object({ op: z.literal("unread"), channelIds: ids }).strict(),
    z.object({ op: z.literal("pin"), channelIds: ids, on: z.boolean() }).strict(),
    z.object({ op: z.literal("mute"), channelIds: ids, on: z.boolean() }).strict(),
    z.object({ op: z.literal("hide"), channelIds: ids, on: z.boolean() }).strict(),
    z.object({ op: z.literal("delete"), channelIds: ids, leaveIds: ids.optional() }).strict()
]);
const blockSchema = z.object({ userIds: ids }).strict();

/** Runs them one after another and says how many did not go. */
async function each(
    targets: readonly string[],
    run: (id: string) => Promise<{ error?: string }>
): Promise<{ error?: string }> {
    let failed = 0;
    for (const id of new Set(targets)) if ((await run(id)).error) failed += 1;
    revalidatePath("/chat");
    if (failed === 0) return {};
    return { error: (await getTranslations("chat"))("directBulk.failed", { count: failed }) };
}

async function refused(): Promise<{ error: string }> {
    return { error: (await getTranslations("chat"))("directBulk.invalid") };
}

export async function changeDirectsAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("chat.use");
    const me = { id: user.id, name: user.name };
    const parsed = changeSchema.safeParse(input);
    if (!parsed.success) return refused();
    const change = parsed.data;
    switch (change.op) {
        case "unread":
            return each(change.channelIds, (channelId) =>
                guardChat(() => messages.markUnread(me, { channelId }))
            );
        case "pin":
            return each(change.channelIds, (id) =>
                guardChat(() => chat.setPinned(me, id, change.on))
            );
        case "mute":
            return each(change.channelIds, (id) =>
                guardChat(() => chat.setMuted(me, id, change.on ? core.MUTE_FOREVER : null))
            );
        case "hide":
            return each(change.channelIds, (id) =>
                guardChat(() => setChannelHidden(me, id, change.on))
            );
        case "delete": {
            const leave = new Set(change.leaveIds ?? []);
            return each(change.channelIds, (id) =>
                guardChat(() =>
                    leave.has(id)
                        ? chat.removeChannelMember(me, id, me.id)
                        : vanish.clearChatForMe(me, id)
                )
            );
        }
    }
}

export async function blockPeopleAction(input: unknown): Promise<{ error?: string }> {
    await requirePermission("chat.use");
    const parsed = blockSchema.safeParse(input);
    if (!parsed.success) return refused();
    return each(parsed.data.userIds, (userId) => blockPersonAction({ userId }));
}
