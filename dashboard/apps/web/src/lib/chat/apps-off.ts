/**
 * Where Polar and app commands (`/polar`, `/task`) may not reach a
 * conversation, as one check the server enforces and the screen follows.
 *
 * - A sealed conversation (end to end encrypted, `conversationSealed`): what is
 *   said there is readable only on its members' devices. Handing it to Polar
 *   would hand it to the server and the model provider, which is exactly what
 *   sealing promises not to do, so Polar neither reads nor answers there.
 * - Advanced chat privacy (`isShielded`): its switch says "no Polar or app
 *   commands over this chat", and that is what it means - not only "Polar
 *   reads no history".
 *
 * Every door goes through here: a message sent (`messages.send`), a command
 * run (`app-commands.ts`), an answer written (`polar-mention.ts`), an approval
 * pressed (`polar-calls.ts`), and the chat tools Polar and agents call
 * (`lib/mcp/tools/chat.ts`). Server-only.
 */

import { prisma } from "@polaris/db";
import { ChatRuleError } from "./access";
import { isShielded, shieldedAmong } from "./advanced-privacy";
import { conversationSealed, sealedConversations } from "./e2ee/sealed-conversation";

/** Why apps are off in a conversation. */
export type AppsOff = "sealed" | "shielded";

/** Why Polar and app commands are off in this conversation, or null when they are on. */
export async function appsOffIn(channelId: string): Promise<AppsOff | null> {
    const [sealed, shielded] = await Promise.all([conversationSealed(channelId), isShielded(channelId)]);
    return sealed ? "sealed" : shielded ? "shielded" : null;
}

/** The same for many conversations, in a few queries for the lot: only the ones where apps are off. */
export async function appsOffAmong(channelIds: readonly string[]): Promise<Map<string, AppsOff>> {
    const [sealed, shielded] = await Promise.all([sealedConversations(channelIds), shieldedAmong(channelIds)]);
    const out = new Map<string, AppsOff>();
    for (const id of shielded) out.set(id, "shielded");
    for (const id of sealed) out.set(id, "sealed");
    return out;
}

/** The refusal the person is shown, in their language. */
export function appsOffError(reason: AppsOff): ChatRuleError {
    return new ChatRuleError({ key: reason === "sealed" ? "errors.sealedChatNoApps" : "errors.privateChatNoApps" });
}

/** Throws the refusal when apps are off in this conversation. */
export async function requireAppsOn(channelId: string): Promise<void> {
    const off = await appsOffIn(channelId);
    if (off) throw appsOffError(off);
}

/**
 * A conversation as `viewerId` knows it, for a line a person reads: a
 * channel's or group's name, the other person's in a direct message, the
 * members' when a group has none. Null for one that does not exist.
 */
export async function conversationLabel(viewerId: string, channelId: string): Promise<string | null> {
    const channel = await prisma.chatChannel.findUnique({ where: { id: channelId }, select: { name: true, kind: true } });
    if (!channel) return null;
    if (channel.kind !== "dm" && channel.name.trim()) return channel.kind === "text" ? `#${channel.name}` : channel.name;
    const others = await prisma.chatChannelMember.findMany({
        where: { channelId, userId: { not: viewerId } },
        select: { user: { select: { name: true, username: true } } },
        take: 3
    });
    const names = others.map((row) => row.user.name || row.user.username || "").filter(Boolean);
    return names.length ? names.join(", ") : channel.name || null;
}
