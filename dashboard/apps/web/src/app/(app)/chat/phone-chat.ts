/**
 * Chat on a phone, the parts that are decisions rather than drawing.
 *
 * A phone shows one of three places at the bottom - the conversations, the
 * servers, the calls - the way WhatsApp and Telegram split theirs. Which one is
 * open is read off what is already on screen rather than kept beside it: the
 * address says whether it is the calls, and the space the rail stands in says
 * whether it is a server. A second copy of that state would be one that drifts.
 */

import { plainExcerpt } from "@/components/rich-text/excerpt";
import type { ChatMessageView } from "@/lib/chat/messages";
import type { ChatChannelView } from "@/lib/chat/chat-service";

export type PhoneChatTab = "chats" | "servers" | "calls";

/** The meetings list is the Calls tab; a meeting's own room is a conversation. */
export function phoneChatTab(
    pathname: string,
    activeSpaceId: string | null,
    /** Servers was picked with no space to stand in - somebody in none yet. */
    serversPicked: boolean
): PhoneChatTab {
    if (pathname === "/chat/meetings") return "calls";
    if (activeSpaceId !== null || serversPicked) return "servers";
    return "chats";
}

/** Waiting, per tab: what a muted conversation counts is not shouted about. */
export function phoneTabBadges(channels: readonly ChatChannelView[]): {
    chats: number;
    servers: number;
} {
    let chats = 0;
    let servers = 0;
    for (const channel of channels) {
        if (channel.muted || channel.unread === 0) continue;
        if (channel.spaceId === null) chats += channel.unread;
        else servers += channel.unread;
    }
    return { chats, servers };
}

/** What became of a sealed message on this device: opened, or tried and not opened. */
export type SealedOpening = "opened" | "failed" | "viewOnly";

/** What a list row or a peek says a message was. Empty for a system line. */
export function previewText(
    last: {
        readonly deleted: boolean;
        readonly kind: string;
        readonly body: string;
        readonly sealed?: boolean;
        readonly sealedId?: string;
        /** Set by the list once it tried to open a sealed last line here (`useOpenedLast`). */
        readonly sealedOpen?: SealedOpening;
        /** A sealed message of a conversation that was tried and did not open (`withOpened`). */
        readonly sealedUnopened?: boolean;
    },
    t: (
        key: "listView.deleted" | "listView.call" | "listView.poll" | "listView.location" | "listView.attachment" | "listView.notOpened" | "listView.viewOnly"
    ) => string
): string {
    if (last.deleted) return t("listView.deleted");
    if (last.kind === "call") return t("listView.call");
    if (last.kind === "poll") return t("listView.poll");
    if (last.kind === "location") return last.body.replace(/\s+/g, " ").trim() || t("listView.location");
    if (last.kind === "system") return "";
    const text = last.body.replace(/\s+/g, " ").trim();
    if (!text && (last.sealed || last.sealedId)) {
        if (last.sealedOpen === "viewOnly") return t("listView.viewOnly");
        // Tried and not opened here: said, rather than a blank line.
        if (last.sealedOpen === "failed" || last.sealedUnopened) return t("listView.notOpened");
        // Opened, and only files: what an unsealed one with no words says.
        if (last.sealedOpen === "opened") return t("listView.attachment");
        // Not opened (yet) on this device: nothing, rather than claim to be a file.
        return "";
    }
    return text || t("listView.attachment");
}

export interface PeekLine {
    readonly id: string;
    readonly mine: boolean;
    readonly author: string;
    readonly text: string;
    readonly at: string;
}

/** How many of the newest messages a peek shows. */
export const PEEK_LIMIT = 8;

/**
 * The newest messages of a conversation, as a peek draws them: oldest first,
 * replies and system lines left out - a peek is the conversation as its list
 * reads, not every line in it.
 */
export function peekLines(
    messages: readonly ChatMessageView[],
    viewerId: string,
    t: Parameters<typeof previewText>[1],
    limit: number = PEEK_LIMIT
): PeekLine[] {
    const lines: PeekLine[] = [];
    for (let index = messages.length - 1; index >= 0 && lines.length < limit; index--) {
        const message = messages[index]!;
        if (message.parentId) continue;
        // A message holds its Markdown; the list's last line is already plain.
        const text = previewText({ ...message, body: plainExcerpt(message.body, 240) }, t);
        if (!text) continue;
        lines.push({
            id: message.id,
            mine: message.authorId === viewerId,
            author: message.authorName ?? "",
            text,
            at: message.createdAt
        });
    }
    return lines.reverse();
}
